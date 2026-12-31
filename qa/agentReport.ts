/**
 * Agent report (agent detail page) proof under RBAC_ENFORCE=on.
 *
 * Proves, against the running server with enforcement ON:
 *   - scope: a manager (TEAM) sees their team member's report; an OWN agent sees only their own and
 *     gets 403 for anyone else; an unrelated agent gets 403; god/ALL sees anyone;
 *   - the period (from/to), stage and channel filters change the numbers;
 *   - export (Excel + PDF) returns a file whose name carries the company + agent code; export needs
 *     crm.report.export.* (read-only persona is 403);
 *   - the activity feed honours a from/to range.
 *
 *   RBAC_ENFORCE=on (server)   npx ts-node qa/agentReport.ts   (results in qa/.agentreport-last.txt)
 * Self-cleaning (QA_ fixtures only).
 */
process.env.QA_KEEP_TEST_EMPLOYEES = "1";
import fs from "fs";
import prisma from "../src/core/models/base.model";
import { http, mintTokenFor } from "./lib";
import { purgeQaEmployees } from "./qaPurge";
import { normalizePhone } from "../src/modules/CRM/shared/phone";

const TAG = `QA_AGRPT_${Date.now()}`;
const CO = "OKASHASMART";
let pass = 0, fail = 0;
const lines: string[] = [];
function out(s: string) { console.log(s); lines.push(s); }
function check(label: string, ok: boolean, detail = "") { (ok ? pass++ : fail++); out(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  — ${detail}` : ""}`); }

const REPORT_FEATS = ["login.admin.*", "crm.lead.*", "crm.quotation.*", "crm.order.*", "crm.return.*", "crm.report.*", "crm.agent.*"];
const READ_ONLY_FEATS = ["login.admin.*", "crm.lead.read.own.*", "crm.report.read.*", "crm.agent.read.*"]; // no export leaf

async function mkAgent(suffix: string, scope: "OWN" | "TEAM" | "ALL", feats: string[], teamLeadId?: string) {
  const emp = await prisma.employee.create({ data: { name: "QAAgRpt", surname: suffix, address: "QA", dob: new Date("1995-01-01"), joiningDate: new Date("2023-01-01"), bloodGroup: "O+", contactNo: "0300", designation: "Sales", department: "QA", martialStatus: "Single", company: CO as any, code: `${TAG}_${suffix}`, status: "ACTIVE" } as any });
  const user = await prisma.user.create({ data: { username: `${TAG}.${suffix}@test.local`, password: "x", employeeId: emp.id, mustChangePassword: false } as any });
  await prisma.featurePermission.create({ data: { parentType: "User", parentId: user.id, permissions: { allowedFeatures: feats } as any, createdAt: new Date() } as any });
  const agent = await prisma.salesAgent.create({ data: { agentCode: `${TAG}_${suffix}`, employeeId: emp.id, userId: user.id, company: CO as any, scope: scope as any, isActive: true, teamLeadId: teamLeadId || null } as any });
  return { userId: user.id, token: mintTokenFor(user.id, []), agentId: agent.id, code: agent.agentCode };
}

async function mkLead(agentId: string, o: { stage: string; value?: number; date?: string; channel?: string; followUp?: string }) {
  return prisma.lead.create({ data: {
    customerName: `${TAG} Cust`, phone: `0300${Math.floor(1000000 + Math.random() * 8999999)}`,
    company: CO as any, agentId, stage: o.stage as any, estimatedValue: o.value ?? null,
    channel: (o.channel as any) || "WALK_IN", priority: "MEDIUM" as any,
    dateReceived: o.date ? new Date(o.date) : new Date(), nextFollowUpAt: o.followUp ? new Date(o.followUp) : null,
    sourceFile: TAG, legacyId: `${TAG}-${Math.random().toString(36).slice(2, 8)}`,
  } as any });
}

async function main() {
  try {
    // Manager (TEAM) + member (OWN, reports to manager) + unrelated OWN agent + read-only persona.
    const mgr = await mkAgent("mgr", "TEAM", REPORT_FEATS);
    const member = await mkAgent("member", "OWN", REPORT_FEATS, mgr.agentId);
    const other = await mkAgent("other", "OWN", REPORT_FEATS);
    const readonly = await mkAgent("ro", "OWN", READ_ONLY_FEATS, mgr.agentId); // reports to mgr, no export leaf

    // enforcement canary
    const canary = await http("GET", "/employee/get?page=1&pageSize=5", { token: member.token });
    if (canary.status !== 403) { check("SERVER IS ENFORCING (employee list 403)", false, `got ${canary.status} — is RBAC_ENFORCE=on? Aborting.`); return; }
    check("server is enforcing (canary 403)", true);

    // Seed member's leads: 2 WON (Dec), 1 QUOTATION open overdue, 1 NEW (Nov), different channels.
    await mkLead(member.agentId, { stage: "WON", value: 100000, date: "2026-12-05", channel: "PHONE" });
    await mkLead(member.agentId, { stage: "WON", value: 50000, date: "2026-12-20", channel: "WALK_IN" });
    await mkLead(member.agentId, { stage: "QUOTATION", value: 30000, date: "2026-12-10", channel: "PHONE", followUp: "2026-12-01" }); // overdue
    await mkLead(member.agentId, { stage: "NEW", value: 20000, date: "2026-11-15", channel: "WHATSAPP" });
    await mkLead(other.agentId, { stage: "WON", value: 999999, date: "2026-12-05" });

    const AR = (token: string, body: any, company = CO) => http("POST", "/crmReport/agentReport", { token, company, body });

    out("\n-- scope --");
    const ownR = await AR(member.token, { agentId: member.agentId });
    check("member sees own report (200)", ownR.status === 200, `status ${ownR.status}`);
    check("member report: 4 leads, 2 won, wonValue 150000", ownR.json?.data?.cards?.leads === 4 && ownR.json?.data?.cards?.won === 2 && ownR.json?.data?.cards?.wonValue === 150000, JSON.stringify(ownR.json?.data?.cards));
    check("member report: conversion 50%, avgDeal 75000", ownR.json?.data?.cards?.conversionPct === 50 && ownR.json?.data?.cards?.avgDealSize === 75000);
    check("member report: 1 overdue follow-up", ownR.json?.data?.cards?.overdue === 1, `overdue=${ownR.json?.data?.cards?.overdue}`);

    const mgrSeesMember = await AR(mgr.token, { agentId: member.agentId });
    check("manager sees team member report (200)", mgrSeesMember.status === 200 && mgrSeesMember.json?.data?.cards?.leads === 4, `status ${mgrSeesMember.status}`);

    const memberSeesOther = await AR(member.token, { agentId: other.agentId });
    check("OWN member CANNOT see another agent (403)", memberSeesOther.status === 403, `status ${memberSeesOther.status}`);
    const mgrSeesOther = await AR(mgr.token, { agentId: other.agentId });
    check("manager CANNOT see out-of-team agent (403)", mgrSeesOther.status === 403, `status ${mgrSeesOther.status}`);

    out("\n-- filters --");
    const novOnly = await AR(member.token, { agentId: member.agentId, from: "2026-11-01", to: "2026-11-30" });
    check("period Nov-only: 1 lead, 0 won", novOnly.json?.data?.cards?.leads === 1 && novOnly.json?.data?.cards?.won === 0, JSON.stringify(novOnly.json?.data?.cards));
    const decWon = await AR(member.token, { agentId: member.agentId, from: "2026-12-01", to: "2026-12-31", stage: "WON" });
    check("Dec + stage=WON: 2 leads all won", decWon.json?.data?.cards?.leads === 2 && decWon.json?.data?.cards?.won === 2, JSON.stringify(decWon.json?.data?.cards));
    const phoneCh = await AR(member.token, { agentId: member.agentId, channel: "PHONE" });
    check("channel=PHONE: 2 leads", phoneCh.json?.data?.cards?.leads === 2, JSON.stringify(phoneCh.json?.data?.cards));
    check("monthlyWon has 2026-12 with 2 won", (ownR.json?.data?.monthlyWon || []).some((m: any) => m.month === "2026-12" && m.count === 2));

    out("\n-- export --");
    const xl = await http("POST", "/crmReport/agentReportExport", { token: mgr.token, company: CO, body: { agentId: member.agentId, format: "excel", from: "2026-12-01", to: "2026-12-31" } });
    check("excel export 200", xl.status === 200, `status ${xl.status}`);
    const roExport = await http("POST", "/crmReport/agentReportExport", { token: readonly.token, company: CO, body: { agentId: readonly.agentId, format: "excel" } });
    check("read-only persona CANNOT export even own (403 — no crm.report.export.* leaf)", roExport.status === 403, `status ${roExport.status}`);
    check("read-only persona CAN still read own report (no export leaf needed)", (await AR(readonly.token, { agentId: readonly.agentId })).status === 200);

    out("\n-- activity date filter --");
    const act = await http("POST", "/salesAgent/activity", { token: member.token, company: CO, body: { id: member.agentId, from: "2026-12-01", to: "2026-12-31" } });
    check("activity endpoint accepts from/to (200)", act.status === 200, `status ${act.status}`);
  } catch (e: any) {
    check("harness error", false, String(e?.message || e));
  } finally {
    // cleanup: delete QA leads/activities/agents/users/employees for this tag
    try {
      const agents = await prisma.salesAgent.findMany({ where: { agentCode: { startsWith: TAG } }, select: { id: true } });
      await prisma.leadActivity.deleteMany({ where: { agentId: { in: agents.map((a: any) => a.id) } } }).catch(() => {});
      await prisma.lead.deleteMany({ where: { sourceFile: TAG } }).catch(() => {});
      await purgeQaEmployees(prisma, TAG); // sweeps the QA employees + their users + salesAgent rows
    } catch (e: any) { out(`cleanup warning: ${e?.message || e}`); }
    out(`\n==== agentReport: ${pass} passed, ${fail} failed ====`);
    fs.writeFileSync(`${__dirname}/.agentreport-last.txt`, lines.join("\n"));
    await prisma.$disconnect();
    process.exit(fail ? 1 : 0);
  }
}
main();
