import prisma from "../../../../core/models/base.model";
import { requireCompany } from "../../shared/company";
import { ForbiddenError } from "../../../../core/errors/app.error";

const include = {
  employee: { select: { id: true, name: true, surname: true, code: true, company: true } },
  teamLead: { select: { id: true, agentCode: true } },
  // The agent's login (via SalesAgent.userId). Null -> no login -> the agent cannot use the CRM.
  user: { select: { id: true, username: true } },
};

// Every agent query is scoped to the selected company (agents belong to one company each).
class SalesAgentService {
  getAll() {
    return prisma.salesAgent.findMany({ where: { isDeleted: null, company: requireCompany() as any }, include, orderBy: { agentCode: "asc" } });
  }
  async get(page = 1, pageSize = 10) {
    const where = { isDeleted: null, company: requireCompany() as any };
    const skip = (page - 1) * pageSize;
    const [data, totalSize] = await Promise.all([
      prisma.salesAgent.findMany({ where, include, skip, take: pageSize, orderBy: { agentCode: "asc" } }),
      prisma.salesAgent.count({ where }),
    ]);
    return { data, totalSize };
  }
  getById(id: string) {
    return prisma.salesAgent.findFirst({ where: { id, company: requireCompany() as any }, include: { ...include, members: { where: { isDeleted: null }, select: { id: true, agentCode: true, employee: { select: { name: true, surname: true } } } } } });
  }
  /** Throw 403 unless the agent exists in the selected company. */
  private async assertAgentCompany(id: string): Promise<void> {
    const a = await prisma.salesAgent.findFirst({ where: { id, company: requireCompany() as any }, select: { id: true } });
    if (!a) throw new ForbiddenError("Agent is outside the selected company");
  }
  /**
   * Aggregate stats for the agent detail page. Sales rows carry a loose `agentId` column (no Prisma
   * relation), so each metric is a direct count/sum filtered by agentId. "This month" uses updatedAt
   * as the won-at proxy (leads have no wonAt timestamp). Pipeline = sum of open-stage estimatedValue.
   */
  async stats(id: string) {
    const agent: any = await this.getById(id);
    if (!agent) return null;
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    const OPEN_STAGES: any[] = ["NEW", "CONTACTED", "QUALIFIED", "QUOTATION", "NEGOTIATION", "ON_HOLD"];
    const base = { agentId: id, isDeleted: null };
    const [leads, quotations, orders, returns, wonLeads, openLeads, wonThisMonth, recentActivity, recentLeads, dueToday, overdue] = await Promise.all([
      prisma.lead.count({ where: base }),
      prisma.quotation.count({ where: base }),
      prisma.salesOrder.count({ where: base }),
      prisma.salesReturn.count({ where: base }),
      prisma.lead.findMany({ where: { ...base, stage: "WON" }, select: { estimatedValue: true } }),
      prisma.lead.findMany({ where: { ...base, stage: { in: OPEN_STAGES } }, select: { estimatedValue: true } }),
      prisma.lead.findMany({ where: { ...base, stage: "WON", updatedAt: { gte: monthStart } }, select: { estimatedValue: true } }),
      prisma.leadActivity.findMany({ where: { agentId: id, isDeleted: null }, orderBy: { occurredAt: "desc" }, take: 10, select: { id: true, type: true, outcome: true, notes: true, occurredAt: true, leadId: true } }),
      prisma.lead.findMany({ where: base, orderBy: { updatedAt: "desc" }, take: 10, select: { id: true, customerName: true, stage: true, estimatedValue: true, city: true, nextFollowUpAt: true } }),
      // Open leads whose next follow-up is today, and those already overdue (server-computed).
      prisma.lead.count({ where: { ...base, stage: { in: OPEN_STAGES }, nextFollowUpAt: { gte: todayStart, lte: todayEnd } } }),
      prisma.lead.count({ where: { ...base, stage: { in: OPEN_STAGES }, nextFollowUpAt: { lt: todayStart } } }),
    ]);
    const sum = (arr: any[]) => arr.reduce((t, x) => t + (x.estimatedValue || 0), 0);
    const wonValueThisMonth = sum(wonThisMonth);
    const target = agent.monthlyTarget ?? null;
    const achievedPct = target && target > 0 ? Math.round((wonValueThisMonth / target) * 100) : null;
    const conversionRate = leads > 0 ? Math.round((wonLeads.length / leads) * 100) : 0;
    return {
      agent,
      counts: { leads, quotations, orders, returns, wonLeads: wonLeads.length },
      target, wonValueThisMonth, achievedPct, conversionRate,
      wonValue: sum(wonLeads), pipelineValue: sum(openLeads),
      dueToday, overdue,
      recentActivity, recentLeads,
    };
  }

  /** Paginated activity feed for one agent (Activity tab). Lead names resolved (no raw ids). */
  async activity(id: string, page = 1, pageSize = 20, range: { from?: string; to?: string } = {}) {
    const skip = (Math.max(1, page) - 1) * pageSize;
    const where: any = { agentId: id, isDeleted: null };
    if (range.from || range.to) { where.occurredAt = {}; if (range.from) where.occurredAt.gte = new Date(range.from); if (range.to) where.occurredAt.lte = new Date(range.to); }
    const [rows, totalSize] = await Promise.all([
      prisma.leadActivity.findMany({ where, orderBy: { occurredAt: "desc" }, skip, take: Math.min(pageSize, 100), select: { id: true, type: true, outcome: true, notes: true, occurredAt: true, nextFollowUpAt: true, leadId: true } }),
      prisma.leadActivity.count({ where }),
    ]);
    const leadIds = Array.from(new Set(rows.map((r) => r.leadId)));
    const leads = leadIds.length ? await prisma.lead.findMany({ where: { id: { in: leadIds } }, select: { id: true, customerName: true } }) : [];
    const nameOf = new Map(leads.map((l) => [l.id, l.customerName]));
    return { data: rows.map((r) => ({ ...r, leadName: nameOf.get(r.leadId) || null })), totalSize };
  }
  me(userId: string) {
    // The caller's agent IN the selected company (they may be an agent in several).
    return prisma.salesAgent.findFirst({ where: { userId, company: requireCompany() as any, isDeleted: null }, include });
  }
  total() {
    return prisma.salesAgent.count({ where: { isDeleted: null, company: requireCompany() as any } });
  }
  /** Create an agent in the SELECTED company (the agent-form's company picker drives X-Company-Id).
   *  Resolves the linked User from the employeeId (employee create auto-creates a user). */
  async create(data: any) {
    const company = requireCompany();
    let { userId } = data;
    if (!userId && data.employeeId) {
      const user = await prisma.user.findFirst({ where: { employeeId: data.employeeId, isDeleted: null }, select: { id: true } });
      userId = user?.id ?? null;
    }
    return prisma.salesAgent.gpCreate({ ...data, userId, company });
  }
  async update(id: string, data: any) {
    await this.assertAgentCompany(id);
    if (Object.prototype.hasOwnProperty.call(data, "company")) delete data.company; // an agent never changes company
    return prisma.salesAgent.gpUpdate(id, data);
  }
  async remove(id: string) {
    await this.assertAgentCompany(id);
    return prisma.salesAgent.gpSoftDelete(id);
  }
  async restore(id: string) {
    await this.assertAgentCompany(id);
    return prisma.salesAgent.gpRestore(id);
  }
  search(term: string, page = 1, pageSize = 10) {
    const t = String(term || "").trim();
    const where: any = { isDeleted: null, company: requireCompany() as any };
    if (t) where.OR = [{ agentCode: { contains: t, mode: "insensitive" } }, { outlet: { contains: t, mode: "insensitive" } }];
    const skip = (Math.max(1, page) - 1) * pageSize;
    return prisma.salesAgent.findMany({ where, include, skip, take: pageSize, orderBy: { agentCode: "asc" } });
  }
}

export default SalesAgentService;
