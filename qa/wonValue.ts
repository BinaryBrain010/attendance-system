/**
 * WON-value rule proof under RBAC_ENFORCE=on.
 *
 * A lead may only enter WON with a real deal value: its own estimatedValue > 0, a value supplied in
 * the stage dialog, or a non-deleted linked quotation/order whose total > 0. Proves, against the
 * running server with enforcement ON:
 *   - moving to WON with no value + no linked quote/order is REJECTED (400) and the stage does NOT move;
 *   - supplying estimatedValue in the same call is accepted (200) and persisted;
 *   - estimatedValue 0 is still rejected (400);
 *   - a lead that already has estimatedValue > 0 wins with no value supplied (200);
 *   - a linked quotation (total > 0) lets it win with no value (200); a total-0 quote does NOT (400);
 *   - BOTH server entry points are guarded: POST /lead/transition AND POST /leadActivity/create.
 *
 *   RBAC_ENFORCE=on (server)   npx ts-node qa/wonValue.ts   (results in qa/.wonvalue-last.txt)
 * Self-cleaning (QA_ fixtures only).
 */
process.env.QA_KEEP_TEST_EMPLOYEES = "1";
import fs from "fs";
import prisma from "../src/core/models/base.model";
import { http, mintTokenFor } from "./lib";
import { purgeQaEmployees } from "./qaPurge";

const TAG = `QA_WONVAL_${Date.now()}`;
const CO = "OKASHASMART";
let pass = 0, fail = 0;
const lines: string[] = [];
function out(s: string) { console.log(s); lines.push(s); }
function check(label: string, ok: boolean, detail = "") { (ok ? pass++ : fail++); out(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  — ${detail}` : ""}`); }

const FEATS = ["login.admin.*", "crm.lead.*", "crm.quotation.*", "crm.order.*", "crm.return.*"];

async function mkAgent(suffix: string, feats: string[]) {
  const emp = await prisma.employee.create({ data: { name: "QAWonVal", surname: suffix, address: "QA", dob: new Date("1995-01-01"), joiningDate: new Date("2023-01-01"), bloodGroup: "O+", contactNo: "0300", designation: "Sales", department: "QA", martialStatus: "Single", company: CO as any, code: `${TAG}_${suffix}`, status: "ACTIVE" } as any });
  const user = await prisma.user.create({ data: { username: `${TAG}.${suffix}@test.local`, password: "x", employeeId: emp.id, mustChangePassword: false } as any });
  await prisma.featurePermission.create({ data: { parentType: "User", parentId: user.id, permissions: { allowedFeatures: feats } as any, createdAt: new Date() } as any });
  const agent = await prisma.salesAgent.create({ data: { agentCode: `${TAG}_${suffix}`, employeeId: emp.id, userId: user.id, company: CO as any, scope: "OWN" as any, isActive: true } as any });
  return { userId: user.id, token: mintTokenFor(user.id, []), agentId: agent.id };
}

async function mkLead(agentId: string, value: number | null) {
  return prisma.lead.create({ data: {
    customerName: `${TAG} Cust`, phone: `0300${Math.floor(1000000 + Math.random() * 8999999)}`,
    company: CO as any, agentId, stage: "QUOTATION" as any, estimatedValue: value,
    channel: "WALK_IN" as any, priority: "MEDIUM" as any, dateReceived: new Date(),
    sourceFile: TAG, legacyId: `${TAG}-${Math.random().toString(36).slice(2, 8)}`,
  } as any });
}

async function mkQuote(leadId: string, agentId: string, total: number) {
  return prisma.quotation.create({ data: {
    quotationNo: `${TAG}-Q-${Math.random().toString(36).slice(2, 7)}`, customerName: `${TAG} Cust`,
    leadId, agentId, company: CO as any, subtotal: total, total, status: "SENT" as any,
  } as any });
}

// Move a lead to WON through POST /lead/transition.
const toWon = (token: string, id: string, estimatedValue?: number) =>
  http("POST", "/lead/transition", { token, company: CO, body: { id, to: "WON", type: "NOTE", outcome: "Closing the deal", ...(estimatedValue !== undefined ? { estimatedValue } : {}) } });

async function stageOf(id: string) { return (await prisma.lead.findUnique({ where: { id } }))?.stage; }
async function valueOf(id: string) { return (await prisma.lead.findUnique({ where: { id } }))?.estimatedValue; }

async function main() {
  try {
    const me = await mkAgent("agent", FEATS);

    const canary = await http("GET", "/employee/get?page=1&pageSize=5", { token: me.token });
    if (canary.status !== 403) { check("SERVER IS ENFORCING (employee list 403)", false, `got ${canary.status} — is RBAC_ENFORCE=on? Aborting.`); return; }
    check("server is enforcing (canary 403)", true);

    out("\n-- reject: no value, no linked quote/order --");
    const a = await mkLead(me.agentId, null);
    const r1 = await toWon(me.token, a.id);
    check("WON with no value REJECTED (400)", r1.status === 400, `status ${r1.status} ${r1.json?.message ?? ""}`);
    check("rejected lead stayed QUOTATION (no move)", (await stageOf(a.id)) === "QUOTATION", `stage ${await stageOf(a.id)}`);

    out("\n-- reject: explicit value 0 --");
    const z = await mkLead(me.agentId, null);
    const rz = await toWon(me.token, z.id, 0);
    check("WON with value 0 REJECTED (400)", rz.status === 400, `status ${rz.status}`);
    check("value-0 lead stayed QUOTATION", (await stageOf(z.id)) === "QUOTATION");

    out("\n-- accept: value supplied in the dialog --");
    const r2 = await toWon(me.token, a.id, 75000);
    check("WON with estimatedValue 75000 accepted (200)", r2.status === 200, `status ${r2.status} ${r2.json?.message ?? ""}`);
    check("lead moved to WON", (await stageOf(a.id)) === "WON");
    check("supplied value persisted (75000)", (await valueOf(a.id)) === 75000, `value ${await valueOf(a.id)}`);

    out("\n-- accept: lead already has a value --");
    const b = await mkLead(me.agentId, 50000);
    const r3 = await toWon(me.token, b.id);
    check("WON with pre-set value, no value supplied, accepted (200)", r3.status === 200, `status ${r3.status}`);
    check("existing value untouched (50000)", (await valueOf(b.id)) === 50000);

    out("\n-- accept: linked quotation total > 0 (no value on lead) --");
    const c = await mkLead(me.agentId, null);
    await mkQuote(c.id, me.agentId, 120000);
    const r4 = await toWon(me.token, c.id);
    check("WON via linked quotation (total 120000) accepted (200)", r4.status === 200, `status ${r4.status} ${r4.json?.message ?? ""}`);
    check("lead c moved to WON", (await stageOf(c.id)) === "WON");

    out("\n-- reject: linked quotation total = 0 --");
    const d = await mkLead(me.agentId, null);
    await mkQuote(d.id, me.agentId, 0);
    const r5 = await toWon(me.token, d.id);
    check("WON with only a total-0 quotation REJECTED (400)", r5.status === 400, `status ${r5.status}`);

    out("\n-- other entry point: POST /leadActivity/create --");
    const e = await mkLead(me.agentId, null);
    const r6 = await http("POST", "/leadActivity/create", { token: me.token, company: CO, body: { leadId: e.id, type: "NOTE", outcome: "Closing", toStage: "WON" } });
    check("leadActivity/create -> WON no value REJECTED (400)", r6.status === 400, `status ${r6.status} ${r6.json?.message ?? ""}`);
    check("leadActivity path: lead stayed QUOTATION (no orphan move)", (await stageOf(e.id)) === "QUOTATION");
    const r7 = await http("POST", "/leadActivity/create", { token: me.token, company: CO, body: { leadId: e.id, type: "NOTE", outcome: "Closing", toStage: "WON", estimatedValue: 33000 } });
    check("leadActivity/create -> WON with value accepted (200/201)", r7.status === 200 || r7.status === 201, `status ${r7.status}`);
    check("leadActivity path: value persisted (33000)", (await valueOf(e.id)) === 33000);
  } catch (err: any) {
    check("harness error", false, String(err?.message || err));
  } finally {
    try {
      const agents = await prisma.salesAgent.findMany({ where: { agentCode: { startsWith: TAG } }, select: { id: true } });
      await prisma.quotation.deleteMany({ where: { quotationNo: { startsWith: TAG } } }).catch(() => {});
      await prisma.leadActivity.deleteMany({ where: { agentId: { in: agents.map((a: any) => a.id) } } }).catch(() => {});
      await prisma.lead.deleteMany({ where: { sourceFile: TAG } }).catch(() => {});
      await purgeQaEmployees(prisma, TAG);
    } catch (e: any) { out(`cleanup warning: ${e?.message || e}`); }
    out(`\n==== wonValue: ${pass} passed, ${fail} failed ====`);
    fs.writeFileSync(`${__dirname}/.wonvalue-last.txt`, lines.join("\n"));
    await prisma.$disconnect();
    process.exit(fail ? 1 : 0);
  }
}
main();
