import prisma from "../../../../core/models/base.model";
import { resolveScope, assertRowInScope, resolveAssignment, rowInScope, ScopeResult } from "../../shared/scope";
import { getFeatureSet, holds, isGod } from "../../shared/access";
import { companyCode } from "../../shared/company";
import { notify } from "../../../Work/shared/workHelpers";
import { logActivity } from "../../../ActivityLog/helper/activityLog.helper";
import { notifyMentions } from "../../shared/mentions";
import { NotFoundError, AppError, ForbiddenError, ValidationError } from "../../../../core/errors/app.error";
import { assertTransition, allowedNext, isLeadForward, leadLadderIndex, LEAD_TERMINAL } from "../../shared/stateMachine";
import { probabilityFor, weightedValue, daysBetween, followUpStatus } from "../../shared/computed";
import { normalizePhone, searchPhoneDigits } from "../../shared/phone";
import { EXPORT_CAP } from "../../../../core/export/tableExport";

export interface LeadFilters {
  company?: string; outlet?: string; city?: string; stage?: string;
  priority?: string; channel?: string; agentId?: string; followUp?: string; from?: string; to?: string;
  search?: string; phone?: string;
  sortBy?: string; sortOrder?: "asc" | "desc";
  // Extended server-side filters (lead filter dialog):
  createdBy?: string;                 // createdById
  valueMin?: number | string; valueMax?: number | string; // estimatedValue range
  fuFrom?: string; fuTo?: string;     // next-follow-up date range
}

// Date columns the lead list may be sorted by (server-side). Anything else -> default (newest
// created first). Nullable columns sort their empties to the bottom regardless of direction.
const LEAD_SORTABLE = new Set(["createdAt", "updatedAt", "lastContactAt", "nextFollowUpAt", "dateReceived", "estimatedValue"]);
function leadOrderBy(f: LeadFilters = {}): any[] {
  const field = f.sortBy && LEAD_SORTABLE.has(f.sortBy) ? f.sortBy : "createdAt";
  const dir: "asc" | "desc" = f.sortOrder === "asc" ? "asc" : "desc";
  return [{ [field]: { sort: dir, nulls: "last" } }];
}

const SYSTEM_USER_ID = "00000000-0000-0000-0000-000000000000";
const ADMIN_USER_ID = "58c55d6a-910c-46f8-a422-4604bea6cd15";

// --- Timeline humanizers (sentence case) ---
const ACTIVITY_TITLE: Record<string, string> = {
  CALL: "Called", WHATSAPP: "WhatsApp sent", VISIT: "Visit logged", EMAIL: "Email sent",
  QUOTATION_SENT: "Quotation sent", NOTE: "Note added", OTHER: "Activity logged",
};
const ACTION_TITLE: Record<string, string> = {
  CREATE: "Lead created", UPDATE: "Lead updated", STATUS_CHANGE: "Stage changed",
  DELETE: "Lead deleted", RESTORE: "Lead restored", ASSIGN: "Agent assigned", PERMISSION_CHANGE: "Permissions changed",
  TRANSFER: "Lead transferred",
};
// Fields that are derived/noise and should not appear under "Show changes" (lastContactAt +
// nextFollowUpAt are driven by logging an activity and already shown in the entry headline).
const CHANGE_NOISE = new Set(["updatedAt", "updatedById", "createdById", "lastContactAt", "nextFollowUpAt", "probability", "weightedValue"]);

function sentenceCase(s: string | null | undefined): string | null {
  if (!s) return null;
  const t = String(s).replace(/_/g, " ").toLowerCase().trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : null;
}
// Flatten an AuditLog.changes object {field:{before,after}} into a display array, dropping noise.
function flattenChanges(changes: any): Array<{ field: string; before: any; after: any }> {
  if (!changes || typeof changes !== "object") return [];
  const out: Array<{ field: string; before: any; after: any }> = [];
  for (const [field, v] of Object.entries(changes as Record<string, any>)) {
    if (CHANGE_NOISE.has(field)) continue;
    if (v && typeof v === "object" && ("before" in v || "after" in v)) out.push({ field, before: (v as any).before ?? null, after: (v as any).after ?? null });
    else out.push({ field, before: null, after: v });
  }
  return out;
}

function filterWhere(f: LeadFilters = {}): Record<string, any> {
  const w: Record<string, any> = {};
  // company is NEVER taken from the body — the resolved company comes from scope.where (company.ts).
  if (f.outlet) w.outlet = f.outlet;
  if (f.city) w.city = { contains: f.city, mode: "insensitive" };
  if (f.stage) w.stage = f.stage;
  if (f.priority) w.priority = f.priority;
  if (f.channel) w.channel = f.channel;
  if (f.agentId) w.agentId = f.agentId;
  if (f.phone) { const n = normalizePhone(f.phone); if (n) w.phoneNormalized = n; } // exact national-number match
  if (f.search) {
    const s = String(f.search).trim();
    const sd = searchPhoneDigits(s);
    w.OR = [
      { customerName: { contains: s, mode: "insensitive" } },
      { leadNo: { contains: s, mode: "insensitive" } },
      ...(sd ? [{ phoneNormalized: { contains: sd } }] : []),
    ];
  }
  if (f.from || f.to) {
    w.dateReceived = {};
    if (f.from) w.dateReceived.gte = new Date(f.from);
    if (f.to) w.dateReceived.lte = new Date(f.to);
  }
  // Follow-up due preset (SQL, so paging/totals are correct). All require a nextFollowUpAt except NONE.
  // A follow-up only makes sense for an OPEN lead — WON/LOST are closed, so they never appear in the
  // date-based presets (fixes closed leads showing up in My Day / Overdue).
  if (f.followUp) {
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const endToday = new Date(); endToday.setHours(23, 59, 59, 999);
    const notClosed = () => { w.stage = { notIn: ["WON", "LOST"] }; };
    if (f.followUp === "OVERDUE") { w.nextFollowUpAt = { lt: start }; notClosed(); }
    else if (f.followUp === "DUE_TODAY") { w.nextFollowUpAt = { gte: start, lte: endToday }; notClosed(); }
    else if (f.followUp === "THIS_WEEK") { const wk = new Date(start); wk.setDate(wk.getDate() + 7); w.nextFollowUpAt = { gte: start, lte: wk }; notClosed(); }
    else if (f.followUp === "UPCOMING") { const t1 = new Date(start); t1.setDate(t1.getDate() + 1); const wk = new Date(start); wk.setDate(wk.getDate() + 7); w.nextFollowUpAt = { gte: t1, lte: wk }; notClosed(); }
    else if (f.followUp === "NONE") w.nextFollowUpAt = null;
  } else if (f.fuFrom || f.fuTo) {
    // Explicit next-follow-up date range (only when no preset above is set — same column).
    w.nextFollowUpAt = {};
    if (f.fuFrom) (w.nextFollowUpAt as any).gte = new Date(f.fuFrom);
    if (f.fuTo) (w.nextFollowUpAt as any).lte = new Date(f.fuTo);
  }
  if (f.createdBy) w.createdById = f.createdBy;
  const vMin = f.valueMin === "" || f.valueMin == null ? null : Number(f.valueMin);
  const vMax = f.valueMax === "" || f.valueMax == null ? null : Number(f.valueMax);
  if ((vMin != null && !isNaN(vMin)) || (vMax != null && !isNaN(vMax))) {
    w.estimatedValue = {};
    if (vMin != null && !isNaN(vMin)) (w.estimatedValue as any).gte = vMin;
    if (vMax != null && !isNaN(vMax)) (w.estimatedValue as any).lte = vMax;
  }
  return w;
}

/** Attach computed (never-stored) fields to a lead row. */
export function withComputed(l: any) {
  if (!l) return l;
  const probability = probabilityFor(l.stage);
  const fu = followUpStatus(l.nextFollowUpAt);
  return {
    ...l,
    probability,
    weightedValue: weightedValue(l.stage, l.estimatedValue),
    daysSinceContact: daysBetween(l.lastContactAt),
    leadAgeDays: daysBetween(l.dateReceived),
    followUpStatus: fu,
    allowedNextStages: allowedNext("lead", l.stage),
  };
}

/** Next human-readable lead code per company: "<CODE>-LD-0001" (e.g. OK-LD-0001, SM-LD-0001). Scans
 *  only this company's leads and continues from its highest trailing number, so each company has its
 *  own sequence and Okasha's existing LD-#### codes stay valid (and keep the count climbing). */
async function nextLeadNo(company: string): Promise<string> {
  const code = await companyCode(company);
  const rows = await prisma.lead.findMany({ where: { company: company as any, leadNo: { not: null } }, select: { leadNo: true } });
  let max = 0;
  // Only real lead codes: legacy "LD-0001" and new "OK-LD-0001" (ignore any non-code value).
  for (const r of rows) { const m = (r.leadNo || "").match(/(?:^|-)LD-(\d+)$/); if (m) max = Math.max(max, parseInt(m[1], 10)); }
  return `${code}-LD-${String(max + 1).padStart(4, "0")}`;
}

// List include: the lead's interest products (names). Lead scalars (leadNo, whatsapp, …) come anyway.
const LIST_INCLUDE = { leadProducts: { where: { isDeleted: null }, include: { product: { select: { id: true, name: true } } } } } as const;

/** Resolve each row's `products` display list: the linked catalogue products, else the latest
 *  quotation's line items, else [] (the frontend/export then falls back to the Requirement text). */
async function attachProducts(rows: any[]): Promise<void> {
  for (const r of rows) {
    r.products = Array.isArray(r.leadProducts)
      ? r.leadProducts.map((lp: any) => ({ id: lp.productId, name: lp.product?.name || "" })).filter((p: any) => p.name)
      : [];
    delete r.leadProducts;
  }
  const need = rows.filter((r) => !r.products.length);
  if (need.length) {
    const ids = need.map((r) => r.id);
    const quotes = await prisma.quotation.findMany({
      where: { leadId: { in: ids }, isDeleted: null },
      orderBy: { createdAt: "desc" },
      select: { leadId: true, items: { where: { isDeleted: null }, select: { description: true } } },
    });
    const byLead = new Map<string, any>();
    for (const q of quotes) if (q.leadId && !byLead.has(q.leadId)) byLead.set(q.leadId, q);
    for (const r of need) {
      const q = byLead.get(r.id);
      if (q) r.products = (q.items || []).map((it: any) => ({ name: it.description || "" })).filter((p: any) => p.name).slice(0, 10);
    }
  }
}

class LeadService {
  async get(userId: string, page = 1, pageSize = 10, filters: LeadFilters = {}) {
    const scope = await resolveScope(userId, "lead");
    const where = { AND: [{ isDeleted: null }, filterWhere(filters), scope.where] };
    const skip = (page - 1) * pageSize;
    let [data, totalSize] = await Promise.all([
      prisma.lead.findMany({ where, skip, take: pageSize, orderBy: leadOrderBy(filters), include: LIST_INCLUDE }),
      prisma.lead.count({ where }),
    ]);
    const rows = data.map(withComputed);
    await attachProducts(rows);
    // A6: follow-up filtering now happens in SQL (filterWhere), so pagination counts are correct.
    return { data: rows, totalSize, scope: scope.mode };
  }

  async total(userId: string, filters: LeadFilters = {}) {
    const scope = await resolveScope(userId, "lead");
    return prisma.lead.count({ where: { AND: [{ isDeleted: null }, filterWhere(filters), scope.where] } });
  }

  /** My Day summary strip: Overdue, Due today, Next 7 days, Contacted today, Won this month, and open
   *  pipeline value — all scoped to the caller and excluding closed (WON/LOST) leads from follow-ups. */
  async myDaySummary(userId: string) {
    const scope = await resolveScope(userId, "lead");
    const base: any = { AND: [{ isDeleted: null }, scope.where] };
    const open = (extra: any) => ({ AND: [{ isDeleted: null }, scope.where, { stage: { notIn: ["WON", "LOST"] } }, extra] });
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const endToday = new Date(); endToday.setHours(23, 59, 59, 999);
    const t1 = new Date(start); t1.setDate(t1.getDate() + 1);
    const wk = new Date(start); wk.setDate(wk.getDate() + 7);
    const monthStart = new Date(start.getFullYear(), start.getMonth(), 1);
    const [overdue, dueToday, next7, contactedToday, pipe, wonThisMonth] = await Promise.all([
      prisma.lead.count({ where: open({ nextFollowUpAt: { lt: start } }) }),
      prisma.lead.count({ where: open({ nextFollowUpAt: { gte: start, lte: endToday } }) }),
      prisma.lead.count({ where: open({ nextFollowUpAt: { gte: t1, lte: wk } }) }),
      prisma.lead.count({ where: { AND: [...base.AND, { lastContactAt: { gte: start, lte: endToday } }] } }),
      prisma.lead.aggregate({ _sum: { estimatedValue: true }, where: open({}) }),
      this.wonThisMonthCount(scope.where, monthStart),
    ]);
    return { overdue, dueToday, next7, contactedToday, wonThisMonth, openPipelineValue: pipe._sum.estimatedValue || 0 };
  }

  /** "Won this month" = leads whose stage CHANGED to WON within the current month, read from the audit
   *  trail (the stage-history date), scoped to the caller. Deliberately NOT "all WON leads" nor "WON
   *  leads merely updated this month": we count only a genuine transition from a non-WON stage to WON
   *  (audit `changes.stage.before` present and != WON), so a lead created or bulk-imported directly as
   *  WON (before = null) does not inflate the figure. */
  private async wonThisMonthCount(scopeWhere: any, monthStart: Date): Promise<number> {
    const wonAudit = await prisma.auditLog.findMany({
      where: { entity: "Lead", createdAt: { gte: monthStart }, changes: { path: ["stage", "after"], equals: "WON" } },
      select: { entityId: true, changes: true },
    });
    const wonIds = Array.from(new Set(
      wonAudit
        .filter((a) => { const b = (a.changes as any)?.stage?.before; return b != null && b !== "WON"; })
        .map((a) => a.entityId)
        .filter(Boolean),
    )) as string[];
    if (!wonIds.length) return 0;
    // Keep only those still in the caller's scope and still WON (a lead moved back out is not a win).
    return prisma.lead.count({ where: { AND: [{ id: { in: wonIds } }, { isDeleted: null }, scopeWhere, { stage: "WON" }] } });
  }

  /** All leads matching the current filters + sort (scope-respecting), capped at EXPORT_CAP + 1 so the
   *  caller can detect the ceiling. Mirrors get() exactly so the export matches the on-screen list. */
  async exportRows(userId: string, filters: LeadFilters = {}) {
    const scope = await resolveScope(userId, "lead");
    const where = { AND: [{ isDeleted: null }, filterWhere(filters), scope.where] };
    const data = await prisma.lead.findMany({ where, take: EXPORT_CAP + 1, orderBy: leadOrderBy(filters), include: LIST_INCLUDE });
    let rows = data.map(withComputed);
    await attachProducts(rows);
    if (filters.followUp) rows = rows.filter((r) => r.followUpStatus === filters.followUp);
    // Flatten for the export file: product names joined, agent code resolved (same column order as the list).
    const agentIds = Array.from(new Set(rows.map((r) => r.agentId).filter(Boolean))) as string[];
    const agents = agentIds.length ? await prisma.salesAgent.findMany({ where: { id: { in: agentIds } }, select: { id: true, agentCode: true } }) : [];
    const agentMap = new Map(agents.map((a) => [a.id, a.agentCode]));
    for (const r of rows) {
      r.productsText = (r.products || []).map((p: any) => p.name).join(", ") || (r.requirement ? String(r.requirement).slice(0, 60) : "");
      r.agentCode = r.agentId ? (agentMap.get(r.agentId) || "") : "";
    }
    return rows;
  }

  /**
   * A user who was @mentioned on a lead (or has replied in its thread) is a PARTICIPANT and may READ
   * the lead and reply, even when the lead's agent is outside their scope. This is the durable signal
   * behind the "You were mentioned …" notification (MENTION notification for the lead) OR an activity
   * they authored. Part of the lead access check — NOT a separate bypass.
   */
  private async isLeadParticipant(userId: string, leadId: string): Promise<boolean> {
    const [mention, authored] = await Promise.all([
      prisma.notification.findFirst({ where: { userId, entityType: "Lead", entityId: leadId, type: "MENTION" }, select: { id: true } }),
      prisma.leadActivity.findFirst({ where: { leadId, createdBy: userId, isDeleted: null }, select: { id: true } }),
    ]);
    return !!mention || !!authored;
  }

  /** Read access = within scope OR a participant (mentioned/replied). Throws 403 otherwise. */
  private async assertLeadReadable(userId: string, scope: ScopeResult, lead: { id: string; agentId?: string | null; createdById?: string | null }): Promise<boolean> {
    if (rowInScope(scope, lead)) return true;
    if (await this.isLeadParticipant(userId, lead.id)) return false; // readable, but not in scope (limited)
    throw new ForbiddenError("Lead is outside your scope");
  }

  async getById(userId: string, id: string) {
    const scope = await resolveScope(userId, "lead");
    // Company isolation: a lead outside the selected company is simply not found here.
    const lead = await prisma.lead.findFirst({ where: { id, company: scope.company as any }, include: LIST_INCLUDE });
    if (!lead || lead.isDeleted) return null;
    await this.assertLeadReadable(userId, scope, lead);
    const row = withComputed(lead);
    await attachProducts([row]);
    row.productIds = (row.products || []).map((p: any) => p.id).filter(Boolean); // for the edit form
    return row;
  }

  /** crm.lead.assign (2c): only holders may choose the agent a lead is assigned to. Everyone else's
   *  lead goes to their own agent (requested agentId ignored), enforced here on the backend. */
  private async canAssign(userId: string): Promise<boolean> {
    if (isGod(userId)) return true;
    return holds(await getFeatureSet(userId), "crm.lead.assign.*");
  }

  async create(userId: string, data: any) {
    const mentionIds: string[] | undefined = data.mentions; delete data.mentions; // not a Lead column
    const productIds: string[] | undefined = data.productIds; delete data.productIds; // -> LeadProduct rows
    const scope = await resolveScope(userId, "lead");
    data.company = scope.company;                       // server-authoritative; body company is ignored
    if (!data.leadNo) data.leadNo = await nextLeadNo(scope.company);
    const canAssign = await this.canAssign(userId);
    let unassigned = false;
    if (canAssign) {
      // Holder: honor the requested agent (still scope-checked). May legitimately be null.
      data.agentId = resolveAssignment(scope, data.agentId);
    } else if (scope.agentId) {
      // Non-holder with an agent profile: the lead goes to their OWN agent (requested ignored).
      data.agentId = scope.agentId;
    } else {
      // Non-holder with NO agent profile (e.g. front desk): create UNASSIGNED and alert managers,
      // rather than blocking. (Never throws — self-create of an unassigned lead is always allowed.)
      data.agentId = null;
      unassigned = true;
    }
    if (data.phone !== undefined) data.phoneNormalized = normalizePhone(data.phone);
    const created = await prisma.lead.gpCreate(data);
    const lead = Array.isArray(created) ? created[0] : created;
    if (lead?.id) await this.setLeadProducts(lead.id, productIds);
    if (unassigned && lead?.id) {
      // Notify managers (agents with ALL scope) so an unassigned lead doesn't sit unseen.
      try {
        const managers = await prisma.salesAgent.findMany({ where: { scope: "ALL", isDeleted: null, userId: { not: null } }, select: { userId: true } });
        await notify(managers.map((m) => m.userId), "LEAD_UNASSIGNED", `Unassigned lead: ${lead.customerName}`, "A lead was created without an agent. Please assign it.", "Lead", lead.id);
      } catch { /* best-effort */ }
    }
    // Notify the agent a lead was assigned to on creation (skips self-assignment and unassigned).
    if (!unassigned && lead?.id && data.agentId) await this.notifyLeadAssignment(userId, data.agentId, lead);
    if (lead?.id) await notifyMentions(userId, mentionIds, lead.id, lead.customerName || "a lead", data.notes);
    return created;
  }

  /** Notify the newly-assigned agent's user that a lead is now theirs (best-effort; skips self). */
  private async notifyLeadAssignment(actorUserId: string, agentId: string, lead: any): Promise<void> {
    if (!agentId || !lead?.id) return;
    try {
      const agent = await prisma.salesAgent.findFirst({ where: { id: agentId, isDeleted: null }, select: { userId: true } });
      if (agent?.userId && agent.userId !== actorUserId) {
        await notify([agent.userId], "LEAD_ASSIGNED", `Lead assigned: ${lead.customerName}`, "A lead was assigned to you.", "Lead", lead.id);
      }
    } catch { /* best-effort */ }
  }

  /** Replace a lead's interest-product links with the given set (idempotent; undefined = leave as is). */
  private async setLeadProducts(leadId: string, productIds: string[] | undefined): Promise<void> {
    if (productIds === undefined) return;
    const ids = Array.from(new Set((productIds || []).filter(Boolean)));
    await prisma.leadProduct.deleteMany({ where: { leadId } });
    if (ids.length) {
      // Only link products that exist (skip junk ids silently).
      const valid = await prisma.product.findMany({ where: { id: { in: ids }, isDeleted: null }, select: { id: true } });
      for (const p of valid) {
        await prisma.leadProduct.create({ data: { leadId, productId: p.id } }).catch(() => { /* dupe */ });
      }
    }
  }

  async update(userId: string, id: string, data: any) {
    const mentionIds: string[] | undefined = data.mentions; delete data.mentions; // not a Lead column
    const productIds: string[] | undefined = data.productIds; delete data.productIds; // -> LeadProduct rows
    const scope = await resolveScope(userId, "lead");
    const existing = await prisma.lead.findUnique({ where: { id } });
    if (!existing) throw new NotFoundError("Lead");
    assertRowInScope(scope, existing, "Lead");
    if (Object.prototype.hasOwnProperty.call(data, "agentId")) {
      // Reassigning requires crm.lead.assign; otherwise the field is ignored (keeps current agent).
      if (await this.canAssign(userId)) data.agentId = resolveAssignment(scope, data.agentId);
      else delete data.agentId;
    }
    if (Object.prototype.hasOwnProperty.call(data, "stage")) delete data.stage; // stage only via /transition
    if (Object.prototype.hasOwnProperty.call(data, "company")) delete data.company; // a lead never changes company
    if (Object.prototype.hasOwnProperty.call(data, "phone")) data.phoneNormalized = normalizePhone(data.phone);
    // Detect a genuine reassignment (after the canAssign resolution) so we can notify the new agent.
    const reassignedTo = (Object.prototype.hasOwnProperty.call(data, "agentId") && data.agentId && data.agentId !== existing.agentId) ? data.agentId : null;
    const updated = await prisma.lead.gpUpdate(id, data);
    await this.setLeadProducts(id, productIds);
    if (reassignedTo) await this.notifyLeadAssignment(userId, reassignedTo, existing);
    await notifyMentions(userId, mentionIds, id, existing.customerName || "a lead", data.notes);
    return updated;
  }

  async remove(userId: string, id: string) {
    const scope = await resolveScope(userId, "lead");
    const existing = await prisma.lead.findUnique({ where: { id } });
    if (!existing) throw new NotFoundError("Lead");
    assertRowInScope(scope, existing, "Lead");
    return prisma.lead.gpSoftDelete(id);
  }

  async restore(userId: string, id: string) {
    const scope = await resolveScope(userId, "lead");
    const existing = await prisma.lead.findUnique({ where: { id } });
    if (!existing) throw new NotFoundError("Lead");
    assertRowInScope(scope, existing, "Lead");
    return prisma.lead.gpRestore(id);
  }

  async assign(userId: string, id: string, agentId: string | null) {
    const scope = await resolveScope(userId, "lead");
    const existing = await prisma.lead.findUnique({ where: { id } });
    if (!existing) throw new NotFoundError("Lead");
    assertRowInScope(scope, existing, "Lead");
    const target = resolveAssignment(scope, agentId);
    return prisma.lead.update({ where: { id }, data: { agentId: target, updatedBy: userId } });
  }

  /** Users the caller may @mention (for the mention picker): everyone for a manager (ALL scope),
   *  otherwise their own team's members. Returns [{ userId, name, username }], excluding self. */
  async mentionables(userId: string) {
    const scope = await resolveScope(userId, "lead");
    const sel = { id: true, username: true, employee: { select: { name: true, surname: true } } } as const;
    let users: any[] = [];
    if (isGod(userId) || scope.mode === "ALL") {
      users = await prisma.user.findMany({ where: { isDeleted: null }, select: sel, take: 1000 });
    } else if (scope.agentId) {
      const me = await prisma.salesAgent.findUnique({ where: { id: scope.agentId }, select: { id: true, teamLeadId: true } });
      const teamLead = me?.teamLeadId ?? me?.id;
      if (teamLead) {
        const team = await prisma.salesAgent.findMany({ where: { isDeleted: null, userId: { not: null }, OR: [{ id: teamLead }, { teamLeadId: teamLead }] }, select: { userId: true } });
        const ids = team.map((t) => t.userId).filter((x): x is string => !!x);
        if (ids.length) users = await prisma.user.findMany({ where: { id: { in: ids }, isDeleted: null }, select: sel });
      }
    }
    return users
      .map((u) => ({ userId: u.id, username: u.username, name: u.employee ? `${u.employee.name || ""} ${u.employee.surname || ""}`.trim() || u.username : u.username }))
      .filter((u) => u.userId !== userId);
  }

  /** The full team an agent belongs to: the team lead + all its members (regardless of whether the
   *  given agent is the lead or a member). Used to constrain transfers to "the same team". */
  private async teamAgentIds(agentId: string): Promise<string[]> {
    const me = await prisma.salesAgent.findUnique({ where: { id: agentId }, select: { id: true, teamLeadId: true } });
    if (!me) return [];
    const leadId = me.teamLeadId ?? me.id; // the team's lead id
    const team = await prisma.salesAgent.findMany({ where: { isDeleted: null, OR: [{ id: leadId }, { teamLeadId: leadId }] }, select: { id: true } });
    return team.map((a) => a.id);
  }

  /**
   * 2d — Transfer a lead to another agent. Requires crm.lead.transfer (route-gated) + a reason. An
   * ALL-scope manager may transfer to anyone; everyone else only within their own team. The transfer
   * is recorded on the timeline (ActivityLog TRANSFER) and both the previous and new agent's users are
   * notified.
   */
  async transfer(userId: string, id: string, toAgentId: string, reason: string) {
    if (!reason || !reason.trim()) throw new ValidationError("A reason is required to transfer a lead.");
    const scope = await resolveScope(userId, "lead");
    const lead = await prisma.lead.findUnique({ where: { id } });
    if (!lead || lead.isDeleted) throw new NotFoundError("Lead");
    assertRowInScope(scope, lead, "Lead");

    const toAgent = await prisma.salesAgent.findFirst({ where: { id: toAgentId, isDeleted: null }, select: { id: true, userId: true, agentCode: true, isActive: true } });
    if (!toAgent) throw new NotFoundError("Target agent");
    if (toAgent.id === lead.agentId) throw new ValidationError("The lead is already assigned to that agent.");

    // Authorization: ALL scope -> anyone; otherwise the target must be in the caller's own team.
    if (scope.mode !== "ALL") {
      if (!scope.agentId) throw new ForbiddenError("Your account isn't linked to a sales agent, so you can't transfer leads.");
      const team = await this.teamAgentIds(scope.agentId);
      if (!team.includes(toAgentId)) throw new ForbiddenError("You can only transfer leads to an agent in your own team.");
    }

    const fromAgentId = lead.agentId;
    const updated = await prisma.lead.update({ where: { id }, data: { agentId: toAgentId, updatedBy: userId } });

    // Timeline entry (reason) — correlates with the agentId audit change into one "Lead transferred" row.
    try {
      const fromAgent = fromAgentId ? await prisma.salesAgent.findUnique({ where: { id: fromAgentId }, select: { userId: true, agentCode: true } }) : null;
      await logActivity({ userId, action: "TRANSFER", entityType: "Lead", entityId: id, description: `Transferred ${fromAgent?.agentCode ? `from ${fromAgent.agentCode} ` : ""}to ${toAgent.agentCode}: ${reason.trim()}` } as any);
      // Notify both the previous and the new agent's users.
      await notify([fromAgent?.userId, toAgent.userId], "LEAD_TRANSFER", `Lead transferred: ${lead.customerName}`, reason.trim(), "Lead", id);
    } catch { /* best-effort */ }

    return updated;
  }

  /** Coerce an incoming estimated value to a positive integer (PKR), or null when absent/invalid. */
  private toPositiveValue(v: any): number | null {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  /**
   * A lead may only enter WON with a real deal value behind it: either its own estimatedValue > 0,
   * or a non-deleted linked quotation/order whose total > 0. This stops "won" leads that carry no
   * money, which silently skew every won-value / conversion / average-deal report. `candidateValue`
   * is the value being set in this same operation (if any), checked before the stored one.
   */
  private async assertWonValue(leadId: string, candidateValue: number | null | undefined) {
    if ((candidateValue ?? 0) > 0) return;
    const [order, quote] = await Promise.all([
      prisma.salesOrder.findFirst({ where: { leadId, isDeleted: null, total: { gt: 0 } }, select: { id: true } }),
      prisma.quotation.findFirst({ where: { leadId, isDeleted: null, total: { gt: 0 } }, select: { id: true } }),
    ]);
    if (!order && !quote) {
      throw new ValidationError(
        "A won lead needs a deal value greater than 0, or a linked quotation or order with a total. Set the estimated value (or create a quotation/order) before marking it won.",
      );
    }
  }

  /** Server-enforced stage change. Reason required for LOST / ON_HOLD; a deal value required for WON. */
  async transition(userId: string, id: string, to: string, reason: string | null, estimatedValue?: any) {
    const scope = await resolveScope(userId, "lead");
    const lead = await prisma.lead.findUnique({ where: { id } });
    if (!lead || lead.isDeleted) throw new NotFoundError("Lead");
    assertRowInScope(scope, lead, "Lead");
    assertTransition("lead", lead.stage, to, reason);
    const data: any = { stage: to, updatedBy: userId, updatedAt: new Date() };
    if (to === "LOST") { data.lostReason = reason; data.stageReason = reason; }
    else if (to === "ON_HOLD") { data.stageReason = reason; }
    if (["CONTACTED", "QUALIFIED", "QUOTATION", "NEGOTIATION"].includes(to)) data.lastContactAt = new Date();
    if (to === "WON") {
      const v = this.toPositiveValue(estimatedValue);
      await this.assertWonValue(lead.id, v ?? lead.estimatedValue);
      if (v) data.estimatedValue = v;
    }
    const updated = await prisma.lead.update({ where: { id }, data });
    return { ...withComputed(updated), from: lead.stage, to };
  }

  /**
   * Part B — the ONE combined "log activity (+ move stage)" operation. Both logging an activity and
   * changing a stage go through here, so the two defects can't recur:
   *   - every stage change carries an activity (type + required outcome);
   *   - logging an activity advances the stage automatically, FORWARD ONLY:
   *       contact (call/WhatsApp/visit/email) on a NEW lead  -> CONTACTED
   *       outcome "interested"                                -> QUALIFIED (if not already further)
   *       "Quotation sent" (type or outcome)                  -> QUOTATION
   *       markLost (outcome "not interested", confirmed)      -> LOST (reason required)
   *   - QUOTATION is NOT gated on having a quotation, and is reversible (see stateMachine LEAD table);
   *     a supplied quotationId is only checked to belong to this lead.
   * The activity row + the stage-change audit are written in the same request, so the timeline shows
   * them as ONE entry. Returns { from, to } so the controller can log + the client can refresh.
   */
  async logActivity(userId: string, input: any) {
    const { leadId, type, outcome, notes, nextFollowUpAt, toStage, reason, quotationId, markLost, mentions, estimatedValue } = input || {};
    const scope = await resolveScope(userId, "lead");
    const lead = await prisma.lead.findUnique({ where: { id: leadId } });
    if (!lead || lead.isDeleted) throw new NotFoundError("Lead");
    if (!rowInScope(scope, lead)) {
      // A participant (mentioned / previously replied) may reply with a NOTE, but not move the stage,
      // mark it lost, or log a contact outcome — those stay scope-only.
      if (!(await this.isLeadParticipant(userId, lead.id))) throw new ForbiddenError("Lead is outside your scope");
      if (toStage || markLost || !["NOTE", "OTHER"].includes(type)) {
        throw new ForbiddenError("You can reply with a note on this lead, but not change its stage.");
      }
    }
    if (!type) throw new ValidationError("An activity type is required.");
    // A contact activity, a stage move, or marking lost must state an outcome/response; a bare
    // note/other activity need not.
    const outcomeRequired = !["NOTE", "OTHER"].includes(type) || !!toStage || !!markLost;
    if (outcomeRequired && (!outcome || !String(outcome).trim())) throw new ValidationError("An outcome / response is required.");

    const furthest = (a: string, b: string) => (leadLadderIndex(b) > leadLadderIndex(a) ? b : a);
    const o = String(outcome).toLowerCase();
    const isContact = ["CALL", "WHATSAPP", "VISIT", "EMAIL"].includes(type);

    // Decide the target stage.
    let target: string | null = null;
    if (markLost) {
      if (!reason || !String(reason).trim()) throw new ValidationError("A reason is required to mark the lead lost.");
      if (!LEAD_TERMINAL.has(lead.stage)) target = "LOST";
    } else if (toStage && toStage !== lead.stage) {
      // Explicit stage from the combined dialog: follow the single-step state machine (the dialog only
      // offers allowedNext), which also enforces forward-only + reason-required for LOST / ON_HOLD.
      assertTransition("lead", lead.stage, toStage, reason);
      target = toStage;
    } else if (!toStage && !LEAD_TERMINAL.has(lead.stage)) {
      // Auto-advance from the activity (forward only).
      let t: string = lead.stage;
      if (isContact && lead.stage === "NEW") t = furthest(t, "CONTACTED");
      if (o.includes("interested") && !o.includes("not interested")) t = furthest(t, "QUALIFIED");
      if (type === "QUOTATION_SENT" || o.includes("quotation sent")) t = furthest(t, "QUOTATION");
      if (t !== lead.stage && isLeadForward(lead.stage, t)) target = t;
    }

    // NOTE: moving to QUOTATION (or logging "Quotation sent") no longer requires the lead to have a
    // quotation — the stage is just a pipeline position. Creating a quotation stays optional and can be
    // done from the lead page at any stage before WON/LOST. We still validate that an explicitly supplied
    // quotationId belongs to this lead, so a stray/foreign id can't be attached.
    if (quotationId) {
      const q = await prisma.quotation.findFirst({ where: { id: quotationId, leadId: lead.id, isDeleted: null } });
      if (!q) throw new ValidationError("That quotation does not belong to this lead.");
    }

    // A lead can only reach WON with a real deal value (its own estimatedValue, a value supplied in
    // this dialog, or a linked quotation/order total). Checked BEFORE we write the activity, so a
    // rejected win never leaves an orphan activity row behind.
    const wonValue = target === "WON" ? this.toPositiveValue(estimatedValue) : null;
    if (target === "WON") await this.assertWonValue(lead.id, wonValue ?? lead.estimatedValue);

    const occurredAt = new Date();
    const nf = nextFollowUpAt ? new Date(nextFollowUpAt) : null;
    const act = await prisma.leadActivity.create({
      data: { leadId: lead.id, type, outcome: outcome ?? null, occurredAt, nextFollowUpAt: nf, notes: notes ?? null, agentId: lead.agentId, createdBy: userId },
    });

    const data: any = { lastContactAt: occurredAt };
    if (nf) data.nextFollowUpAt = nf;
    let movedTo: string | null = null;
    if (target && target !== lead.stage) {
      data.stage = target; data.updatedBy = userId; data.updatedAt = new Date();
      if (target === "LOST") { data.lostReason = reason; data.stageReason = reason; }
      else if (target === "ON_HOLD") { data.stageReason = reason; }
      if (target === "WON" && wonValue) data.estimatedValue = wonValue;
      movedTo = target;
    }
    await prisma.lead.update({ where: { id: lead.id }, data });
    await notifyMentions(userId, mentions, lead.id, lead.customerName || "a lead", notes);
    return { activity: act, leadId: lead.id, from: lead.stage, to: movedTo, stageMoved: !!movedTo, customerName: lead.customerName };
  }

  /** Convert a Visitor into a Lead (one lead per visitor). */
  async fromVisitor(userId: string, visitorId: string) {
    const scope = await resolveScope(userId, "lead");
    if (!visitorId) throw new AppError(400, "visitorId is required");
    const existing = await prisma.lead.findFirst({ where: { visitorId } });
    if (existing) throw new AppError(409, "This visitor has already been converted to a lead");
    const v = await prisma.visitor.findUnique({ where: { id: visitorId } });
    if (!v) throw new NotFoundError("Visitor");
    const agentId = resolveAssignment(scope, null); // own/team -> self; admin -> unassigned
    const lead = await prisma.lead.gpCreate({
      customerName: v.name, phone: v.phone ?? null, requirement: v.purpose ?? v.notes ?? null,
      channel: "WALK_IN", stage: "NEW", visitorId, agentId, company: "OKASHASMART", createdBy: userId,
      lastContactAt: v.timeIn ?? v.visitDate ?? new Date(),
    });
    return lead;
  }

  /**
   * Merged timeline: ONE entry per user action (newest first). A single action can touch three
   * sources — a LeadActivity (the touch), a system ActivityLog, and AuditLog field diffs — which were
   * previously shown as 3 separate rows. Here they are correlated (same actor, within a short time
   * window) and collapsed into one readable, sentence-case entry. Raw field changes are returned
   * separately under `changes` so the UI can hide them behind "Show changes".
   */
  async timeline(userId: string, id: string) {
    const scope = await resolveScope(userId, "lead");
    const lead = await prisma.lead.findUnique({ where: { id } });
    if (!lead || lead.isDeleted) throw new NotFoundError("Lead");
    await this.assertLeadReadable(userId, scope, lead);

    const [acts, legacy, audit] = await Promise.all([
      prisma.leadActivity.findMany({ where: { leadId: id, isDeleted: null } }),
      // Explicit select so metadata survives the global list-blob strip (needed for the timeline).
      prisma.activityLog.findMany({
        where: { entityType: "Lead", entityId: id },
        orderBy: { createdAt: "desc" },
        select: { id: true, createdAt: true, action: true, description: true, metadata: true, userId: true },
      }),
      prisma.auditLog.findMany({ where: { entity: "Lead", entityId: id }, orderBy: { createdAt: "desc" }, take: 200 }),
    ]);

    // Normalize every raw row to a common correlation shape (use createdAt for correlation — the time
    // the row was written, which is shared across the three sources of one action).
    type Raw = { src: "activity" | "log" | "audit"; at: number; actorId: string | null; payload: any };
    const raws: Raw[] = [];
    for (const a of acts) raws.push({ src: "activity", at: new Date((a as any).createdAt ?? a.occurredAt ?? 0).getTime(), actorId: (a as any).createdById ?? (a as any).createdBy ?? null, payload: a });
    for (const l of legacy) raws.push({ src: "log", at: new Date(l.createdAt as any).getTime(), actorId: (l as any).userId ?? null, payload: l });
    for (const au of audit) raws.push({ src: "audit", at: new Date((au as any).createdAt).getTime(), actorId: (au as any).userId ?? null, payload: au });

    // Correlate into actions: same actor + same 3s bucket (one request writes all its rows within ms).
    const BUCKET = 3000;
    const groups = new Map<string, Raw[]>();
    for (const r of raws) {
      const key = `${r.actorId ?? "-"}|${Math.floor(r.at / BUCKET)}`;
      (groups.get(key) ?? groups.set(key, []).get(key)!).push(r);
    }

    // Resolve actor display names in one query.
    const actorIds = Array.from(new Set(raws.map((r) => r.actorId).filter(Boolean))) as string[];
    const users = actorIds.length
      ? await prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, username: true, employee: { select: { name: true, surname: true } } } })
      : [];
    const nameOf = (uid: string | null) => {
      if (!uid) return null;
      if (uid === SYSTEM_USER_ID) return { id: uid, name: "System" };
      if (uid === ADMIN_USER_ID) return { id: uid, name: "Admin" };
      const u = users.find((x) => x.id === uid);
      if (!u) return { id: uid, name: "Unknown user" };
      const nm = u.employee ? `${u.employee.name || ""} ${u.employee.surname || ""}`.trim() : "";
      return { id: uid, name: nm || u.username };
    };

    const entries = Array.from(groups.values()).map((g) => {
      const activity = g.find((r) => r.src === "activity")?.payload;
      const log = g.find((r) => r.src === "log")?.payload;
      const audits = g.filter((r) => r.src === "audit").map((r) => r.payload);
      const at = new Date(Math.min(...g.map((r) => r.at))).toISOString();
      const actor = nameOf(g[0].actorId);

      // Collect field changes from audit rows + any activity-log metadata.changes, dropping noise.
      let changes: Array<{ field: string; before: any; after: any }> = [];
      for (const au of audits) changes = changes.concat(flattenChanges(au.changes));
      if (log?.metadata && (log.metadata as any).changes) changes = changes.concat(flattenChanges((log.metadata as any).changes));

      let kind = "edit";
      let title = "Updated";
      let type: string | null = null, outcome: string | null = null, notes: string | null = null, nextFollowUpAt: any = null, occurredAt: any = null;

      if (activity) {
        kind = "activity";
        type = activity.type;
        title = ACTIVITY_TITLE[activity.type] || "Activity logged";
        outcome = sentenceCase(activity.outcome);
        notes = activity.notes || null;
        nextFollowUpAt = activity.nextFollowUpAt || null;
        occurredAt = activity.occurredAt || null;
      } else if (log) {
        kind = log.action === "STATUS_CHANGE" ? "stage" : "system";
        title = ACTION_TITLE[log.action] || sentenceCase(log.action) || "Updated";
        notes = log.description || null;
      } else if (audits.length) {
        const a0 = audits[0];
        kind = a0.action === "STATUS_CHANGE" ? "stage" : "edit";
        title = ACTION_TITLE[a0.action] || sentenceCase(a0.action) || "Updated";
      }

      // Fold a co-occurring stage change into the entry (so "Called + moved to Qualified" is ONE row).
      const stageChange = changes.find((c) => c.field === "stage");
      let stageTo: string | null = null;
      if (stageChange && stageChange.after) {
        stageTo = sentenceCase(String(stageChange.after));
        changes = changes.filter((c) => c.field !== "stage");
      }

      return {
        id: (activity?.id || log?.id || audits[0]?.id || at) as string,
        at, occurredAt, kind, title,
        type, outcome, notes, nextFollowUpAt, stageTo,
        actor,
        ...(changes.length ? { changes } : {}),
      };
    });

    entries.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
    return entries;
  }
}

export default LeadService;
