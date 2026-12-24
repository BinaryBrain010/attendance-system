/**
 * Partner API authentication (X-API-Key) and per-call logging. This path is mounted OUTSIDE the portal
 * JWT/RBAC chain: the API key alone identifies the partner and fixes the company its requests may read.
 *
 *  - partnerRequestLogger: records EVERY call (including auth failures) to PartnerRequestLog.
 *  - partnerApiKeyAuth: resolves the key -> active partner in a partner-API-enabled company, enforces the
 *    optional IP allow-list, and stashes { id, company } on req.partner for the controllers/service.
 */
import { Request, Response, NextFunction } from "express";
import prisma from "../../../../core/models/base.model";
import logger from "../../../../core/logger/logger";
import { runAsSystem } from "../../../../core/context/requestContext";
import { hashApiKey, safeEqualHex } from "../helper/partnerKey";

export interface PartnerReq extends Request {
  partner?: { id: string; company: string };
  apiKeyId?: string;
}

function clientIp(req: Request): string {
  const xff = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return xff || req.ip || (req.socket && req.socket.remoteAddress) || "";
}

// Small TTL cache so we don't read CompanyConfig on every call.
const cfgCache = new Map<string, { enabled: boolean; at: number }>();
const CFG_TTL_MS = 60_000;
async function partnerApiEnabled(company: string): Promise<boolean> {
  const hit = cfgCache.get(company);
  if (hit && Date.now() - hit.at < CFG_TTL_MS) return hit.enabled;
  const cfg = await prisma.companyConfig.findUnique({ where: { key: company }, select: { partnerApiEnabled: true } });
  const enabled = !!cfg?.partnerApiEnabled;
  cfgCache.set(company, { enabled, at: Date.now() });
  return enabled;
}

function fail(res: Response, status: number, message: string) {
  res.status(status).json({ error: { status, message } });
}

/** Logs every partner API call after the response finishes. Mount BEFORE auth so failures are logged too. */
export function partnerRequestLogger(req: PartnerReq, res: Response, next: NextFunction): void {
  const start = Date.now();
  res.on("finish", () => {
    const rec = {
      partnerId: req.partner?.id ?? null,
      apiKeyId: req.apiKeyId ?? null,
      ip: clientIp(req),
      method: req.method,
      path: (req.baseUrl || "") + (req.path || ""),
      query: (() => { try { const q = JSON.stringify(req.query || {}); return q === "{}" ? null : q.slice(0, 500); } catch { return null; } })(),
      statusCode: res.statusCode,
      ms: Date.now() - start,
    };
    runAsSystem(() => prisma.partnerRequestLog.create({ data: rec })).catch((e) => logger.error(`[partnerApi] log failed: ${e?.message || e}`));
  });
  next();
}

export async function partnerApiKeyAuth(req: PartnerReq, res: Response, next: NextFunction): Promise<void> {
  try {
    const raw = String(req.headers["x-api-key"] || "").trim();
    if (!raw) return fail(res, 401, "Missing X-API-Key header.");
    const hash = hashApiKey(raw);
    const prefix = raw.slice(0, 12);
    // Look up candidate active keys by public prefix (indexed), then constant-time compare the hash.
    const candidates = await prisma.partnerApiKey.findMany({
      where: { keyPrefix: prefix, status: "ACTIVE" },
      select: { id: true, keyHash: true, partnerId: true },
    });
    const match = candidates.find((k) => safeEqualHex(k.keyHash, hash));
    if (!match) return fail(res, 401, "Invalid or revoked API key.");

    const partner = await prisma.partner.findFirst({
      where: { id: match.partnerId, isDeleted: null },
      select: { id: true, company: true, status: true, allowedIps: true },
    });
    if (!partner || partner.status !== "ACTIVE") return fail(res, 403, "Partner account is inactive.");
    if (!(await partnerApiEnabled(partner.company as string))) return fail(res, 403, "Partner API is not enabled.");

    if (Array.isArray(partner.allowedIps) && partner.allowedIps.length) {
      const ip = clientIp(req);
      if (!partner.allowedIps.includes(ip)) return fail(res, 403, "Requesting IP is not allowed for this partner.");
    }

    req.partner = { id: partner.id, company: partner.company as string };
    req.apiKeyId = match.id;
    // best-effort last-used stamp (never blocks the request)
    runAsSystem(() => prisma.partnerApiKey.update({ where: { id: match.id }, data: { lastUsedAt: new Date() } })).catch(() => {});
    return next();
  } catch (e: any) {
    logger.error(`[partnerApi] auth error: ${e?.message || e}`);
    return fail(res, 500, "Authentication error.");
  }
}
