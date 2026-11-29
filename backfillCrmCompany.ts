/**
 * Multi-company CRM backfill. Claims every EXISTING CRM row for Okasha Smart (the migration already
 * defaults new columns to OKASHASMART; this is the explicit, auditable rollout step). DRY RUN by
 * default — prints per-table counts and what WOULD change. Pass --apply to write, and --allow-remote
 * to run against a non-local database.
 *
 * SAFETY: a one-time step. If any table already has non-Okasha rows (i.e. SolarMax data exists), it
 * ABORTS rather than clobber it — so it is safe to leave in the runbook but cannot wipe a second
 * company's data on a stray re-run.
 *
 *   npx ts-node backfillCrmCompany.ts            # dry run (counts only)
 *   npx ts-node backfillCrmCompany.ts --apply --allow-remote
 */
import prisma from "./src/core/models/base.model";

const DB = process.env.DATABASE_URL || "";
const host = (() => { try { return DB.split("://")[1].split("@").pop()!.split("/")[0].split(":")[0]; } catch { return ""; } })();
if (!["localhost", "127.0.0.1", "[::1]"].includes(host) && !process.argv.includes("--allow-remote")) {
  console.error(`[backfillCrmCompany] REFUSING — DATABASE_URL host "${host}" is not local. Pass --allow-remote to run it there on purpose.`);
  process.exit(2);
}
const APPLY = process.argv.includes("--apply");
const OK = "OKASHASMART";

const TABLES: { name: string; model: any }[] = [
  { name: "Category", model: (prisma as any).category },
  { name: "Brand", model: (prisma as any).brand },
  { name: "Product", model: (prisma as any).product },
  { name: "Bundle", model: (prisma as any).bundle },
  { name: "Lead", model: (prisma as any).lead },
  { name: "Quotation", model: (prisma as any).quotation },
  { name: "SalesOrder", model: (prisma as any).salesOrder },
  { name: "SalesReturn", model: (prisma as any).salesReturn },
  { name: "SalesAgent", model: (prisma as any).salesAgent },
];

async function main() {
  console.log(`[backfillCrmCompany] mode=${APPLY ? "APPLY" : "DRY RUN"}  target=${OK}\n`);
  let aborted = false;
  // First pass: safety check — never clobber an existing second company.
  for (const t of TABLES) {
    const nonOk = await t.model.count({ where: { company: { not: OK } } });
    if (nonOk > 0) { console.error(`  ABORT: ${t.name} has ${nonOk} non-${OK} row(s) — refusing to backfill (would clobber another company).`); aborted = true; }
  }
  if (aborted) { console.error("\n[backfillCrmCompany] aborted — resolve the non-Okasha rows first."); await prisma.$disconnect(); process.exit(1); }

  let changed = 0;
  for (const t of TABLES) {
    const total = await t.model.count();
    const already = await t.model.count({ where: { company: OK } });
    const toSet = total - already; // 0 after the migration default; printed for transparency
    if (APPLY && toSet > 0) { const r = await t.model.updateMany({ data: { company: OK } }); changed += r.count; }
    console.log(`  ${t.name.padEnd(12)} total=${String(total).padStart(6)}  ${OK}=${String(already).padStart(6)}  ${APPLY ? "set" : "would set"}=${toSet}`);
  }
  console.log(`\n[backfillCrmCompany] ${APPLY ? `applied — ${changed} row(s) set to ${OK}` : "dry run — pass --apply to write"}.`);
  await prisma.$disconnect();
}
main().catch(async (e) => { console.error("[backfillCrmCompany] error", e); await prisma.$disconnect(); process.exit(1); });
