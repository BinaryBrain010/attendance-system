import prisma from "../../../../core/models/base.model";
import { resolveScope } from "../../shared/scope";
import { requireCompany } from "../../shared/company";
import { OPEN_STAGES, weightedValue, probabilityFor } from "../../shared/computed";
import { normalizePhone } from "../../shared/phone";
import { computeCustomerStatus, type CustomerStatus } from "../../shared/customerStatus";
import { ForbiddenError, ValidationError } from "../../../../core/errors/app.error";

/** Common filter -> where fragment (outlet / city / agent / channel / date range). Company is applied
 *  by scope.where (resolved), never taken from the body. */
function baseWhere(f: any = {}, dateField = "createdAt"): Record<string, any> {
  const w: Record<string, any> = { isDeleted: null };
  if (f.outlet) w.outlet = f.outlet;
  if (f.city) w.city = { contains: f.city, mode: "insensitive" };
  if (f.channel) w.channel = f.channel;
  if (f.agentId) w.agentId = f.agentId;
  if (f.from || f.to) { w[dateField] = {}; if (f.from) w[dateField].gte = new Date(f.from); if (f.to) w[dateField].lte = new Date(f.to); }
  return w;
}
const day = 86400000;
const startOfDay = (d = new Date()) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const endOfDay = (d = new Date()) => { const x = new Date(d); x.setHours(23, 59, 59, 999); return x; };
const AGENT_REPORT_STAGES = ["NEW", "CONTACTED", "QUALIFIED", "QUOTATION", "NEGOTIATION", "WON", "LOST", "ON_HOLD"];
const daysBetween = (a: Date, b: Date) => Math.floor((startOfDay(b).getTime() - startOfDay(a).getTime()) / day);
const FUNNEL_ORDER = ["NEW", "CONTACTED", "QUALIFIED", "QUOTATION", "NEGOTIATION", "WON"];

async function agentNames(): Promise<Record<string, { code: string; name: string; target: number | null }>> {
  const agents = await prisma.salesAgent.findMany({ where: { isDeleted: null, company: requireCompany() as any }, include: { employee: { select: { name: true, surname: true } } } });
  const map: Record<string, any> = {};
  for (const a of agents) map[a.id] = { code: a.agentCode, name: a.employee ? `${a.employee.name} ${a.employee.surname}` : a.agentCode, target: a.monthlyTarget };
  return map;
}

class ReportService {
  // ---- helpers to load scoped rows once ----
  private async leads(userId: string, f: any, where: any = {}) {
    const scope = await resolveScope(userId, "lead");
    return { scope: scope.mode, rows: await prisma.lead.findMany({ where: { AND: [baseWhere(f, "dateReceived"), where, scope.where] } }) };
  }
  private async orders(userId: string, f: any, where: any = {}, withItems = false) {
    const scope = await resolveScope(userId, "order");
    return { scope: scope.mode, rows: await prisma.salesOrder.findMany({ where: { AND: [baseWhere(f, "createdAt"), where, scope.where] }, include: withItems ? { items: { where: { isDeleted: null } } } : undefined }) };
  }
  private async returns(userId: string, f: any) {
    const scope = await resolveScope(userId, "return");
    const w: any = { isDeleted: null };
    if (f.city) w.city = { contains: f.city, mode: "insensitive" };
    if (f.agentId) w.agentId = f.agentId;
    if (f.from || f.to) { w.reportedAt = {}; if (f.from) w.reportedAt.gte = new Date(f.from); if (f.to) w.reportedAt.lte = new Date(f.to); }
    return { scope: scope.mode, rows: await prisma.salesReturn.findMany({ where: { AND: [w, scope.where] }, include: { items: { where: { isDeleted: null } } } }) };
  }

  /** Scoped lead reviews: every review on a lead the caller may see (optional review-date range).
   *  Each review is attributed to the lead's current agent for per-agent rollups. */
  private async reviews(userId: string, f: any = {}) {
    const scope = await resolveScope(userId, "lead");
    const leads = await prisma.lead.findMany({ where: { AND: [{ isDeleted: null }, scope.where] }, select: { id: true, agentId: true } });
    const agentByLead: Record<string, string | null> = {};
    for (const l of leads) agentByLead[l.id] = l.agentId;
    const where: any = { isDeleted: null, leadId: { in: leads.map((l) => l.id) } };
    if (f.from || f.to) { where.createdAt = {}; if (f.from) where.createdAt.gte = new Date(f.from); if (f.to) where.createdAt.lte = new Date(f.to); }
    const rows = await prisma.leadReview.findMany({ where });
    return { scope: scope.mode, rows, agentByLead };
  }

  /** R1. Open reviews per agent (the lead's owner agent). */
  async reviewByAgent(userId: string, f: any = {}) {
    const { scope, rows, agentByLead } = await this.reviews(userId, f);
    const names = await agentNames();
    const by: Record<string, any> = {};
    for (const r of rows) {
      const k = agentByLead[r.leadId] || "(unassigned)";
      const a = (by[k] ||= { agent: names[k]?.code || k, name: names[k]?.name || k, open: 0, done: 0, red: 0, amber: 0, green: 0 });
      if (r.status === "OPEN") a.open++; else a.done++;
      if (r.colour === "RED") a.red++; else if (r.colour === "AMBER") a.amber++; else a.green++;
    }
    const agents = Object.values(by).sort((x: any, y: any) => y.open - x.open);
    return { scope, totalOpen: rows.filter((r) => r.status === "OPEN").length, agents };
  }

  /** R2. Average time to resolve (DONE reviews), overall + per agent. */
  async reviewResolution(userId: string, f: any = {}) {
    const { scope, rows, agentByLead } = await this.reviews(userId, f);
    const done = rows.filter((r) => r.status === "DONE" && r.resolvedAt && r.createdAt);
    const hours = (r: any) => (new Date(r.resolvedAt).getTime() - new Date(r.createdAt).getTime()) / 3600000;
    const avg = (arr: any[]) => (arr.length ? Math.round((arr.reduce((s, r) => s + hours(r), 0) / arr.length) * 10) / 10 : null);
    const names = await agentNames();
    const by: Record<string, any[]> = {};
    for (const r of done) { const k = agentByLead[r.leadId] || "(unassigned)"; (by[k] ||= []).push(r); }
    const byAgent = Object.entries(by).map(([k, arr]) => ({ agent: names[k]?.code || k, name: names[k]?.name || k, resolved: arr.length, avgHours: avg(arr), avgDays: avg(arr) != null ? Math.round((avg(arr)! / 24) * 10) / 10 : null }))
      .sort((a, b) => (b.resolved - a.resolved));
    return { scope, resolved: done.length, open: rows.filter((r) => r.status === "OPEN").length, avgHours: avg(done), avgDays: avg(done) != null ? Math.round((avg(done)! / 24) * 10) / 10 : null, byAgent };
  }

  /** R3. Red / amber / green flag counts (all + open). */
  async reviewColours(userId: string, f: any = {}) {
    const { scope, rows } = await this.reviews(userId, f);
    const count = (set: any[]) => ({ RED: set.filter((r) => r.colour === "RED").length, AMBER: set.filter((r) => r.colour === "AMBER").length, GREEN: set.filter((r) => r.colour === "GREEN").length });
    const open = rows.filter((r) => r.status === "OPEN");
    return { scope, total: rows.length, open: open.length, all: count(rows), openByColour: count(open) };
  }

  /** 1. Dashboard KPIs. */
  async dashboard(userId: string, f: any = {}) {
    const { scope, rows: allLeads } = await this.leads(userId, {}); // period counts ignore the date filter
    const now = new Date(), t0 = startOfDay(now).getTime();
    const weekAgo = t0 - 6 * day, monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    const created = (since: number) => allLeads.filter((l) => l.dateReceived && new Date(l.dateReceived).getTime() >= since).length;
    const won = allLeads.filter((l) => l.stage === "WON");
    const open = allLeads.filter((l) => OPEN_STAGES.includes(l.stage));
    const overdue = open.filter((l) => l.nextFollowUpAt && new Date(l.nextFollowUpAt).getTime() < t0).length;
    const wonValue = won.reduce((s, l) => s + (l.estimatedValue || 0), 0);
    const pipelineValue = open.reduce((s, l) => s + (l.estimatedValue || 0), 0);
    const { rows: deliveredAll } = await this.orders(userId, f, { status: "DELIVERED" });
    const delivered = deliveredAll.filter((o: any) => o.sourceFile !== "RETURNS_IMPORT"); // exclude imported RTOs
    const { rows: returnRows } = await this.returns(userId, f);
    const returnsRate = delivered.length ? Math.round((returnRows.length / delivered.length) * 100) : 0;
    return {
      scope,
      leads: { today: created(t0), thisWeek: created(weekAgo), thisMonth: created(monthStart), total: allLeads.length },
      won: won.length, wonValue, conversionPct: allLeads.length ? Math.round((won.length / allLeads.length) * 100) : 0,
      pipelineValue, overdueFollowUps: overdue, deliveredOrders: delivered.length, returns: returnRows.length, returnsRatePct: returnsRate,
    };
  }

  /** 2. Agent performance. */
  async agentPerformance(userId: string, f: any = {}) {
    const { scope, rows } = await this.leads(userId, f);
    const names = await agentNames();
    const now = new Date();
    const by: Record<string, any> = {};
    for (const l of rows) {
      const k = l.agentId || "(unassigned)";
      const a = (by[k] ||= { agent: names[k]?.code || k, name: names[k]?.name || k, target: names[k]?.target ?? null, leads: 0, won: 0, wonValue: 0, closeDaysSum: 0, closeN: 0, overdue: 0 });
      a.leads++;
      if (l.stage === "WON") { a.won++; a.wonValue += l.estimatedValue || 0; if (l.dateReceived) { a.closeDaysSum += daysBetween(new Date(l.dateReceived), l.lastContactAt ? new Date(l.lastContactAt) : now); a.closeN++; } }
      if (OPEN_STAGES.includes(l.stage) && l.nextFollowUpAt && new Date(l.nextFollowUpAt) < startOfDay(now)) a.overdue++;
    }
    const agents = Object.values(by).map((a: any) => ({
      agent: a.agent, name: a.name, leads: a.leads, won: a.won, wonValue: a.wonValue,
      conversionPct: a.leads ? Math.round((a.won / a.leads) * 100) : 0, avgDaysToClose: a.closeN ? Math.round(a.closeDaysSum / a.closeN) : null,
      overdueFollowUps: a.overdue, target: a.target, achievedPct: a.target ? Math.round((a.wonValue / a.target) * 100) : null,
    })).sort((x, y) => y.wonValue - x.wonValue);
    return { scope, agents };
  }

  /** 3. Funnel + drop-off per stage. */
  async funnel(userId: string, f: any = {}) {
    const { scope, rows } = await this.leads(userId, f);
    const counts: Record<string, number> = {};
    for (const l of rows) counts[l.stage] = (counts[l.stage] || 0) + 1;
    let prev = 0;
    const stages = FUNNEL_ORDER.map((stage, i) => {
      const count = counts[stage] || 0;
      const dropFromPrev = i === 0 ? 0 : (prev ? Math.round(((prev - count) / prev) * 100) : 0);
      prev = count;
      return { stage, count, dropFromPrevPct: dropFromPrev };
    });
    return { scope, total: rows.length, lost: counts["LOST"] || 0, onHold: counts["ON_HOLD"] || 0, stages };
  }

  /** 4. Pipeline: open value + weighted, by stage and by agent. */
  async pipeline(userId: string, f: any = {}) {
    const { scope, rows } = await this.leads(userId, f, { stage: { in: OPEN_STAGES } });
    const names = await agentNames();
    const byStage: Record<string, any> = {}, byAgent: Record<string, any> = {};
    let totalValue = 0, weighted = 0;
    for (const l of rows) {
      const v = l.estimatedValue || 0, w = weightedValue(l.stage, v);
      totalValue += v; weighted += w;
      const s = (byStage[l.stage] ||= { stage: l.stage, probability: probabilityFor(l.stage), count: 0, value: 0, weighted: 0 }); s.count++; s.value += v; s.weighted += w;
      const ak = l.agentId || "(unassigned)";
      const a = (byAgent[ak] ||= { agent: names[ak]?.code || ak, name: names[ak]?.name || ak, count: 0, value: 0, weighted: 0 }); a.count++; a.value += v; a.weighted += w;
    }
    return { scope, count: rows.length, totalValue, weightedValue: weighted, byStage: Object.values(byStage), byAgent: Object.values(byAgent).sort((x: any, y: any) => y.value - x.value) };
  }

  /** 5. Sales by a dimension (product/category/channel/city/outlet).
   * basis "orders" (default) = delivered orders; "wonLeads" = won leads by estimated value
   * (product/category not available on the won-leads basis — leads have no line items). */
  async salesBy(userId: string, dimension: string, f: any = {}) {
    const basis = f.basis === "wonLeads" ? "wonLeads" : "orders";
    if (basis === "wonLeads") {
      if (dimension === "product" || dimension === "category") {
        return { scope: (await resolveScope(userId, "lead")).mode, dimension, basis, rows: [], note: "Product/category breakdown is only available on the delivered-orders basis." };
      }
      const { scope, rows } = await this.leads(userId, f, { stage: "WON" });
      const agg: Record<string, { key: string; orders: number; revenue: number }> = {};
      for (const l of rows as any[]) {
        const key = String(l[dimension] ?? "(none)");
        const a = (agg[key] ||= { key, orders: 0, revenue: 0 }); a.revenue += l.estimatedValue || 0; a.orders++;
      }
      return { scope, dimension, basis, rows: Object.values(agg).sort((x, y) => y.revenue - x.revenue) };
    }
    const { scope, rows } = await this.orders(userId, f, { status: "DELIVERED" }, dimension === "product" || dimension === "category");
    const agg: Record<string, { key: string; orders: number; revenue: number }> = {};
    if (dimension === "product" || dimension === "category") {
      const pids = new Set<string>();
      rows.forEach((o: any) => o.items.forEach((it: any) => it.productId && pids.add(it.productId)));
      const prods = await prisma.product.findMany({ where: { id: { in: Array.from(pids) } }, include: { category: { select: { name: true } } } });
      const pmap: Record<string, any> = {}; prods.forEach((p) => (pmap[p.id] = p));
      for (const o of rows as any[]) for (const it of o.items) {
        const p = it.productId ? pmap[it.productId] : null;
        const key = dimension === "product" ? (p?.name || it.description || "(unknown)") : (p?.category?.name || "(uncategorized)");
        const a = (agg[key] ||= { key, orders: 0, revenue: 0 }); a.revenue += it.lineTotal || 0; a.orders++;
      }
    } else {
      for (const o of rows as any[]) {
        const key = String((o as any)[dimension] ?? "(none)");
        const a = (agg[key] ||= { key, orders: 0, revenue: 0 }); a.revenue += o.total || 0; a.orders++;
      }
    }
    return { scope, dimension, basis, rows: Object.values(agg).sort((x, y) => y.revenue - x.revenue) };
  }

  /** 6. Lost reasons. */
  async lostReasons(userId: string, f: any = {}) {
    const { scope, rows } = await this.leads(userId, f, { stage: "LOST" });
    const agg: Record<string, { reason: string; count: number; value: number }> = {};
    for (const l of rows) { const r = (l.lostReason || l.stageReason || "Unspecified").trim() || "Unspecified"; const a = (agg[r] ||= { reason: r, count: 0, value: 0 }); a.count++; a.value += l.estimatedValue || 0; }
    return { scope, total: rows.length, reasons: Object.values(agg).sort((x, y) => y.count - x.count) };
  }

  /** 7. Returns: rate + breakdowns by city/reason/courier/month, RTO value.
   * Orders created by the returns import (sourceFile "RETURNS_IMPORT") are excluded from the
   * returns-rate denominator, and their RTO value is reported as "pending price" (unit prices are 0
   * until catalogue prices exist and are backfilled). */
  async returnsReport(userId: string, f: any = {}) {
    const { scope, rows } = await this.returns(userId, f);
    const { rows: deliveredAll } = await this.orders(userId, f, { status: "DELIVERED" });
    const { rows: returnedOrders } = await this.orders(userId, f, { status: "RETURNED" }, true);
    const delivered = deliveredAll.filter((o: any) => o.sourceFile !== "RETURNS_IMPORT"); // exclude imported RTOs
    const byCity: Record<string, number> = {}, byReason: Record<string, number> = {}, byCourier: Record<string, number> = {}, byMonth: Record<string, number> = {}, courierFault: Record<string, number> = {};
    for (const r of rows) {
      byCity[r.city || "(none)"] = (byCity[r.city || "(none)"] || 0) + 1;
      const reason = (r.reason || "Unspecified").split("|")[0].trim();
      byReason[reason] = (byReason[reason] || 0) + 1;
      byCourier[r.courier || "(none)"] = (byCourier[r.courier || "(none)"] || 0) + 1;
      if (/^Courier fault/i.test(reason)) courierFault[r.courier || "(none)"] = (courierFault[r.courier || "(none)"] || 0) + 1;
      const m = r.reportedAt ? new Date(r.reportedAt).toISOString().slice(0, 7) : "(none)"; byMonth[m] = (byMonth[m] || 0) + 1;
    }
    // RTO value: only orders with a real price; imported (pending-price) ones are counted separately.
    let rtoValue = 0, rtoPendingOrders = 0;
    for (const o of returnedOrders as any[]) {
      if (o.sourceFile === "RETURNS_IMPORT" || !(o.total > 0)) rtoPendingOrders++;
      else rtoValue += o.total || 0;
    }
    const ratePct = delivered.length ? Math.round((rows.length / delivered.length) * 100) : 0;
    const srt = (o: Record<string, number>) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ key: k, count: v }));
    return { scope, totalReturns: rows.length, deliveredOrders: delivered.length, ratePct, rtoValue, rtoPendingOrders, rtoPending: rtoPendingOrders > 0,
      byCity: srt(byCity), byReason: srt(byReason), byCourier: srt(byCourier), byMonth: srt(byMonth), courierFaultByCourier: srt(courierFault) };
  }

  /** 8. Lead aging + overdue follow-up list per agent. */
  async leadAging(userId: string, f: any = {}) {
    const { scope, rows } = await this.leads(userId, f, { stage: { in: OPEN_STAGES } });
    const names = await agentNames();
    const now = new Date();
    const buckets = { "0-7": 0, "8-30": 0, "31-60": 0, "60+": 0 } as Record<string, number>;
    const overdueByAgent: Record<string, { agent: string; name: string; overdue: number; leads: string[] }> = {};
    for (const l of rows) {
      const age = l.dateReceived ? daysBetween(new Date(l.dateReceived), now) : 0;
      buckets[age <= 7 ? "0-7" : age <= 30 ? "8-30" : age <= 60 ? "31-60" : "60+"]++;
      if (l.nextFollowUpAt && new Date(l.nextFollowUpAt) < startOfDay(now)) {
        const k = l.agentId || "(unassigned)";
        const a = (overdueByAgent[k] ||= { agent: names[k]?.code || k, name: names[k]?.name || k, overdue: 0, leads: [] });
        a.overdue++; if (a.leads.length < 25) a.leads.push(`${l.customerName}${l.leadNo ? ` (${l.leadNo})` : ""}`);
      }
    }
    return { scope, open: rows.length, ageBuckets: Object.entries(buckets).map(([k, v]) => ({ bucket: k, count: v })), overdueByAgent: Object.values(overdueByAgent).sort((x, y) => y.overdue - x.overdue) };
  }

  /** 9. Repeat customers (by phone): >1 won lead or >1 delivered order. */
  async repeatCustomers(userId: string, f: any = {}) {
    const { scope, rows: leads } = await this.leads(userId, f, { stage: "WON" });
    const { rows: orders } = await this.orders(userId, f, { status: "DELIVERED" });
    const by: Record<string, { phone: string; name: string; won: number; orders: number; value: number }> = {};
    const key = (p: string | null) => (p ? p.replace(/\D/g, "") : "");
    for (const l of leads) { const k = key(l.phone); if (!k) continue; const a = (by[k] ||= { phone: l.phone!, name: l.customerName, won: 0, orders: 0, value: 0 }); a.won++; a.value += l.estimatedValue || 0; }
    for (const o of orders) { const k = key(o.phone); if (!k) continue; const a = (by[k] ||= { phone: o.phone!, name: o.customerName, won: 0, orders: 0, value: 0 }); a.orders++; a.value += o.total || 0; }
    const repeat = Object.values(by).filter((c) => c.won + c.orders > 1).sort((a, b) => (b.won + b.orders) - (a.won + a.orders));
    return { scope, repeatCount: repeat.length, customers: repeat };
  }

  /** 10. Daily sales summary over the date range. */
  async dailySummary(userId: string, f: any = {}) {
    const { scope, rows: leads } = await this.leads(userId, f);
    const { rows: delivered } = await this.orders(userId, f, { status: "DELIVERED" });
    const { rows: returnRows } = await this.returns(userId, f);
    const days: Record<string, any> = {};
    const d = (x: any) => (x ? new Date(x).toISOString().slice(0, 10) : null);
    const bump = (key: string | null, field: string, amt = 1) => { if (!key) return; const r = (days[key] ||= { date: key, leads: 0, won: 0, delivered: 0, revenue: 0, returns: 0 }); r[field] += amt; };
    for (const l of leads) { bump(d(l.dateReceived), "leads"); if (l.stage === "WON") bump(d(l.dateReceived), "won"); }
    for (const o of delivered) { bump(d(o.deliveredAt || o.createdAt), "delivered"); bump(d(o.deliveredAt || o.createdAt), "revenue", o.total || 0); }
    for (const r of returnRows) bump(d(r.reportedAt), "returns");
    return { scope, days: Object.values(days).sort((a: any, b: any) => a.date.localeCompare(b.date)) };
  }

  /** Customer 360: one customer's leads/quotations/orders/returns by phone (last-10-digit match),
   * each respecting the caller's scope, plus total spent and a merged timeline. */
  async customer360(userId: string, phone: string) {
    // exact match on the full national number (phoneNormalized), so two different numbers never collide
    const national = normalizePhone(phone);
    if (!national) return { phone, name: "(unknown)", counts: { leads: 0, quotations: 0, orders: 0, returns: 0 }, totalSpent: 0, leads: [], quotations: [], orders: [], returns: [], timeline: [] };
    const match = { phoneNormalized: national };
    const [ls, qs, os, rs] = await Promise.all([resolveScope(userId, "lead"), resolveScope(userId, "quotation"), resolveScope(userId, "order"), resolveScope(userId, "return")]);
    const [leads, quotations, orders, returns] = await Promise.all([
      prisma.lead.findMany({ where: { AND: [{ isDeleted: null }, match, ls.where] }, orderBy: { dateReceived: "desc" } }),
      prisma.quotation.findMany({ where: { AND: [{ isDeleted: null }, match, qs.where] }, orderBy: { createdAt: "desc" } }),
      prisma.salesOrder.findMany({ where: { AND: [{ isDeleted: null }, match, os.where] }, orderBy: { createdAt: "desc" } }),
      prisma.salesReturn.findMany({ where: { AND: [{ isDeleted: null }, match, rs.where] }, orderBy: { reportedAt: "desc" } }),
    ]);
    const totalSpent = orders.filter((o: any) => o.status === "DELIVERED").reduce((s: number, o: any) => s + (o.total || 0), 0);
    const name = (leads[0] as any)?.customerName || (orders[0] as any)?.customerName || (returns[0] as any)?.customerName || (quotations[0] as any)?.customerName || "(unknown)";
    const city = (leads[0] as any)?.city || (orders[0] as any)?.city || null;
    const timeline = [
      ...leads.map((l: any) => ({ type: "lead", at: l.dateReceived, label: `Lead ${l.stage}${l.leadNo ? ` (${l.leadNo})` : ""}`, id: l.id })),
      ...quotations.map((q: any) => ({ type: "quotation", at: q.createdAt, label: `Quotation ${q.quotationNo} v${q.version} ${q.status}`, id: q.id })),
      ...orders.map((o: any) => ({ type: "order", at: o.createdAt, label: `Order ${o.orderNo} ${o.status}`, id: o.id })),
      ...returns.map((r: any) => ({ type: "return", at: r.reportedAt, label: `Return ${r.returnNo} ${r.status}`, id: r.id })),
    ].filter((e) => e.at).sort((a, b) => new Date(b.at as any).getTime() - new Date(a.at as any).getTime());
    const status = computeCustomerStatus(leads.map((l: any) => l.stage), orders.map((o: any) => o.status));
    return { phone, name, city, status, counts: { leads: leads.length, quotations: quotations.length, orders: orders.length, returns: returns.length }, totalSpent, leads, quotations, orders, returns, timeline };
  }

  /** Customers list: distinct customers (by phoneNormalized) across leads/orders/returns in scope,
   * with lead + order counts, total spent (delivered orders) and last activity. Optional `search`
   * matches the name or the phone digits. Row key is the normalized phone, used to open Customer 360. */
  async customers(userId: string, f: any = {}) {
    const [{ scope, rows: leads }, { rows: orders }, { rows: returns }] = await Promise.all([
      this.leads(userId, f), this.orders(userId, f), this.returns(userId, f),
    ]);
    type Row = { key: string; name: string; phone: string; city: string | null; leads: number; orders: number; totalSpent: number; lastActivity: string | null; leadStages: string[]; orderStatuses: string[]; status?: CustomerStatus };
    const by: Record<string, Row> = {};
    const keyOf = (p: string | null, pn: string | null) => (pn || (p ? p.replace(/\D/g, "") : "")) || "";
    const touch = (k: string, name: string | null, phone: string | null, city: string | null, at: any): Row | null => {
      if (!k) return null;
      const c = (by[k] ||= { key: k, name: name || "(unknown)", phone: phone || k, city: city || null, leads: 0, orders: 0, totalSpent: 0, lastActivity: null, leadStages: [], orderStatuses: [] });
      if ((!c.name || c.name === "(unknown)") && name) c.name = name;
      if (!c.city && city) c.city = city;
      if (at) { const t = new Date(at).getTime(); if (!c.lastActivity || t > new Date(c.lastActivity).getTime()) c.lastActivity = new Date(at).toISOString(); }
      return c;
    };
    for (const l of leads as any[]) { const c = touch(keyOf(l.phone, l.phoneNormalized), l.customerName, l.phone, l.city, l.dateReceived || l.createdAt); if (c) { c.leads++; c.leadStages.push(l.stage); } }
    for (const o of orders as any[]) { const c = touch(keyOf(o.phone, o.phoneNormalized), o.customerName, o.phone, o.city, o.createdAt || o.deliveredAt); if (c) { c.orders++; c.orderStatuses.push(o.status); if (o.status === "DELIVERED") c.totalSpent += o.total || 0; } }
    for (const r of returns as any[]) { touch(keyOf(r.phone, r.phoneNormalized), r.customerName, r.phone, null, r.reportedAt); }
    let list = Object.values(by);
    // Lifecycle status per customer (computed from the rows above — see customerStatus.ts).
    for (const c of list) c.status = computeCustomerStatus(c.leadStages, c.orderStatuses);
    // Counts by status BEFORE the status filter (so the chips show the full breakdown).
    const counts = { ALL: list.length, PROSPECT: 0, CUSTOMER: 0, LOST: 0 } as Record<string, number>;
    for (const c of list) counts[c.status as string] = (counts[c.status as string] || 0) + 1;
    if (f.search) {
      const s = String(f.search).trim().toLowerCase();
      const sd = s.replace(/\D/g, "");
      list = list.filter((c) => c.name.toLowerCase().includes(s) || (!!sd && c.key.includes(sd)));
    }
    if (f.status && ["PROSPECT", "CUSTOMER", "LOST"].includes(f.status)) list = list.filter((c) => c.status === f.status);
    list.sort((a, b) => (b.lastActivity ? new Date(b.lastActivity).getTime() : 0) - (a.lastActivity ? new Date(a.lastActivity).getTime() : 0));
    // Drop the internal arrays from the payload.
    const customers = list.map(({ leadStages, orderStatuses, ...c }) => c);
    return { scope, count: customers.length, counts, customers };
  }

  /** Lifecycle status for one phone-customer (for the lead-detail / 360 badge), scope-respecting. */
  async customerStatus(userId: string, phone: string): Promise<{ status: CustomerStatus }> {
    const national = normalizePhone(phone);
    if (!national) return { status: "PROSPECT" };
    const match = { phoneNormalized: national };
    const [ls, os] = await Promise.all([resolveScope(userId, "lead"), resolveScope(userId, "order")]);
    const [leads, orders] = await Promise.all([
      prisma.lead.findMany({ where: { AND: [{ isDeleted: null }, match, ls.where] }, select: { stage: true } }),
      prisma.salesOrder.findMany({ where: { AND: [{ isDeleted: null }, match, os.where] }, select: { status: true } }),
    ]);
    return { status: computeCustomerStatus(leads.map((l: any) => l.stage), orders.map((o: any) => o.status)) };
  }

  /** 11. Margin (cost-gated in the controller). */
  async margin(userId: string, f: any = {}) {
    const { scope, rows: orders } = await this.orders(userId, f, { status: "DELIVERED" }, true);
    let revenue = 0, cost = 0, pendingRevenue = 0, pendingLines = 0, costedLines = 0;
    for (const o of orders as any[]) for (const it of o.items) {
      const lineRev = it.lineTotal ?? (it.unitPrice || 0) * (it.quantity || 0);
      if (it.unitCost == null) { pendingRevenue += lineRev; pendingLines++; continue; }
      revenue += lineRev; cost += it.unitCost * (it.quantity || 0); costedLines++;
    }
    const margin = revenue - cost;
    return { scope, orders: orders.length, revenue, cost, margin, marginPct: revenue ? Math.round((margin / revenue) * 100) : 0, costedLines, pendingLines, pendingRevenue, note: pendingLines ? `${pendingLines} line(s) excluded — cost pending` : undefined };
  }

  /**
   * 12. Per-agent report for the agent detail page. Scope-enforced: the requested agent must be in the
   * caller's scope (own / team / all), else 403 — so an agent sees only their own page, a manager only
   * their team, admin all. Honours the period (from/to on dateReceived), stage and channel filters.
   * Returns the KPI cards + the report section (leads by stage, won, conversion, avg deal size,
   * follow-ups done vs overdue, monthly won trend).
   */
  async agentReport(userId: string, f: any = {}) {
    const agentId = String(f.agentId || "").trim();
    if (!agentId) throw new ValidationError("agentId is required");
    const scope = await resolveScope(userId, "lead");
    if (scope.mode !== "ALL" && !scope.teamAgentIds.includes(agentId)) throw new ForbiddenError("This agent is outside your scope");
    const agent: any = await prisma.salesAgent.findFirst({
      where: { id: agentId, company: scope.company as any, isDeleted: null },
      include: { employee: { select: { name: true, surname: true } } },
    });
    if (!agent) throw new ForbiddenError("Agent is outside the selected company");

    const where: any = { ...baseWhere(f, "dateReceived"), ...scope.where, agentId };
    if (f.stage) where.stage = f.stage;
    const leads = await prisma.lead.findMany({ where });

    const now = new Date(), t0 = startOfDay(now).getTime(), t1 = endOfDay(now).getTime();
    const byStage: Record<string, { stage: string; count: number; value: number }> = {};
    for (const s of AGENT_REPORT_STAGES) byStage[s] = { stage: s, count: 0, value: 0 };
    const monthly: Record<string, { month: string; count: number; value: number }> = {};
    let won = 0, wonValue = 0, openLeads = 0, pipelineValue = 0, dueToday = 0, overdue = 0;
    for (const l of leads) {
      const b = (byStage[l.stage] ||= { stage: l.stage, count: 0, value: 0 });
      b.count++; b.value += l.estimatedValue || 0;
      if (l.stage === "WON") {
        won++; wonValue += l.estimatedValue || 0;
        const m = l.dateReceived ? new Date(l.dateReceived).toISOString().slice(0, 7) : "(none)";
        const mm = (monthly[m] ||= { month: m, count: 0, value: 0 }); mm.count++; mm.value += l.estimatedValue || 0;
      }
      if (OPEN_STAGES.includes(l.stage)) {
        openLeads++; pipelineValue += l.estimatedValue || 0;
        if (l.nextFollowUpAt) { const t = new Date(l.nextFollowUpAt).getTime(); if (t < t0) overdue++; else if (t <= t1) dueToday++; }
      }
    }
    const leadsTotal = leads.length;
    const target = agent.monthlyTarget ?? null;

    // Follow-ups done = contact activities logged by this agent in the period.
    const actWhere: any = { agentId, isDeleted: null, type: { in: ["CALL", "WHATSAPP", "VISIT", "EMAIL"] } };
    if (f.from || f.to) { actWhere.occurredAt = {}; if (f.from) actWhere.occurredAt.gte = new Date(f.from); if (f.to) actWhere.occurredAt.lte = new Date(f.to); }
    const followUpsDone = await prisma.leadActivity.count({ where: actWhere });

    return {
      scope: scope.mode,
      agent: { agentCode: agent.agentCode, name: agent.employee ? `${agent.employee.name} ${agent.employee.surname || ""}`.trim() : agent.agentCode, target },
      period: { from: f.from || null, to: f.to || null },
      filters: { stage: f.stage || null, channel: f.channel || null },
      cards: {
        leads: leadsTotal, won, wonValue, openLeads, pipelineValue,
        conversionPct: leadsTotal ? Math.round((won / leadsTotal) * 100) : 0,
        avgDealSize: won ? Math.round(wonValue / won) : 0,
        dueToday, overdue, followUpsDone,
        achievedPct: target && target > 0 ? Math.round((wonValue / target) * 100) : null,
      },
      leadsByStage: AGENT_REPORT_STAGES.map((s) => byStage[s]),
      monthlyWon: Object.values(monthly).sort((a, b) => a.month.localeCompare(b.month)),
    };
  }
}

export default ReportService;
