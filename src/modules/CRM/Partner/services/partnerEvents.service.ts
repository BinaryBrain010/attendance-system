/**
 * Catalogue change feed + outbound webhooks.
 *
 * emitProductChange() appends a ProductChangeEvent (its BIGSERIAL id is the partner delta cursor) and,
 * for every ACTIVE partner in that company that has a webhook URL, enqueues a WebhookDelivery and kicks
 * a non-blocking dispatch. dispatchPending() POSTs due deliveries with an HMAC-SHA256 signature and
 * retries failures with exponential backoff; a cron (webhookRetry.helper) also calls it periodically.
 *
 * A webhook failure never affects the catalogue write that produced the event — emit is best-effort and
 * dispatch runs detached.
 */
import prisma from "../../../../core/models/base.model";
import logger from "../../../../core/logger/logger";
import { signWebhook } from "../helper/partnerKey";
import { toPartnerProduct, partnerProductInclude } from "../shared/partnerDto";

type ChangeType = "CREATED" | "UPDATED" | "STOCK_CHANGED" | "DELETED";

const MAX_ATTEMPTS = 8;
// Backoff per attempt number (minutes): ~1m, 5m, 15m, 30m, 1h, 3h, 6h, 12h.
const BACKOFF_MINUTES = [1, 5, 15, 30, 60, 180, 360, 720];
const TIMEOUT_MS = Number(process.env.PARTNER_WEBHOOK_TIMEOUT_MS || 10000);

/** Append a change event and enqueue webhook deliveries for the company's active partners. */
export async function emitProductChange(company: string, productId: string, sku: string, type: ChangeType): Promise<void> {
  try {
    const event = await prisma.productChangeEvent.create({ data: { company: company as any, productId, sku, type: type as any } });
    const partners = await prisma.partner.findMany({
      where: { company: company as any, status: "ACTIVE", isDeleted: null, webhookUrl: { not: null } },
      select: { id: true, webhookUrl: true },
    });
    if (partners.length) {
      await prisma.webhookDelivery.createMany({
        data: partners.map((p) => ({ partnerId: p.id, eventId: event.id, url: p.webhookUrl as string, status: "PENDING" as any, nextAttemptAt: new Date() })),
      });
      // fire-and-forget; never block or throw into the catalogue write
      dispatchPending().catch((e) => logger.error(`[partnerWebhook] dispatch error: ${e?.message || e}`));
    }
  } catch (e: any) {
    logger.error(`[partnerEvents] emitProductChange failed (${type} ${sku}): ${e?.message || e}`);
  }
}

async function buildPayload(event: any): Promise<any> {
  const base = { id: Number(event.id), type: event.type, sku: event.sku, occurredAt: new Date(event.createdAt).toISOString() };
  if (event.type === "DELETED") return { ...base, product: { sku: event.sku, deleted: true } };
  const product = await prisma.product.findFirst({ where: { id: event.productId }, include: partnerProductInclude as any });
  return { ...base, product: product ? toPartnerProduct(product, { images: "thumb" }) : { sku: event.sku } };
}

let running = false;
/** Deliver all due webhooks (PENDING/FAILED, under the attempt cap, nextAttemptAt reached). Re-entrant-safe. */
export async function dispatchPending(limit = 100): Promise<void> {
  if (running) return;
  running = true;
  try {
    const due = await prisma.webhookDelivery.findMany({
      where: {
        status: { in: ["PENDING", "FAILED"] },
        attempts: { lt: MAX_ATTEMPTS },
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: new Date() } }],
      },
      orderBy: { createdAt: "asc" },
      take: limit,
    });
    for (const d of due) await attemptDelivery(d);
  } finally {
    running = false;
  }
}

async function attemptDelivery(d: any): Promise<void> {
  const [event, partner] = await Promise.all([
    prisma.productChangeEvent.findUnique({ where: { id: d.eventId } }),
    prisma.partner.findUnique({ where: { id: d.partnerId }, select: { webhookSecret: true, status: true, isDeleted: true } }),
  ]);
  const attempts = d.attempts + 1;
  if (!event || !partner || partner.isDeleted || partner.status !== "ACTIVE") {
    // Nothing to deliver (event/partner gone or partner suspended) — stop retrying.
    await prisma.webhookDelivery.updateMany({ where: { id: d.id }, data: { status: "FAILED", attempts, lastAttemptAt: new Date(), nextAttemptAt: null, responseBody: "event or active partner missing" } });
    return;
  }
  const body = JSON.stringify(await buildPayload(event));
  const signature = signWebhook(partner.webhookSecret, body);
  let ok = false, respStatus: number | null = null, respBody = "";
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    const r = await fetch(d.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Webhook-Signature": signature,
        "X-Webhook-Event-Id": String(Number(event.id)),
        "X-Webhook-Event-Type": event.type,
      },
      body,
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    respStatus = r.status;
    respBody = (await r.text().catch(() => "")).slice(0, 1000);
    ok = r.ok;
  } catch (e: any) {
    respBody = String(e?.name === "AbortError" ? "timeout" : e?.message || e).slice(0, 1000);
  }
  // updateMany (not update) so a concurrently-removed delivery no-ops instead of throwing.
  if (ok) {
    await prisma.webhookDelivery.updateMany({ where: { id: d.id }, data: { status: "SUCCESS", attempts, lastAttemptAt: new Date(), responseStatus: respStatus, responseBody: respBody, nextAttemptAt: null } });
  } else {
    const exhausted = attempts >= MAX_ATTEMPTS;
    const mins = BACKOFF_MINUTES[Math.min(attempts - 1, BACKOFF_MINUTES.length - 1)];
    await prisma.webhookDelivery.updateMany({
      where: { id: d.id },
      data: { status: "FAILED", attempts, lastAttemptAt: new Date(), responseStatus: respStatus, responseBody: respBody, nextAttemptAt: exhausted ? null : new Date(Date.now() + mins * 60_000) },
    });
  }
}

/** Reset a delivery so the next dispatch retries it now (admin "resend" button). */
export async function resendDelivery(id: string): Promise<void> {
  await prisma.webhookDelivery.update({ where: { id }, data: { status: "PENDING", nextAttemptAt: new Date() } });
  dispatchPending().catch((e) => logger.error(`[partnerWebhook] resend dispatch error: ${e?.message || e}`));
}
