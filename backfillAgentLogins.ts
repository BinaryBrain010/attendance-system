/**
 * One-time backfill: re-sync SalesAgent.userId to the agent's employee's LIVE (non-deleted) login.
 * Fixes agents that were created before their employee got a user (they stayed "No login" forever,
 * e.g. SM009 Muhammad Uzair Asif whose employee has user muhammad_uzair_asif@phw). Going forward the
 * sync happens automatically on user create/link (createUserForEmployee + linkEmployee).
 *
 *   npx ts-node backfillAgentLogins.ts                 (local, APPLIES)
 *   npx ts-node backfillAgentLogins.ts --dry-run       (preview only)
 *   npx ts-node backfillAgentLogins.ts --allow-remote  (prod)
 * Safe to re-run (idempotent).
 */
import prisma from "./src/core/models/base.model";
import { runAsSystem } from "./src/core/context/requestContext";
import { syncAgentLoginForEmployee } from "./src/modules/AMS/Employee/models/employee.model";

const DB = process.env.DATABASE_URL || "";
const host = (() => { try { return DB.split("://")[1].split("@").pop()!.split("/")[0].split(":")[0]; } catch { return ""; } })();
if (!["localhost", "127.0.0.1", "[::1]"].includes(host) && !process.argv.includes("--allow-remote")) {
  console.error(`[backfillAgentLogins] REFUSING — DATABASE_URL host "${host}" is not local. Re-run with --allow-remote for prod.`); process.exit(2);
}
const DRY = process.argv.includes("--dry-run");

async function main() {
  const agents = await prisma.salesAgent.findMany({
    where: { isDeleted: null },
    select: { id: true, agentCode: true, employeeId: true, userId: true, company: true },
    orderBy: { agentCode: "asc" },
  });
  // Distinct employees owning a live agent.
  const empIds = [...new Set(agents.map((a) => a.employeeId))];

  // Resolve each employee's live login once.
  const loginByEmp = new Map<string, { id: string; username: string } | null>();
  for (const empId of empIds) {
    const u = await prisma.user.findFirst({ where: { employeeId: empId, isDeleted: null }, select: { id: true, username: true } });
    loginByEmp.set(empId, u ?? null);
  }

  let setCount = 0, clearCount = 0, okCount = 0;
  const changes: string[] = [];
  const touchedEmps = new Set<string>();

  for (const a of agents) {
    const target = loginByEmp.get(a.employeeId) ?? null;
    const targetId = target?.id ?? null;
    if (a.userId === targetId) { okCount++; continue; }
    if (targetId) { setCount++; changes.push(`${a.agentCode} (${a.company}): ${a.userId ?? "null"} -> ${targetId} (${target!.username})`); }
    else { clearCount++; changes.push(`${a.agentCode} (${a.company}): ${a.userId} -> null (no active login)`); }
    touchedEmps.add(a.employeeId);
  }

  console.log(`[backfillAgentLogins] ${agents.length} live agents across ${empIds.length} employees.`);
  console.log(`[backfillAgentLogins] to set=${setCount}, to clear=${clearCount}, already correct=${okCount}.`);
  for (const c of changes) console.log("  " + c);

  if (DRY) { console.log("[backfillAgentLogins] --dry-run: no changes written."); await prisma.$disconnect(); return; }

  // Apply once per affected employee (syncs every agent of that employee).
  for (const empId of touchedEmps) {
    await syncAgentLoginForEmployee(empId, loginByEmp.get(empId)?.id ?? null);
  }
  console.log(`[backfillAgentLogins] applied to ${touchedEmps.size} employees (${setCount + clearCount} agents changed).`);
  await prisma.$disconnect();
}

runAsSystem(() => main()).catch(async (e) => { console.error("[backfillAgentLogins] error", e); await prisma.$disconnect(); process.exit(1); });
