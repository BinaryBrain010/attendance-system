/**
 * Partner Catalogue API QA, under RBAC_ENFORCE=on. Covers:
 *  - admin RBAC: crm.partner.manage.* is explicit-only (login.admin.* alone -> 403; granted -> 200);
 *  - API-key auth: missing / wrong / revoked key -> 401/403;
 *  - company isolation: a partner NEVER sees another company's products (SolarMax hidden from Okasha);
 *  - delta cursor: /changes?since advances and resumes without replay;
 *  - stock toggle: PUT /crmProduct/stock flips status and emits a STOCK_CHANGED event;
 *  - webhooks: a signed delivery is produced, the HMAC verifies, a 5xx -> FAILED + backoff, resend -> SUCCESS.
 *
 *   RBAC_ENFORCE=on  (server)   npx ts-node qa/partnerApi.ts
 * Self-cleaning (QA_ fixtures only). Local DB only (lib enforces).
 */
import http from "http";
import crypto from "crypto";
import prisma from "../src/core/models/base.model";
import { http as api, mintTokenFor, BASE } from "./lib";
import { runAsSystem } from "../src/core/context/requestContext";
import { emitProductChange, dispatchPending } from "../src/modules/CRM/Partner/services/partnerEvents.service";

const TAG = `QA_PARTNER_${Date.now()}`;
const OKA = "OKASHASMART";
const SMX = "SOLARMAX";
let pass = 0, fail = 0;
const lines: string[] = [];
function out(s: string) { console.log(s); lines.push(s); }
function check(label: string, ok: boolean, detail = "") { (ok ? pass++ : fail++); out(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  — ${detail}` : ""}`); }
async function waitFor<T>(fn: () => Promise<T>, pred: (v: T) => boolean, ms = 8000, step = 200): Promise<T> {
  const end = Date.now() + ms; let v = await fn();
  while (!pred(v) && Date.now() < end) { await new Promise((r) => setTimeout(r, step)); v = await fn(); }
  return v;
}

// raw fetch against the public API (http() helper has no X-API-Key support)
async function partnerGet(path: string, apiKey?: string) {
  const headers: any = {};
  if (apiKey !== undefined) headers["X-API-Key"] = apiKey;
  const r = await fetch(`${BASE}${path}`, { headers });
  const text = await r.text();
  let json: any = null; try { json = JSON.parse(text); } catch { /* */ }
  return { status: r.status, json, text };
}

async function mkUser(suffix: string, feats: string[]) {
  const u = await prisma.user.create({ data: { username: `${TAG}.${suffix}@test.local`, password: "x", mustChangePassword: false } as any });
  await prisma.featurePermission.create({ data: { parentType: "User", parentId: u.id, permissions: { allowedFeatures: feats } as any, createdAt: new Date() } as any });
  return { userId: u.id, token: mintTokenFor(u.id, []) };
}
async function mkProduct(company: string, sku: string, name: string, withPrice = true) {
  const cat = await prisma.category.findFirst({ where: { company: company as any, isDeleted: null }, select: { id: true } })
    || await prisma.category.create({ data: { name: `${TAG}_cat_${company}`, company: company as any } as any });
  const p = await prisma.product.create({ data: { sku, name, company: company as any, categoryId: cat.id, status: "ACTIVE" } as any });
  if (withPrice) await prisma.priceList.create({ data: { productId: p.id, tier: "RETAIL", price: 12345, pricePending: false } as any });
  return p.id;
}

async function main() {
  const createdUserIds: string[] = [];
  const productIds: string[] = [];
  let partnerId = "", fullKey = "", secondKeyId = "";
  let cfgRestored: boolean | null = null;
  const receiver = { lastBody: "", lastSig: "", hits: 0, nextStatus: 200 };
  let server: http.Server | null = null;
  let webhookUrl = "";

  try {
    // local webhook receiver
    server = http.createServer((req, res) => {
      let body = ""; req.on("data", (c) => (body += c));
      req.on("end", () => { receiver.hits++; receiver.lastBody = body; receiver.lastSig = String(req.headers["x-webhook-signature"] || ""); res.statusCode = receiver.nextStatus; res.end("ok"); });
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    const port = (server.address() as any).port;
    webhookUrl = `http://127.0.0.1:${port}/hook`;

    // ensure Partner API enabled for Okasha (save prior value)
    const cfg = await prisma.companyConfig.findUnique({ where: { key: OKA }, select: { partnerApiEnabled: true } });
    cfgRestored = cfg ? !!cfg.partnerApiEnabled : null;
    await prisma.companyConfig.upsert({
      where: { key: OKA },
      update: { partnerApiEnabled: true },
      create: { key: OKA, name: "Okasha Smart", code: "OK", partnerApiEnabled: true, isActive: true } as any,
    });

    const manager = await mkUser("mgr", ["login.admin.*", "crm.partner.manage.*", "crm.company.okasha.*", "crm.catalogue.read.*", "crm.catalogue.create.*", "crm.catalogue.update.*"]);
    const noperm = await mkUser("noperm", ["login.admin.*", "crm.company.okasha.*"]);
    createdUserIds.push(manager.userId, noperm.userId);

    // 1) RBAC: explicit-only feature
    out("-- admin RBAC (crm.partner.manage.* explicit-only) --");
    const deny = await api("GET", "/crmPartner/get", { token: noperm.token, company: OKA });
    check("login.admin.* alone -> 403", deny.status === 403, `got ${deny.status}`);
    const allow = await api("GET", "/crmPartner/get", { token: manager.token, company: OKA });
    check("granted manager -> 200", allow.status === 200, `got ${allow.status}`);

    // 2) create partner + key via admin API
    out("\n-- partner + key creation --");
    const created = await api("POST", "/crmPartner/create", { token: manager.token, company: OKA, body: { name: `${TAG} PTCL`, webhookUrl, allowedIps: [] } });
    partnerId = created.json?.data?.[0]?.id || created.json?.data?.id || "";
    check("create partner -> 201 + id", created.status === 201 && !!partnerId, `status ${created.status}`);
    const keyRes = await api("POST", "/crmPartner/key/create", { token: manager.token, company: OKA, body: { partnerId, label: "primary" } });
    fullKey = keyRes.json?.data?.key || "";
    check("create key -> full key shown once", keyRes.status === 201 && fullKey.startsWith("pk_"), `status ${keyRes.status}`);
    check("stored key is hashed (no plaintext)", !!(await prisma.partnerApiKey.findFirst({ where: { partnerId } }))?.keyHash && !(await prisma.partnerApiKey.findMany({ where: { partnerId } })).some((k: any) => k.keyHash === fullKey));

    // products: one Okasha (visible) + one SolarMax (must stay hidden)
    const testStart = new Date(Date.now() - 2000).toISOString();
    const okaId = await mkProduct(OKA, `${TAG}-OKA-1`, "QA Okasha Widget");
    const smxId = await mkProduct(SMX, `${TAG}-SMX-1`, "QA SolarMax Secret");
    productIds.push(okaId, smxId);

    // 3) API-key auth
    out("\n-- API-key auth --");
    check("missing key -> 401", (await partnerGet("/partner/v1/products")).status === 401);
    check("wrong key -> 401", (await partnerGet("/partner/v1/products", "pk_wrongkey_xxxxx")).status === 401);
    const okList = await partnerGet("/partner/v1/products?limit=200", fullKey);
    check("valid key -> 200", okList.status === 200, `got ${okList.status}`);

    // 4) company isolation
    out("\n-- company isolation (SolarMax never returned) --");
    const skus = (okList.json?.data || []).map((p: any) => p.sku);
    // Narrow to products touched since the test started so the Okasha fixture isn't past the page cap.
    const narrow = await partnerGet(`/partner/v1/products?updatedSince=${encodeURIComponent(testStart)}&limit=200`, fullKey);
    const narrowSkus = (narrow.json?.data || []).map((p: any) => p.sku);
    check("Okasha product present", narrowSkus.includes(`${TAG}-OKA-1`), `narrow=${narrowSkus.length}`);
    check("SolarMax product ABSENT", !skus.includes(`${TAG}-SMX-1`) && !narrowSkus.includes(`${TAG}-SMX-1`), `skus=${skus.length}`);
    check("no cost/company fields leak", (okList.json?.data || []).every((p: any) => p.cost === undefined && p.company === undefined));
    const one = await partnerGet(`/partner/v1/products/${TAG}-OKA-1`, fullKey);
    check("get by sku -> 200 with price", one.status === 200 && one.json?.data?.price === 12345, `price ${one.json?.data?.price}`);
    const smxDirect = await partnerGet(`/partner/v1/products/${TAG}-SMX-1`, fullKey);
    check("SolarMax sku -> 404 for Okasha partner", smxDirect.status === 404, `got ${smxDirect.status}`);

    // 5) delta cursor via stock toggle (emits STOCK_CHANGED through the service)
    out("\n-- delta cursor + stock toggle --");
    const c0 = await partnerGet("/partner/v1/changes?since=0&limit=200", fullKey);
    const beforeCursor = c0.json?.nextCursor ?? 0;
    const stock = await api("PUT", "/crmProduct/stock", { token: manager.token, company: OKA, body: { id: okaId, stockStatus: "OUT_OF_STOCK", trackStock: true, stockQuantity: 0 } });
    check("stock toggle -> 200", stock.status === 200, `got ${stock.status}`);
    const c1 = await partnerGet(`/partner/v1/changes?since=${beforeCursor}&limit=200`, fullKey);
    const changeTypes = (c1.json?.data || []).map((e: any) => e.type);
    check("changes since cursor include stock_changed", changeTypes.includes("stock_changed"), changeTypes.join(","));
    check("cursor advanced", (c1.json?.nextCursor ?? 0) > beforeCursor, `${beforeCursor} -> ${c1.json?.nextCursor}`);
    const c2 = await partnerGet(`/partner/v1/changes?since=${c1.json?.nextCursor}&limit=200`, fullKey);
    check("resume at latest cursor -> no replay", (c2.json?.data || []).length === 0, `${(c2.json?.data || []).length} left`);
    const prod = await partnerGet(`/partner/v1/products/${TAG}-OKA-1`, fullKey);
    check("stock reflected: out_of_stock + qty 0", prod.json?.data?.stockStatus === "out_of_stock" && prod.json?.data?.quantity === 0);

    // 6) webhook signature + retry
    out("\n-- webhook signature + retry/backoff --");
    const secret = (await prisma.partner.findUnique({ where: { id: partnerId }, select: { webhookSecret: true } }))!.webhookSecret;
    receiver.nextStatus = 500; receiver.hits = 0; receiver.lastSig = ""; receiver.lastBody = "";
    await runAsSystem(() => emitProductChange(OKA, okaId, `${TAG}-OKA-1`, "UPDATED"));
    await runAsSystem(() => dispatchPending()); // no-op if the emit's fire-and-forget already holds the lock
    // dispatch is async — wait for the delivery to settle to FAILED (5xx).
    const failed = await waitFor(
      () => prisma.webhookDelivery.findFirst({ where: { partnerId, status: "FAILED" }, orderBy: { createdAt: "desc" } }),
      (d) => !!d && d.attempts >= 1 && !!d.nextAttemptAt,
    );
    check("webhook receiver was called", receiver.hits >= 1, `hits ${receiver.hits}`);
    const sigOk = receiver.lastSig && receiver.lastSig === crypto.createHmac("sha256", secret).update(receiver.lastBody).digest("hex");
    check("HMAC-SHA256 signature verifies", !!sigOk);
    check("5xx -> delivery FAILED + backoff scheduled", !!failed && failed.attempts >= 1 && !!failed.nextAttemptAt, `attempts ${failed?.attempts}`);
    // resend after receiver recovers (resend runs on the server via the admin API)
    if (failed) {
      receiver.nextStatus = 200;
      await api("POST", "/crmPartner/resend", { token: manager.token, company: OKA, body: { id: failed.id } });
      const resent = await waitFor(() => prisma.webhookDelivery.findUnique({ where: { id: failed.id } }), (d) => d?.status === "SUCCESS");
      check("resend after recovery -> SUCCESS", resent?.status === "SUCCESS", `status ${resent?.status}`);
    } else {
      check("resend after recovery -> SUCCESS", false, "no FAILED delivery to resend");
    }

    // 7) revoke key -> 401
    out("\n-- key revoke --");
    const keyId = (await prisma.partnerApiKey.findFirst({ where: { partnerId }, orderBy: { createdAt: "desc" } }))!.id;
    secondKeyId = keyId;
    await api("POST", "/crmPartner/key/revoke", { token: manager.token, company: OKA, body: { id: keyId } });
    check("revoked key -> 401", (await partnerGet("/partner/v1/products", fullKey)).status === 401);

    // 8) request logging
    const logCount = await prisma.partnerRequestLog.count({ where: { partnerId } });
    check("partner API calls were logged", logCount >= 3, `logged ${logCount}`);
  } finally {
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    // cleanup (order: children first)
    if (partnerId) {
      await prisma.webhookDelivery.deleteMany({ where: { partnerId } }).catch(() => {});
      await prisma.partnerRequestLog.deleteMany({ where: { partnerId } }).catch(() => {});
      await prisma.partnerApiKey.deleteMany({ where: { partnerId } }).catch(() => {});
      await prisma.partner.deleteMany({ where: { id: partnerId } }).catch(() => {});
    }
    for (const pid of productIds) {
      await prisma.productChangeEvent.deleteMany({ where: { productId: pid } }).catch(() => {});
      await prisma.priceList.deleteMany({ where: { productId: pid } }).catch(() => {});
      await prisma.product.deleteMany({ where: { id: pid } }).catch(() => {});
    }
    await prisma.category.deleteMany({ where: { name: { startsWith: TAG } } }).catch(() => {});
    if (createdUserIds.length) {
      await prisma.featurePermission.deleteMany({ where: { parentType: "User", parentId: { in: createdUserIds } } }).catch(() => {});
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => {});
    }
    if (cfgRestored !== null) await prisma.companyConfig.update({ where: { key: OKA }, data: { partnerApiEnabled: cfgRestored } }).catch(() => {});
    void secondKeyId;
  }

  out(`\n[partnerApi] ${pass} passed, ${fail} failed`);
  try { require("fs").writeFileSync("qa/.partnerapi-last.txt", lines.join("\n") + "\n"); } catch { /* */ }
  await prisma.$disconnect();
  process.exitCode = fail === 0 ? 0 : 1;
}
main().catch(async (e) => { out(`ERROR ${e?.stack || e?.message || e}`); await prisma.$disconnect(); process.exitCode = 1; });
