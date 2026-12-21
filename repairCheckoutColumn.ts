/**
 * One-time repair for the "check-out landed in the check-in column" bug (fixed in markAttendance).
 * Before the fix, a kiosk/app check-out tap on a row that was not a clean open PRESENT/LATE
 * (e.g. HALF_DAY, or already checked out) fell through to the status-change branch, where
 * `checkIn: sent || stored` let the later tap time OVERWRITE the real morning check-in while the
 * check-out stayed empty.
 *
 * Signature of an affected row: its current checkIn is LATER (by > 1 min) than a checkIn recorded in
 * its own `previousUpdates` history — i.e. the check-in moved forward in time, which only the bug does.
 *
 * Proposed repair (per row, from the row's own audit history = current state + previousUpdates):
 *   - proposed checkIn  = the EARLIEST checkIn ever recorded (the genuine first punch of the day).
 *   - proposed checkOut = the LATEST real (stored) checkOut if any; otherwise the later punch that was
 *     mis-stored in checkIn (recovered). When nothing can recover a check-out it is left empty.
 *   - needs_review = YES when the check-out had to be recovered from a mis-stored checkIn, when the
 *     proposed in/out fall on different Pakistan days, or when in and out are < 2 min apart (a single
 *     punch). Those are shown but NOT auto-applied.
 *
 * Dry run by default (writes a CSV, changes nothing).
 *   npx ts-node repairCheckoutColumn.ts                         (dry run, local)
 *   npx ts-node repairCheckoutColumn.ts --allow-remote          (dry run, prod)   <-- safe, read-only
 *   npx ts-node repairCheckoutColumn.ts --apply --allow-remote  (APPLIES, prod — only on request)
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

const DB = process.env.DATABASE_URL || "";
const host = (() => { try { return DB.split("://")[1].split("@").pop()!.split("/")[0].split(":")[0]; } catch { return ""; } })();
if (!["localhost", "127.0.0.1", "[::1]"].includes(host) && !process.argv.includes("--allow-remote")) {
  console.error(`[repairCheckoutColumn] REFUSING — DATABASE_URL host "${host}" is not local. Re-run with --allow-remote for prod.`); process.exit(2);
}

function pktDay(d: Date): string { return formatInTimeZone(d, PKT, "yyyy-MM-dd"); }
function pktStamp(d: Date | null): string { return d ? formatInTimeZone(d, PKT, "yyyy-MM-dd HH:mm") : ""; }
function csvCell(v: any): string { return `"${String(v ?? "").replace(/"/g, '""')}"`; }
function asDate(v: any): Date | null { if (!v) return null; const d = new Date(v); return isNaN(d.getTime()) ? null : d; }

type Plan = {
  id: string; emp: string; day: string;
  curIn: Date | null; curOut: Date | null;
  propIn: Date | null; propOut: Date | null;
  outSource: string; needsReview: boolean; reviewReason: string; history: number;
};

async function main() {
  const rows: any[] = await prisma.$queryRawUnsafe(`
    SELECT a.id, e.code AS emp, (e.name || ' ' || e.surname) AS fullname, a.date AS rowdate,
           a."checkIn" AS ci, a."checkOut" AS co, a."previousUpdates" AS prev
    FROM "Attendance" a JOIN "Employee" e ON e.id = a."employeeId"
    WHERE a."isDeleted" IS NULL AND a.date >= '${SINCE}'
      AND a."checkIn" IS NOT NULL
      AND jsonb_typeof(a."previousUpdates") = 'array'
    ORDER BY a.date ASC
  `);

  const plans: Plan[] = [];
  for (const r of rows) {
    const prev: any[] = Array.isArray(r.prev) ? r.prev : [];
    const curIn = asDate(r.ci), curOut = asDate(r.co);
    const histCheckIns = prev.map((h) => asDate(h?.data?.checkIn)).filter(Boolean) as Date[];
    const histCheckOuts = prev.map((h) => asDate(h?.data?.checkOut)).filter(Boolean) as Date[];

    // Affected only if the CURRENT check-in is later than some historical check-in by > 1 min.
    const overwritten = curIn && histCheckIns.some((h) => curIn.getTime() > h.getTime() + 60_000);
    if (!overwritten) continue;

    const allCheckIns = [curIn, ...histCheckIns].filter(Boolean) as Date[];
    const realCheckOuts = [curOut, ...histCheckOuts].filter(Boolean) as Date[];
    const propIn = new Date(Math.min(...allCheckIns.map((d) => d.getTime())));

    let propOut: Date | null = null, outSource = "", needsReview = false, reviewReason = "";
    if (realCheckOuts.length) {
      propOut = new Date(Math.max(...realCheckOuts.map((d) => d.getTime())));
      outSource = "latest recorded check-out";
    } else {
      const maxIn = new Date(Math.max(...allCheckIns.map((d) => d.getTime())));
      if (maxIn.getTime() > propIn.getTime()) {
        propOut = maxIn; outSource = "recovered from later punch mis-stored in checkIn";
        needsReview = true; reviewReason = "check-out inferred from a mis-stored check-in";
      } else {
        outSource = "none recoverable"; needsReview = true; reviewReason = "no check-out recoverable";
      }
    }
    if (propOut && propOut.getTime() <= propIn.getTime()) { propOut = null; outSource = "none recoverable"; needsReview = true; reviewReason = "no check-out after check-in"; }
    if (propOut && pktDay(propOut) !== pktDay(propIn)) { needsReview = true; reviewReason = (reviewReason ? reviewReason + "; " : "") + "proposed in/out on different PK days"; }
    if (propOut && propOut.getTime() - propIn.getTime() < 2 * 60_000) { needsReview = true; reviewReason = (reviewReason ? reviewReason + "; " : "") + "in/out < 2 min apart (single punch)"; }

    plans.push({ id: r.id, emp: `${r.emp} ${r.fullname}`, day: pktDay(new Date(r.rowdate)), curIn, curOut, propIn, propOut, outSource, needsReview, reviewReason, history: prev.length });
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outPath = path.join(__dirname, `repair-checkout-column-${APPLY ? "APPLIED" : "DRYRUN"}-${stamp}.csv`);
  const header = ["attendance_id", "emp", "pk_day", "current_checkIn_PKT", "current_checkOut_PKT", "proposed_checkIn_PKT", "proposed_checkOut_PKT", "checkout_source", "needs_review", "review_reason", "history_entries"];
  const lines = [header.map(csvCell).join(",")];
  for (const p of plans) {
    lines.push([p.id, p.emp, p.day, pktStamp(p.curIn), pktStamp(p.curOut), pktStamp(p.propIn), pktStamp(p.propOut), p.outSource, p.needsReview ? "YES" : "", p.reviewReason, p.history].map(csvCell).join(","));
  }
  fs.writeFileSync(outPath, lines.join("\r\n") + "\r\n");

  const review = plans.filter((p) => p.needsReview);
  console.log(`[repairCheckoutColumn] since ${SINCE}: scanned ${rows.length} rows, ${plans.length} affected (check-in overwritten).`);
  console.log(`[repairCheckoutColumn] auto-fixable: ${plans.length - review.length}; needs-review (not auto-applied): ${review.length}.`);
  console.log(`[repairCheckoutColumn] CSV: ${outPath}`);

  if (!APPLY) { console.log("[repairCheckoutColumn] DRY RUN — no changes written. Re-run with --apply --allow-remote to apply (auto-fixable rows only)."); await prisma.$disconnect(); return; }

  let applied = 0, skipped = 0;
  for (const p of plans) {
    if (p.needsReview || !p.propIn) { skipped++; continue; }
    const row: any = await prisma.attendance.findUnique({ where: { id: p.id }, select: { checkIn: true, checkOut: true } });
    if (!row) { skipped++; continue; }
    const data: any = {};
    // Only correct the check-in if it is STILL the overwritten (later) value.
    if (p.propIn && row.checkIn && new Date(row.checkIn).getTime() !== p.propIn.getTime() && new Date(row.checkIn).getTime() > p.propIn.getTime()) data.checkIn = p.propIn;
    // Set the real check-out only when recovered from an actual stored check-out and the slot is empty/earlier.
    if (p.propOut && p.outSource === "latest recorded check-out" && (!row.checkOut || new Date(row.checkOut).getTime() < p.propOut.getTime())) data.checkOut = p.propOut;
    if (Object.keys(data).length === 0) { skipped++; continue; }
    await prisma.attendance.update({ where: { id: p.id }, data });
    applied++;
  }
  console.log(`[repairCheckoutColumn] APPLIED ${applied} rows, skipped ${skipped} (needs-review / already corrected).`);
  await prisma.$disconnect();
}

runAsSystem(() => main()).catch(async (e) => { console.error("[repairCheckoutColumn] error", e); await prisma.$disconnect(); process.exit(1); });
