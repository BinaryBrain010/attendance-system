/**
 * Multi-company CRM isolation proof under RBAC_ENFORCE=on.
 *
 * Proves, against the running server with enforcement ON, that two companies (Okasha Smart, SolarMax)
 * never mix:
 *   - an Okasha agent cannot read/write any SolarMax lead / product / report row (empty or 403), and
 *     the reverse for a SolarMax agent;
 *   - a dual-access user (company features, no agent) sees each company ONLY when selected;
 *   - a forged / disallowed / inactive X-Company-Id is rejected with 403;
 *   - lead codes sequence per company (OK-LD-####, SM-LD-####);
 *   - catalogue is per-company and sub-row queries (product sales) don't leak across companies.
 *
 *   RBAC_ENFORCE=on  (server)   npx ts-node qa/crmCompany.ts   (results in qa/.crmcompany-last.txt)
 * Self-cleaning (QA_ fixtures only).
 */
process.env.QA_KEEP_TEST_EMPLOYEES = "1";
import fs from "fs";
import prisma from "../src/core/models/base.model";
import { http, mintTokenFor } from "./lib";
import { purgeQaEmployees } from "./qaPurge";
import { normalizePhone } from "../src/modules/CRM/shared/phone";

const TAG = `QA_CRMCO_${Date.now()}`;
let pass = 0, fail = 0;
const lines: string[] = [];
function out(s: string) { console.log(s); lines.push(s); }
function check(label: string, ok: boolean, detail = "") { (ok ? pass++ : fail++); out(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  — ${detail}` : ""}`); }

// Subtree wildcards give full CRM access WITHOUT crm.company.* (which would grant extra companies).
const CRM_FEATS = ["login.admin.*", "crm.lead.*", "crm.quotation.*", "crm.order.*", "crm.return.*", "crm.catalogue.*", "crm.report.*", "crm.agent.*"];
const idOf = (d: any) => (Array.isArray(d) ? d[0]?.id : d?.id);
const fieldOf = (d: any, f: string) => (Array.isArray(d) ? d[0]?.[f] : d?.[f]);

async function mkUser(suffix: string, feats: string[], opts: { agent?: boolean; company?: string } = {}) {
  let empId: string | null = null;
  if (opts.agent) {
    const emp = await prisma.employee.create({ data: { name: "QACrmCo", surname: suffix, address: "QA", dob: new Date("1995-01-01"), joiningDate: new Date("2023-01-01"), bloodGroup: "O+", contactNo: "0300", designation: "Sales", department: "QA", martialStatus: "Single", company: (opts.company as any) || "OKASHASMART", code: `${TAG}_${suffix}`, status: "ACTIVE" } as any });
    empId = emp.id;
  }
  const user = await prisma.user.create({ data: { username: `${TAG}.${suffix}@test.local`, password: "x", employeeId: empId, mustChangePassword: false } as any });
  await prisma.featurePermission.create({ data: { parentType: "User", parentId: user.id, permissions: { allowedFeatures: feats } as any, createdAt: new Date() } as any });
  if (opts.agent) await prisma.salesAgent.create({ data: { agentCode: `${TAG}_${suffix}`, employeeId: empId!, userId: user.id, company: opts.company as any, scope: "ALL" as any, isActive: true } as any });
  return { userId: user.id, token: mintTokenFor(user.id, []) };
}

async function main() {
  try {
    const ok = await mkUser("okagent", CRM_FEATS, { agent: true, company: "OKASHASMART" });
    const sm = await mkUser("smagent", CRM_FEATS, { agent: true, company: "SOLARMAX" });
    const dual = await mkUser("dual", [...CRM_FEATS, "crm.company.okasha.*", "crm.company.solarmax.*"], {});

    const canary = await http("GET", "/employee/get?page=1&pageSize=5", { token: ok.token });
    if (canary.status !== 403) { check("SERVER IS ENFORCING (employee list 403)", false, `got ${canary.status} — is RBAC_ENFORCE=on? Aborting.`); return; }
    check("server is enforcing (canary 403)", true);

    out("\n-- create per-company data (exercises resolver + per-company codes) --");
    const okLeadR = await http("POST", "/lead/create", { token: ok.token, company: "OKASHASMART", body: { customerName: `${TAG} OK Cust`, phone: "03001112233", channel: "WALK_IN", priority: "MEDIUM" } });
    const okLeadId = idOf(okLeadR.json?.data); const okLeadNo = fieldOf(okLeadR.json?.data, "leadNo");
    check("okasha lead created", okLeadR.status >= 200 && okLeadR.status < 300 && !!okLeadId, `status ${okLeadR.status}`);
    check("okasha lead code has OK- prefix", /^OK-LD-/.test(okLeadNo || ""), `leadNo=${okLeadNo}`);
    const smLeadR = await http("POST", "/lead/create", { token: sm.token, company: "SOLARMAX", body: { customerName: `${TAG} SM Cust`, phone: "03004445566", channel: "WALK_IN", priority: "MEDIUM" } });
    const smLeadId = idOf(smLeadR.json?.data); const smLeadNo = fieldOf(smLeadR.json?.data, "leadNo");
    check("solarmax lead created", smLeadR.status >= 200 && smLeadR.status < 300 && !!smLeadId, `status ${smLeadR.status}`);
    check("solarmax lead code has SM- prefix", /^SM-LD-/.test(smLeadNo || ""), `leadNo=${smLeadNo}`);

    const okCatId = idOf((await http("POST", "/crmCategory/create", { token: ok.token, company: "OKASHASMART", body: { name: `${TAG} OK Cat` } })).json?.data);
    const smCatId = idOf((await http("POST", "/crmCategory/create", { token: sm.token, company: "SOLARMAX", body: { name: `${TAG} SM Cat` } })).json?.data);
    const okProdR = await http("POST", "/crmProduct/create", { token: ok.token, company: "OKASHASMART", body: { sku: `${TAG}-OK`, name: `${TAG} OK Prod`, categoryId: okCatId, status: "ACTIVE" } });
    const smProdR = await http("POST", "/crmProduct/create", { token: sm.token, company: "SOLARMAX", body: { sku: `${TAG}-SM`, name: `${TAG} SM Prod`, categoryId: smCatId, status: "ACTIVE" } });
    const okProdId = idOf(okProdR.json?.data); const smProdId = idOf(smProdR.json?.data);
    check("okasha + solarmax products created", !!okProdId && !!smProdId, `ok=${okProdR.status} sm=${smProdR.status}`);

    out("\n-- Okasha agent sees ONLY Okasha --");
    const okIds = ((await http("POST", "/lead/get", { token: ok.token, company: "OKASHASMART", body: { page: 1, pageSize: 200 } })).json?.data?.data || []).map((l: any) => l.id);
    check("okasha list includes okasha lead", okIds.includes(okLeadId));
    check("okasha list EXCLUDES solarmax lead", !okIds.includes(smLeadId));
    check("okasha getById solarmax lead -> null", (await http("POST", "/lead/getById", { token: ok.token, company: "OKASHASMART", body: { id: smLeadId } })).json?.data == null);
    const okProdIds = ((await http("POST", "/crmProduct/get", { token: ok.token, company: "OKASHASMART", body: { page: 1, pageSize: 500 } })).json?.data?.data || []).map((p: any) => p.id);
    check("okasha product list EXCLUDES solarmax product", !okProdIds.includes(smProdId));
    check("okasha getById solarmax product -> null", (await http("POST", "/crmProduct/getById", { token: ok.token, company: "OKASHASMART", body: { id: smProdId } })).json?.data == null);
    check("okasha product/sales on solarmax product -> 403 (sub-row isolation)", (await http("POST", "/crmProduct/sales", { token: ok.token, company: "OKASHASMART", body: { id: smProdId } })).status === 403);

    out("\n-- forged / disallowed X-Company-Id -> 403 --");
    check("okasha agent + X-Company-Id=SOLARMAX -> 403", (await http("POST", "/lead/get", { token: ok.token, company: "SOLARMAX", body: {} })).status === 403);
    check("okasha agent + X-Company-Id=POWERHIGHWAY (inactive) -> 403", (await http("POST", "/lead/get", { token: ok.token, company: "POWERHIGHWAY", body: {} })).status === 403);
    check("okasha agent + garbage X-Company-Id -> 403", (await http("POST", "/lead/get", { token: ok.token, company: "NOTACOMPANY", body: {} })).status === 403);
    const noHeader = await http("POST", "/lead/get", { token: ok.token, body: { page: 1, pageSize: 10 } });
    check("okasha agent, no X-Company-Id -> 2xx (default company)", noHeader.status >= 200 && noHeader.status < 300, `status ${noHeader.status}`);

    out("\n-- SolarMax agent sees ONLY SolarMax --");
    const smIds = ((await http("POST", "/lead/get", { token: sm.token, company: "SOLARMAX", body: { page: 1, pageSize: 200 } })).json?.data?.data || []).map((l: any) => l.id);
    check("solarmax list includes solarmax lead", smIds.includes(smLeadId));
    check("solarmax list EXCLUDES okasha lead", !smIds.includes(okLeadId));
    check("solarmax getById okasha lead -> null", (await http("POST", "/lead/getById", { token: sm.token, company: "SOLARMAX", body: { id: okLeadId } })).json?.data == null);
    check("solarmax agent + X-Company-Id=OKASHASMART -> 403", (await http("POST", "/lead/get", { token: sm.token, company: "OKASHASMART", body: {} })).status === 403);

    out("\n-- dual-access user: each company only when selected --");
    const allowedKeys = ((await http("GET", "/crmCompany/allowed", { token: dual.token })).json?.data || []).map((c: any) => c.key).sort();
    check("dual /crmCompany/allowed = [OKASHASMART, SOLARMAX]", JSON.stringify(allowedKeys) === JSON.stringify(["OKASHASMART", "SOLARMAX"]), JSON.stringify(allowedKeys));
    const dualOk = ((await http("POST", "/lead/get", { token: dual.token, company: "OKASHASMART", body: { page: 1, pageSize: 200 } })).json?.data?.data || []).map((l: any) => l.id);
    check("dual@okasha: okasha lead yes, solarmax lead no", dualOk.includes(okLeadId) && !dualOk.includes(smLeadId));
    const dualSm = ((await http("POST", "/lead/get", { token: dual.token, company: "SOLARMAX", body: { page: 1, pageSize: 200 } })).json?.data?.data || []).map((l: any) => l.id);
    check("dual@solarmax: solarmax lead yes, okasha lead no", dualSm.includes(smLeadId) && !dualSm.includes(okLeadId));
    const okAllowed = ((await http("GET", "/crmCompany/allowed", { token: ok.token })).json?.data || []).map((c: any) => c.key);
    check("single-company agent allowed = [OKASHASMART] only", okAllowed.length === 1 && okAllowed[0] === "OKASHASMART", JSON.stringify(okAllowed));

    out("\n-- report / customers isolation (derived sub-rows) --");
    const okCustomers = (await http("POST", "/crmReport/customers", { token: ok.token, company: "OKASHASMART", body: {} })).json?.data?.customers || [];
    check("okasha customers EXCLUDE the solarmax customer", !okCustomers.some((c: any) => String(c.name || "").includes("SM Cust")));
    const smCustomers = (await http("POST", "/crmReport/customers", { token: sm.token, company: "SOLARMAX", body: {} })).json?.data?.customers || [];
    check("solarmax customers EXCLUDE the okasha customer", !smCustomers.some((c: any) => String(c.name || "").includes("OK Cust")));

    out("\n-- customer status is computed PER COMPANY (same phone, different status) --");
    const SHARED = "0300-777-8899"; const pn = normalizePhone(SHARED);
    await prisma.lead.create({ data: { customerName: `${TAG} Shared OK`, phone: SHARED, phoneNormalized: pn, stage: "WON", company: "OKASHASMART" } as any });
    await prisma.lead.create({ data: { customerName: `${TAG} Shared SM`, phone: SHARED, phoneNormalized: pn, stage: "NEW", company: "SOLARMAX" } as any });
    const okStatus = (await http("POST", "/crmReport/customerStatus", { token: ok.token, company: "OKASHASMART", body: { phone: SHARED } })).json?.data?.status;
    const smStatus = (await http("POST", "/crmReport/customerStatus", { token: sm.token, company: "SOLARMAX", body: { phone: SHARED } })).json?.data?.status;
    check("same phone -> CUSTOMER in Okasha (WON lead)", okStatus === "CUSTOMER", `okStatus=${okStatus}`);
    check("same phone -> PROSPECT in SolarMax (only NEW lead)", smStatus === "PROSPECT", `smStatus=${smStatus}`);

    out("\n-- DB rows carry the right company --");
    check("solarmax lead row company=SOLARMAX", ((await prisma.lead.findUnique({ where: { id: smLeadId } })) as any)?.company === "SOLARMAX");
    check("okasha lead row company=OKASHASMART", ((await prisma.lead.findUnique({ where: { id: okLeadId } })) as any)?.company === "OKASHASMART");
    check("solarmax product row company=SOLARMAX", ((await prisma.product.findUnique({ where: { id: smProdId } })) as any)?.company === "SOLARMAX");
  } finally {
    const users = await prisma.user.findMany({ where: { username: { startsWith: TAG } }, select: { id: true } }).catch(() => [] as any[]);
    const uids = users.map((u) => u.id);
    const leads = await prisma.lead.findMany({ where: { customerName: { startsWith: TAG } }, select: { id: true } }).catch(() => [] as any[]);
    const lids = leads.map((l) => l.id);
    if (lids.length) {
      await prisma.leadActivity.deleteMany({ where: { leadId: { in: lids } } }).catch(() => {});
      await prisma.leadProduct.deleteMany({ where: { leadId: { in: lids } } }).catch(() => {});
      await prisma.leadReview.deleteMany({ where: { leadId: { in: lids } } }).catch(() => {});
      await prisma.lead.deleteMany({ where: { id: { in: lids } } }).catch(() => {});
    }
    await prisma.notification.deleteMany({ where: { OR: [{ userId: { in: uids } }, { entityId: { in: lids } }] } }).catch(() => {});
    await prisma.product.deleteMany({ where: { sku: { startsWith: TAG } } }).catch(() => {});
    await prisma.category.deleteMany({ where: { name: { startsWith: TAG } } }).catch(() => {});
    await prisma.salesAgent.deleteMany({ where: { agentCode: { startsWith: TAG } } }).catch(() => {});
    if (uids.length) {
      await prisma.featurePermission.deleteMany({ where: { parentType: "User", parentId: { in: uids } } }).catch(() => {});
      await prisma.user.deleteMany({ where: { id: { in: uids } } }).catch(() => {});
    }
    await purgeQaEmployees(prisma, "QA_CRMCO_").catch(() => {});
  }

  out(`\n[crmCompany] ${pass} passed, ${fail} failed`);
  try { fs.writeFileSync("qa/.crmcompany-last.txt", lines.join("\n") + "\n"); } catch { /* ignore */ }
  await prisma.$disconnect();
  process.exitCode = fail === 0 ? 0 : 1;
}
main().catch(async (e) => { out(`ERROR ${e?.stack || e?.message || e}`); try { fs.writeFileSync("qa/.crmcompany-last.txt", lines.join("\n") + "\nERROR\n"); } catch { /* ignore */ } await prisma.$disconnect(); process.exitCode = 1; });
