/**
 * Multi-company CRM — server-authoritative company resolution.
 *
 * Every CRM request carries the selected company in the `X-Company-Id` header (the Company enum value,
 * e.g. "SOLARMAX"). resolveCompany() validates it against the caller's ALLOWED companies and stashes
 * the result in the request context; CRM services read it via requireCompany()/getCompany() and filter
 * + stamp every query by it. The body's company is NEVER trusted.
 *
 * Allowed companies = the active companies where the user has an active SalesAgent record, PLUS any
 * granted explicitly via crm.company.<slug>.* (for managers/admins/executives who are not agents).
 * God sees all active companies.
 */
import { Request, Response, NextFunction } from "express";
import prisma from "../../../core/models/base.model";
import { AppError } from "../../../core/errors/app.error";
import { getCompany, setCompany } from "../../../core/context/requestContext";
import { getFeatureSet, holds, isGod } from "./access";

// Company enum value -> the feature slug used in crm.company.<slug>.*
export const COMPANY_FEATURE_SLUG: Record<string, string> = {
  OKASHASMART: "okasha",
  SOLARMAX: "solarmax",
  POWERHIGHWAY: "powerhighway",
};

// CRM route mount prefixes (req.baseUrl) the company resolver applies to. Lower-cased compare.
const CRM_PREFIXES = new Set<string>([
  "/lead", "/leadactivity", "/leadreview", "/quotation", "/salesorder", "/salesreturn",
  "/salesagent", "/crmreport", "/crmcategory", "/crmbrand", "/crmproduct", "/crmpricelist",
  "/crmbundle", "/crmcompany", "/crmpartner",
]);

export function isCrmPath(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false;
  const p = baseUrl.toLowerCase().replace(/\/+$/, "");
  return CRM_PREFIXES.has(p);
}

/** Active company keys (ordered), e.g. ["OKASHASMART","SOLARMAX"]. Falls back to Okasha Smart when the
 *  CompanyConfig table is empty (e.g. the seed has not run yet) so CRM never hard-fails on deploy. */
export async function activeCompanies(): Promise<string[]> {
  const rows = await prisma.companyConfig.findMany({ where: { isActive: true }, orderBy: { sortOrder: "asc" }, select: { key: true } });
  return rows.length ? rows.map((r) => r.key) : ["OKASHASMART"];
}

/** The company keys the user may act in. God -> all active. */
export async function allowedCompanies(userId: string): Promise<string[]> {
  const active = await activeCompanies();
  if (isGod(userId)) return active;
  const feats = await getFeatureSet(userId);
  const agentRows = await prisma.salesAgent.findMany({ where: { userId, isActive: true, isDeleted: null }, select: { company: true } });
  const agentCompanies = new Set(agentRows.map((a) => a.company as string));
  const explicit = active.filter((key) =>
    agentCompanies.has(key) || holds(feats, `crm.company.${COMPANY_FEATURE_SLUG[key] || key.toLowerCase()}.*`)
  );
  // Legacy/back-compat: a CRM user with NO explicit company access (no agent record, no company
  // feature — e.g. a front-desk login, or any pre-multi-company role) defaults to the PRIMARY company
  // (the lowest-sortOrder active company = Okasha Smart). Any user WITH explicit access stays strictly
  // scoped to it, so a SolarMax-only agent never falls back to Okasha.
  if (explicit.length === 0 && active.length) return [active[0]];
  return explicit;
}

/**
 * Express middleware. No-op for non-CRM routes. For CRM routes: resolve the caller's allowed companies,
 * validate the X-Company-Id header against them (403 on mismatch), default to the first allowed when the
 * header is absent, and set the result on the request context.
 */
export async function resolveCompany(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (!isCrmPath(req.baseUrl)) return next();
  const userId = (req as Request & { userId?: string }).userId;
  if (!userId) return next(); // auth middleware already ran; CRM routes are authenticated
  try {
    const allowed = await allowedCompanies(userId);
    if (!allowed.length) { setCompany(null); return next(); } // no CRM company -> services 403 via requireCompany
    const header = String(req.headers["x-company-id"] || "").trim().toUpperCase();
    let chosen: string;
    if (header) {
      if (!allowed.includes(header)) {
        res.status(403).json({ success: false, message: "You do not have access to this company." });
        return;
      }
      chosen = header;
    } else {
      chosen = allowed[0];
    }
    setCompany(chosen);
    (req as any).company = chosen;
    return next();
  } catch {
    return next();
  }
}

/** The resolved company for this CRM request, or throw 403 (caller has no company access). */
export function requireCompany(): string {
  const c = getCompany();
  if (!c) throw new AppError(403, "No company selected or you have no CRM company access.");
  return c;
}

// Short doc-code prefix per company (OK / SM), used in lead/quote/order/return numbers. Cached
// process-wide (config is effectively static).
const codeCache = new Map<string, string>();
export async function companyCode(company: string): Promise<string> {
  const hit = codeCache.get(company);
  if (hit) return hit;
  const row = await prisma.companyConfig.findUnique({ where: { key: company }, select: { code: true } });
  const code = row?.code || company.slice(0, 2).toUpperCase();
  codeCache.set(company, code);
  return code;
}
