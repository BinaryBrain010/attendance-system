/**
 * Sensitive attendance sub-features that a broad ANCESTOR wildcard (e.g. "attendance.*" or
 * "attendance.update.*") must NOT imply — they require an EXACT grant.
 *
 * Why: these are deliberate, separately-granted capabilities. If the hierarchy let "attendance.*"
 * grant them, then every role that can see/edit attendance would also:
 *   - edit attendance DIRECTLY with no approval (defeating the whole AttendanceRequest flow), and
 *   - run the Excel import, and
 *   - approve their own correction requests.
 * Keeping them explicit means "Update Directly", "Excel Import" and "Approve request" are held only
 * by the roles actually granted them (Admin / HR / Executives / specific receptions).
 *
 * Both the RBAC middleware (requirePermission.holds) and the controller-level checks
 * (access.model.isFeatureAllowed) consult this, so route enforcement and in-service
 * checkUserPermission() calls stay consistent.
 */
export const EXPLICIT_ONLY_FEATURES: ReadonlySet<string> = new Set<string>([
  "attendance.update.direct.*",
  "attendance.excelImport.*",
  "attendance.request.approve.*",
  // Bulk password reset (Access Control > Users): a destructive, separately-granted capability that
  // must NOT be implied by a broad user.* / user.password.* wildcard — only roles explicitly granted
  // it (Admin) can reset many users' passwords and revoke their sessions at once.
  "user.password.bulkReset.*",
  // Partner Catalogue API management (Access Control / CRM Setup > Partners): issuing API keys,
  // webhook secrets and exposing the catalogue to external partners is a deliberate, Admin-only
  // capability that a broad crm.* wildcard must NOT imply.
  "crm.partner.manage.*",
]);

/** True when `feature` must be granted exactly (no ancestor-wildcard implication). */
export function requiresExplicitGrant(feature: string): boolean {
  return EXPLICIT_ONLY_FEATURES.has(feature);
}
