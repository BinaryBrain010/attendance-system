import { Request, Response } from "express";
import ExcelJS from "exceljs";
import BaseController from "../../../../core/controllers/base.controller";
import ReportService from "../services/report.service";
import { ReportPDF } from "../../../../pdf/report";
import { canSeeCost, stripCost } from "../../shared/cost";
import { pdfContentDisposition } from "../../../../core/http/pdfHeaders";
import { ForbiddenError } from "../../../../core/errors/app.error";
import { logEvent } from "../../../../core/audit/event";
import { sendTableExport, EXPORT_CAP, type ExportCol } from "../../../../core/export/tableExport";
import { requireCompany } from "../../shared/company";

const pdf = new ReportPDF();
const CUSTOMER_EXPORT_COLS: ExportCol[] = [
  { key: "name", header: "Customer" }, { key: "phone", header: "Phone" }, { key: "city", header: "City" },
  { key: "status", header: "Status" }, { key: "leads", header: "Leads" }, { key: "orders", header: "Orders" },
  { key: "totalSpent", header: "Total Spent" }, { key: "lastActivity", header: "Last Activity" },
];

class ReportController extends BaseController<ReportService> {
  protected service = new ReportService();

  private run(req: Request, res: Response, op: () => Promise<any>, msg: string) {
    return this.handleRequest(op, res, { successMessage: msg });
  }

  async dashboard(req: Request, res: Response) { await this.run(req, res, () => this.service.dashboard((req as any).userId, req.body || {}), "Dashboard ready"); }
  async agentPerformance(req: Request, res: Response) { await this.run(req, res, () => this.service.agentPerformance((req as any).userId, req.body || {}), "Agent performance ready"); }
  async funnel(req: Request, res: Response) { await this.run(req, res, () => this.service.funnel((req as any).userId, req.body || {}), "Funnel ready"); }
  async pipeline(req: Request, res: Response) { await this.run(req, res, () => this.service.pipeline((req as any).userId, req.body || {}), "Pipeline ready"); }
  async sales(req: Request, res: Response) { const { dimension = "product", ...f } = req.body || {}; await this.run(req, res, () => this.service.salesBy((req as any).userId, dimension, f), "Sales report ready"); }
  async lostReasons(req: Request, res: Response) { await this.run(req, res, () => this.service.lostReasons((req as any).userId, req.body || {}), "Lost reasons ready"); }
  async returns(req: Request, res: Response) { await this.run(req, res, () => this.service.returnsReport((req as any).userId, req.body || {}), "Returns report ready"); }
  async leadAging(req: Request, res: Response) { await this.run(req, res, () => this.service.leadAging((req as any).userId, req.body || {}), "Lead aging ready"); }
  async repeatCustomers(req: Request, res: Response) { await this.run(req, res, () => this.service.repeatCustomers((req as any).userId, req.body || {}), "Repeat customers ready"); }
  async dailySummary(req: Request, res: Response) { await this.run(req, res, () => this.service.dailySummary((req as any).userId, req.body || {}), "Daily summary ready"); }
  async customers(req: Request, res: Response) { await this.run(req, res, () => this.service.customers((req as any).userId, req.body || {}), "Customers ready"); }
  async reviewByAgent(req: Request, res: Response) { await this.run(req, res, () => this.service.reviewByAgent((req as any).userId, req.body || {}), "Review counts ready"); }
  async reviewResolution(req: Request, res: Response) { await this.run(req, res, () => this.service.reviewResolution((req as any).userId, req.body || {}), "Review resolution ready"); }
  async reviewColours(req: Request, res: Response) { await this.run(req, res, () => this.service.reviewColours((req as any).userId, req.body || {}), "Review colours ready"); }
  async customerStatus(req: Request, res: Response) { await this.run(req, res, () => this.service.customerStatus((req as any).userId, String(req.body?.phone || "")), "Customer status ready"); }
  async customersExport(req: Request, res: Response) {
    const { format, ...filters } = req.body || {};
    const r: any = await this.service.customers((req as any).userId, filters);
    const all: any[] = r?.customers || [];
    const capped = all.length > EXPORT_CAP;
    await sendTableExport(res, { rows: capped ? all.slice(0, EXPORT_CAP) : all, columns: CUSTOMER_EXPORT_COLS, format: format === "csv" ? "csv" : "excel", filename: "customers", capped });
  }
  async customer360(req: Request, res: Response) {
    await this.handleRequest(async () => {
      const uid = (req as any).userId;
      const canSee = await canSeeCost(uid);
      const data = await this.service.customer360(uid, String(req.body?.phone || ""));
      return stripCost(data, canSee);
    }, res, { successMessage: "Customer profile ready" });
  }
  async margin(req: Request, res: Response) {
    await this.handleRequest(async () => {
      if (!(await canSeeCost((req as any).userId))) throw new ForbiddenError("crm.catalogue.cost.* required for margin");
      return this.service.margin((req as any).userId, req.body || {});
    }, res, { successMessage: "Margin ready" });
  }

  async agentReport(req: Request, res: Response) { await this.run(req, res, () => this.service.agentReport((req as any).userId, req.body || {}), "Agent report ready"); }

  /** Excel/PDF export of the per-agent report (company + period in the file name). */
  async agentReportExport(req: Request, res: Response) {
    try {
      const uid = (req as any).userId;
      const { format = "excel", ...f } = req.body || {};
      const data: any = await this.service.agentReport(uid, f);
      const company = requireCompany();
      const kpis = agentReportKpis(data);
      const period = (data.period?.from || data.period?.to) ? `${data.period.from || "…"}_to_${data.period.to || "…"}` : "all-time";
      const base = `crm_${company.toLowerCase()}_agent_${data.agent.agentCode}_${period}`.replace(/[^a-z0-9_\-]+/gi, "");
      const title = `Agent Report — ${data.agent.agentCode} ${data.agent.name}`;
      const subtitle = `${company} · ${data.period?.from || "beginning"} → ${data.period?.to || "today"}${data.filters?.stage ? ` · stage ${data.filters.stage}` : ""}${data.filters?.channel ? ` · channel ${data.filters.channel}` : ""}`;
      logEvent({ module: "CRM", entity: "Report", entityId: "agentReport", action: "EXPORT", changes: { agentId: f.agentId, format, filters: f } });
      if (format === "pdf") {
        const doc = pdf.generateAgentReport(title, subtitle, kpis, data.leadsByStage || [], data.monthlyWon || []);
        return doc.getBuffer((buf: Buffer) => {
          res.writeHead(200, { "Content-Type": "application/pdf", "Content-Disposition": pdfContentDisposition(req, `${base}.pdf`) });
          res.end(buf);
        });
      }
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet("Agent Report");
      ws.addRow([title]); ws.addRow([subtitle]); ws.addRow([]);
      ws.addRow(["Summary"]); ws.addRow(["Metric", "Value"]);
      kpis.forEach((k) => ws.addRow([k.label, k.value]));
      ws.addRow([]); ws.addRow(["Leads by stage"]); ws.addRow(["Stage", "Count", "Value"]);
      (data.leadsByStage || []).forEach((s: any) => ws.addRow([s.stage, s.count, s.value]));
      ws.addRow([]); ws.addRow(["Monthly won"]); ws.addRow(["Month", "Won", "Value"]);
      (data.monthlyWon || []).forEach((m: any) => ws.addRow([m.month, m.count, m.value]));
      ws.columns.forEach((c) => (c.width = 24));
      const buffer = await wb.xlsx.writeBuffer();
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", `attachment; filename="${base}.xlsx"`);
      return res.send(Buffer.from(buffer));
    } catch (err: any) {
      return res.status(err?.statusCode || 500).json({ success: false, message: err?.message || "Export failed" });
    }
  }

  /** Excel/PDF export of any report. */
  async export(req: Request, res: Response) {
    try {
      const uid = (req as any).userId;
      const { report = "dashboard", format = "excel", ...f } = req.body || {};
      if (report === "margin" && !(await canSeeCost(uid))) return res.status(403).json({ success: false, message: "Forbidden: crm.catalogue.cost.* required for margin" });
      const data = await this.runReport(uid, report, f);
      const { title, columns, rows, subtitle } = tabulate(report, data, f);
      // Audit the export (report + format + row count + filters). Fire-and-forget, never blocks the file.
      logEvent({ module: "CRM", entity: "Report", entityId: report, action: "EXPORT", changes: { report, format, rows: Array.isArray(rows) ? rows.length : undefined, filters: f } });
      if (format === "pdf") {
        const doc = pdf.generate(title, columns, rows, subtitle);
        return doc.getBuffer((buf: Buffer) => {
          res.writeHead(200, { "Content-Type": "application/pdf", "Content-Disposition": pdfContentDisposition(req, `crm_${report}_${new Date().toISOString().slice(0, 10)}.pdf`) });
          res.end(buf);
        });
      }
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet(report.slice(0, 28));
      if (subtitle) { ws.addRow([title]); ws.addRow([subtitle]); ws.addRow([]); }
      ws.addRow(columns.map((c) => c.header));
      rows.forEach((r) => ws.addRow(columns.map((c) => r[c.key])));
      ws.columns.forEach((c) => (c.width = 20));
      const buffer = await wb.xlsx.writeBuffer();
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", `attachment; filename="crm_${report}.xlsx"`);
      return res.send(Buffer.from(buffer));
    } catch (err: any) {
      return res.status(err?.statusCode || 500).json({ success: false, message: err?.message || "Export failed" });
    }
  }

  private runReport(uid: string, report: string, f: any): Promise<any> {
    switch (report) {
      case "dashboard": return this.service.dashboard(uid, f);
      case "agentPerformance": return this.service.agentPerformance(uid, f);
      case "funnel": return this.service.funnel(uid, f);
      case "pipeline": return this.service.pipeline(uid, f);
      case "sales": return this.service.salesBy(uid, f.dimension || "product", f);
      case "lostReasons": return this.service.lostReasons(uid, f);
      case "returns": return this.service.returnsReport(uid, f);
      case "leadAging": return this.service.leadAging(uid, f);
      case "repeatCustomers": return this.service.repeatCustomers(uid, f);
      case "dailySummary": return this.service.dailySummary(uid, f);
      case "margin": return this.service.margin(uid, f);
      default: return this.service.dashboard(uid, f);
    }
  }
}

function agentReportKpis(d: any): { label: string; value: any }[] {
  const c = d.cards || {};
  return [
    { label: "Leads", value: c.leads ?? 0 },
    { label: "Won", value: c.won ?? 0 },
    { label: "Won value", value: c.wonValue ?? 0 },
    { label: "Conversion %", value: `${c.conversionPct ?? 0}%` },
    { label: "Avg deal size", value: c.avgDealSize ?? 0 },
    { label: "Pipeline value", value: c.pipelineValue ?? 0 },
    { label: "Open leads", value: c.openLeads ?? 0 },
    { label: "Follow-ups done", value: c.followUpsDone ?? 0 },
    { label: "Due today", value: c.dueToday ?? 0 },
    { label: "Overdue follow-ups", value: c.overdue ?? 0 },
    { label: "Target", value: d.agent?.target ?? "—" },
    { label: "Target achieved %", value: c.achievedPct != null ? `${c.achievedPct}%` : "—" },
  ];
}

const C = (header: string, key: string, align?: string) => ({ header, key, align });
function kv(obj: Record<string, any>): any[] { return Object.entries(obj).map(([k, v]) => ({ metric: k, value: v })); }

function tabulate(report: string, d: any, f: any): { title: string; columns: any[]; rows: any[]; subtitle?: string } {
  switch (report) {
    case "agentPerformance": return { title: "Agent Performance", columns: [C("Agent", "agent"), C("Name", "name"), C("Leads", "leads", "right"), C("Won", "won", "right"), C("Won Value", "wonValue", "right"), C("Conv %", "conversionPct", "right"), C("Avg days", "avgDaysToClose", "right"), C("Overdue", "overdueFollowUps", "right"), C("Target", "target", "right"), C("Achieved %", "achievedPct", "right")], rows: d.agents };
    case "funnel": return { title: "Lead Funnel", columns: [C("Stage", "stage"), C("Count", "count", "right"), C("Drop from prev %", "dropFromPrevPct", "right")], rows: d.stages, subtitle: `Total ${d.total} · Lost ${d.lost} · On hold ${d.onHold}` };
    case "pipeline": return { title: "Pipeline by Agent", columns: [C("Agent", "agent"), C("Name", "name"), C("Open leads", "count", "right"), C("Value", "value", "right"), C("Weighted", "weighted", "right")], rows: d.byAgent, subtitle: `Open value ${d.totalValue.toLocaleString()} · Weighted ${d.weightedValue.toLocaleString()}` };
    case "sales": return { title: `Sales by ${d.dimension}`, columns: [C(d.dimension, "key"), C("Orders", "orders", "right"), C("Revenue", "revenue", "right")], rows: d.rows };
    case "lostReasons": return { title: "Lost Reasons", columns: [C("Reason", "reason"), C("Count", "count", "right"), C("Value", "value", "right")], rows: d.reasons, subtitle: `Total lost ${d.total}` };
    case "returns": return { title: "Returns by Reason", columns: [C("Reason", "key"), C("Count", "count", "right")], rows: d.byReason, subtitle: `Returns ${d.totalReturns} · Rate ${d.ratePct}% · RTO value ${d.rtoValue.toLocaleString()}${d.rtoPendingOrders ? ` (+${d.rtoPendingOrders} pending price)` : ""}` };
    case "leadAging": return { title: "Overdue Follow-ups by Agent", columns: [C("Agent", "agent"), C("Name", "name"), C("Overdue", "overdue", "right")], rows: d.overdueByAgent, subtitle: `Open ${d.open} · ` + d.ageBuckets.map((b: any) => `${b.bucket}:${b.count}`).join("  ") };
    case "repeatCustomers": return { title: "Repeat Customers", columns: [C("Name", "name"), C("Phone", "phone"), C("Won", "won", "right"), C("Orders", "orders", "right"), C("Value", "value", "right")], rows: d.customers, subtitle: `Repeat customers ${d.repeatCount}` };
    case "dailySummary": return { title: "Daily Sales Summary", columns: [C("Date", "date"), C("Leads", "leads", "right"), C("Won", "won", "right"), C("Delivered", "delivered", "right"), C("Revenue", "revenue", "right"), C("Returns", "returns", "right")], rows: d.days };
    case "margin": return { title: "Margin (delivered orders)", columns: [C("Metric", "metric"), C("Value", "value", "right")], rows: kv({ Orders: d.orders, Revenue: d.revenue, Cost: d.cost, Margin: d.margin, "Margin %": d.marginPct, "Pending lines": d.pendingLines }) };
    default: return { title: "Dashboard", columns: [C("Metric", "metric"), C("Value", "value", "right")], rows: kv({ "Leads today": d.leads?.today, "Leads this week": d.leads?.thisWeek, "Leads this month": d.leads?.thisMonth, "Total leads": d.leads?.total, Won: d.won, "Won value": d.wonValue, "Conversion %": d.conversionPct, "Pipeline value": d.pipelineValue, "Overdue follow-ups": d.overdueFollowUps, "Delivered orders": d.deliveredOrders, Returns: d.returns, "Returns rate %": d.returnsRatePct }) };
  }
}

export default ReportController;
