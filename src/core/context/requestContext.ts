/**
 * Per-request context, carried implicitly via AsyncLocalStorage so that the Prisma client
 * extension (src/core/audit) can stamp createdById/updatedById/deletedById and write AuditLog
 * rows without every service having to thread a userId through its calls.
 *
 * Populated by src/core/context/contextMiddleware.ts right after the auth middleware sets
 * req.userId. Crons, imports and seeders that run outside the request cycle must wrap their work
 * in runAsSystem(...) so their writes are attributed to the System user instead of being blank.
 */
import { AsyncLocalStorage } from "node:async_hooks";

// Fixed id of the seeded System user (see seeder.ts / seedSystemUser). All-zero uuid, 36 chars.
export const SYSTEM_USER_ID = "00000000-0000-0000-0000-000000000000";
export const SYSTEM_USERNAME = "system";

export interface RequestContext {
  userId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  platform?: string | null; // "Admin" | "Attendance App" | "Mobile" | "system" | null
  requestId?: string | null;
  // Impersonation ("login as user"): when an admin is acting as another user, `userId` is the TARGET
  // (so scope and data behave exactly as that user), while these carry the real admin + session id.
  impersonatorId?: string | null;
  impersonationId?: string | null;
  // Multi-company CRM: the company the caller selected for this request (X-Company-Id), already
  // validated against their allowed companies by the resolveCompany middleware. CRM services read it
  // via getCompany() and filter/stamp every query — the body is never trusted for company.
  company?: string | null;
}

const als = new AsyncLocalStorage<RequestContext>();
export default als;
export { als };

export function getContext(): RequestContext | undefined {
  return als.getStore();
}

export function getActorId(): string | null {
  const s = als.getStore();
  return s && s.userId ? s.userId : null;
}

/** The real admin behind an impersonated request (null when not impersonating). Used to attribute
 *  createdBy/updatedBy and audit rows to the admin while scope still runs as the target user. */
export function getImpersonatorId(): string | null {
  const s = als.getStore();
  return s && s.impersonatorId ? s.impersonatorId : null;
}

export function getImpersonationId(): string | null {
  const s = als.getStore();
  return s && s.impersonationId ? s.impersonationId : null;
}

/** The CRM company selected for this request (set by resolveCompany middleware), or null. */
export function getCompany(): string | null {
  const s = als.getStore();
  return s && s.company ? s.company : null;
}

/** Set the resolved company on the live request context (called by resolveCompany after validation). */
export function setCompany(company: string | null): void {
  const s = als.getStore();
  if (s) s.company = company;
}

export function runWithContext<T>(ctx: RequestContext, fn: () => T): T {
  return als.run(ctx, fn);
}

/** Run fn attributed to the System user (crons, imports, seeders). */
export function runAsSystem<T>(fn: () => T, extra?: Partial<RequestContext>): T {
  return als.run({ userId: SYSTEM_USER_ID, platform: "system", ...extra }, fn);
}
