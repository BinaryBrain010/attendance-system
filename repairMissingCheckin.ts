/**
 * One-time repair for the "lone evening face-scan became a HALF_DAY check-in" bug.
 *
 * Mechanism (now fixed by the A+B Entry/Exit change): an employee missed the morning scan, so no row
 * existed for the day; the evening EXIT scan hit the CREATE branch, and a very-late lone tap was
 * stamped as a HALF_DAY *check-in* (checkIn = evening tap, checkOut empty). These rows are single
 * CREATEs — there is no earlier check-in to restore.
 *
 * Signature: status HALF_DAY, checkOut NULL, checkIn present and after 14:00 Pakistan time,
 * on/after --since. Repair (per row):
 *   - proposed checkIn  = empty (null)        — there was never a real morning check-in
 *   - proposed checkOut = the current checkIn (the evening tap moved to its correct column)
 *   - proposed status   = MISSING_CHECKIN     — flagged for HR to reconcile
 *
 * A row whose audit history contains an EARLIER check-in is NOT this bug (it would be an overwrite —
 * handled by repairCheckoutColumn.ts); it is flagged needs_review and skipped so no morning punch is lost.
 * PWH-127 on 2026-12-09 is always excluded (it is tracked on the other review list).
 *
 * Dry run by default (writes a CSV, changes nothing).
 *   npx ts-node repairMissingCheckin.ts                         (dry run, local)
 *   npx ts-node repairMissingCheckin.ts --allow-remote          (dry run, prod)   <-- safe, read-only
 *   npx ts-node repairMissingCheckin.ts --apply --allow-remote  (APPLIES, prod — only on request)
 *   optional: --since=YYYY-MM-DD   (default 2026-12-09)
 */
import fs from "fs";
import path from "path";
import { formatInTimeZone } from "date-fns-tz";
import prisma from "./src/core/models/base.model";
import { runAsSystem } from "./src/core/context/requestContext";

const PKT = "Asia/Karachi";
const SINCE = (process.argv.find((a) => a.startsWith("--since="))?.split("=")[1]) || "2026-12-09";
const APPLY = process.argv.includes("--apply");

// Excluded: this (employee code, PK day) pair belongs to the other review list.
const EXCLUDE: Array<{ code: string; day: string }> = [{ code: "PWH-127", day: "2026-12-09" }];

const DB = process.env.DATABASE_URL || "";
const host = (() => { try { return DB.split("://")[1].split("@").pop()!.split("/")[0].split(":")[0]; } catch { return ""; } })();
if (!["localhost", "127.0.0.1", "[::1]"].includes(host) && !process.argv.includes("--allow-remote")) {
  console.error(`[repairMissingCheckin] REFUSING — DATABASE_URL host "${host}" is not local. Re-run with --allow-remote for prod.`); process.exit(2);
}

function pktDay(d: Date): string { return formatInTimeZone(d, PKT, "yyyy-MM-dd"); }
function pktStamp(d: Date | null): string { return d ? formatInTimeZone(d, PKT, "yyyy-MM-dd HH:mm") : ""; }
function csvCell(v: any): string { return `"${String(v ?? "").replace(/"/g, '""')}"`; }
function asDate(v: any): Date | null { if (!v) return null; const d = new Date(v); return isNaN(d.getTime()) ? null : d; }

type Plan = {
  id: string; empCode: string; emp: string; day: string;
  curIn: Date | null; curOut: Date | null;
  propIn: Date | null; propOut: Date | null; propStatus: string;
  auditIds: string; needsReview: boolean; reviewReason: string; history: number;
};

async function main() {
  const rows: any[] = await prisma.$queryRawUnsafe(`
    SELECT a.id, e.code AS empcode, (e.name || ' ' || e.surname) AS fullname, a.date AS rowdate,
           a."checkIn" AS ci, a."checkOut" AS co, a."previousUpdates" AS prev
    FROM "Attendance" a JOIN "Employee" e ON e.id = a."employeeId"
    WHERE a."isDeleted" IS NULL AND a.date >= '${SINCE}'
      AND a.status = 'HALF_DAY'
      AND a."checkIn" IS NOT NULL
      AND a."checkOut" IS NULL
      AND (a."checkIn" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Karachi')::time >= '14:00'
    ORDER BY a.date ASC
  `);

  const plans: Plan[] = [];
  for (const r of rows) {
    const day = pktDay(new Date(r.rowdate));
    if (EXCLUDE.some((x) => x.code === r.empcode && x.day === day)) continue;

    const prev: any[] = Array.isArray(r.prev) ? r.prev : [];
    const curIn = asDate(r.ci), curOut = asDate(r.co);
    const histCheckIns = prev.map((h) => asDate(h?.data?.checkIn)).filter(Boolean) as Date[];

    // If an EARLIER check-in exists in history, this is an overwrite (other bug) — do not touch it here.
    let needsReview = false, reviewReason = "";
    if (curIn && histCheckIns.some((h) => h.getTime() < curIn.getTime() - 60_000)) {
      needsReview = true; reviewReason = "earlier check-in in history — overwrite case, handle via repairCheckoutColumn";
    }

    const audit = (await prisma.$queryRawUnsafe(
      `SELECT id, action FROM "AuditLog" WHERE entity = 'Attendance' AND "entityId" = $1 ORDER BY "createdAt" ASC`, r.id
    ).catch(() => [])) as any[];
    const auditIds = audit.map((a) => `${a.action}:${a.id}`).join(" | ");

    plans.push({
      id: r.id, empCode: r.empcode, emp: `${r.empcode} ${r.fullname}`, day,
      curIn, curOut, propIn: null, propOut: curIn, propStatus: "MISSING_CHECKIN",
      auditIds, needsReview, reviewReason, history: prev.length,
    });
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outPath = path.join(__dirname, `repair-missing-checkin-${APPLY ? "APPLIED" : "DRYRUN"}-${stamp}.csv`);
  const header = ["attendance_id", "emp", "pk_day", "current_checkIn_PKT", "current_checkOut_PKT", "proposed_checkIn_PKT", "proposed_checkOut_PKT", "proposed_status", "audit_ids", "needs_review", "review_reason", "history_entries"];
  const lines = [header.map(csvCell).join(",")];
  for (const p of plans) {
    lines.push([p.id, p.emp, p.day, pktStamp(p.curIn), pktStamp(p.curOut), pktStamp(p.propIn), pktStamp(p.propOut), p.propStatus, p.auditIds, p.needsReview ? "YES" : "", p.reviewReason, p.history].map(csvCell).join(","));
  }
  fs.writeFileSync(outPath, lines.join("\r\n") + "\r\n");

  const review = plans.filter((p) => p.needsReview);
  console.log(`[repairMissingCheckin] since ${SINCE}: matched ${plans.length} lone-evening HALF_DAY rows (PWH-127 12-09 excluded).`);
  console.log(`[repairMissingCheckin] auto-fixable: ${plans.length - review.length}; needs-review (not auto-applied): ${review.length}.`);
  console.log(`[repairMissingCheckin] CSV: ${outPath}`);

  if (!APPLY) { console.log("[repairMissingCheckin] DRY RUN — no changes written. Re-run with --apply --allow-remote to apply (auto-fixable rows only)."); await prisma.$disconnect(); return; }

  let applied = 0, skipped = 0;
  for (const p of plans) {
    if (p.needsReview || !p.propOut) { skipped++; continue; }
    const row: any = await prisma.attendance.findUnique({ where: { id: p.id }, select: { checkIn: true, checkOut: true, status: true } });
    // Only act if the row is still in the buggy shape (unchanged since the scan).
    if (!row || row.status !== "HALF_DAY" || row.checkOut !== null || !row.checkIn || new Date(row.checkIn).getTime() !== p.propOut.getTime()) { skipped++; continue; }
    await prisma.attendance.update({ where: { id: p.id }, data: { checkIn: null, checkOut: p.propOut, status: "MISSING_CHECKIN" as any } });
    applied++;
  }
  console.log(`[repairMissingCheckin] APPLIED ${applied} rows, skipped ${skipped} (needs-review / already changed).`);
  await prisma.$disconnect();
}

runAsSystem(() => main()).catch(async (e) => { console.error("[repairMissingCheckin] error", e); await prisma.$disconnect(); process.exit(1); });
