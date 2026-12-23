/**
 * One-time repair for the "check-out stored on the wrong calendar day" bug (fixed in gpUpdate /
 * markAttendance via attendanceTime.helper). Affected rows have an impossible worked span (> 24h)
 * because the check-out landed on a later PKT day than the check-in.
 *
 * Proposed repair (per row): snap the check-out onto the CHECK-IN'S PKT day, keeping its time-of-day
 * (an overnight shift — check-out time-of-day <= check-in — rolls to +1 day). For a classic +1-day row
 * this is exactly "move the check-out back one day, keep the time".
 *   - auto-fixable: gap is exactly 1 day AND the snapped span is a plausible 0 < h <= 16.
 *   - needs-review (NOT auto-applied): multi-day gaps, or a snapped span still <= 0 or > 16h — the
 *     time-of-day itself may be wrong; a human should look.
 *
 * Dry run by default (writes a CSV, changes nothing).
 *   npx ts-node repairCheckoutDate.ts                         (dry run, local)
 *   npx ts-node repairCheckoutDate.ts --allow-remote          (dry run, prod)   <-- safe, read-only
 *   npx ts-node repairCheckoutDate.ts --apply --allow-remote  (APPLIES, prod — only on request)
 */
import fs from "fs";
import path from "path";
import { formatInTimeZone } from "date-fns-tz";
import prisma from "./src/core/models/base.model";
import { runAsSystem } from "./src/core/context/requestContext";
import { anchorCheckOutToRow } from "./src/modules/AMS/Attendance/helper/attendanceTime.helper";

const PKT = "Asia/Karachi";
const APPLY = process.argv.includes("--apply");
const DB = process.env.DATABASE_URL || "";
const host = (() => { try { return DB.split("://")[1].split("@").pop()!.split("/")[0].split(":")[0]; } catch { return ""; } })();
if (!["localhost", "127.0.0.1", "[::1]"].includes(host) && !process.argv.includes("--allow-remote")) {
  console.error(`[repairCheckoutDate] REFUSING — DATABASE_URL host "${host}" is not local. Re-run with --allow-remote for prod.`); process.exit(2);
}

const pktStamp = (d: Date | null) => (d ? formatInTimeZone(d, PKT, "yyyy-MM-dd HH:mm") : "");
const pktDay = (d: Date) => formatInTimeZone(d, PKT, "yyyy-MM-dd");
const csvCell = (v: any) => `"${String(v ?? "").replace(/"/g, '""')}"`;

async function main() {
  const rows: any[] = await prisma.$queryRawUnsafe(`
    SELECT a.id, e.code AS emp, (e.name || ' ' || e.surname) AS fullname,
           a."checkIn" AS ci, a."checkOut" AS co
    FROM "Attendance" a JOIN "Employee" e ON e.id = a."employeeId"
    WHERE a."isDeleted" IS NULL AND a."checkIn" IS NOT NULL AND a."checkOut" IS NOT NULL
      AND EXTRACT(EPOCH FROM (a."checkOut" - a."checkIn"))/3600 > 24
    ORDER BY a."checkIn" ASC
  `);

  type Plan = { id: string; emp: string; curHrs: number; dayGap: number; ci: Date; co: Date; propCo: Date; propHrs: number; needsReview: boolean; reason: string };
  const plans: Plan[] = [];
  for (const r of rows) {
    const ci = new Date(r.ci), co = new Date(r.co);
    const curHrs = (co.getTime() - ci.getTime()) / 3_600_000;
    const dayGap = Math.round((Date.parse(pktDay(co)) - Date.parse(pktDay(ci))) / 86_400_000);
    const propCo = anchorCheckOutToRow(ci, ci, co, PKT); // snap to check-in's PKT day (overnight-aware)
    const propHrs = (propCo.getTime() - ci.getTime()) / 3_600_000;
    let needsReview = false, reason = "";
    if (dayGap !== 1) { needsReview = true; reason = `multi-day gap (${dayGap}d)`; }
    // Auto-apply only a confidently-normal workday span; shorter/longer go to HR review (may be a
    // double-scan or a wrong time-of-day, not just a wrong day).
    if (!(propHrs >= 4 && propHrs <= 14)) { needsReview = true; reason = (reason ? reason + "; " : "") + `snapped span ${propHrs.toFixed(1)}h outside 4-14h`; }
    plans.push({ id: r.id, emp: `${r.emp} ${r.fullname}`, curHrs, dayGap, ci, co, propCo, propHrs, needsReview, reason });
  }

  const auto = plans.filter((p) => !p.needsReview);
  const review = plans.filter((p) => p.needsReview);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outPath = path.join(__dirname, `repair-checkout-date-${APPLY ? "APPLIED" : "DRYRUN"}-${stamp}.csv`);
  const header = ["attendance_id", "emp", "checkin_PKT", "current_checkOut_PKT", "current_hrs", "day_gap", "proposed_checkOut_PKT", "proposed_hrs", "needs_review", "review_reason"];
  const lines = [header.map(csvCell).join(",")];
  for (const p of plans) {
    lines.push([p.id, p.emp, pktStamp(p.ci), pktStamp(p.co), p.curHrs.toFixed(1), p.dayGap, pktStamp(p.propCo), p.propHrs.toFixed(1), p.needsReview ? "YES" : "", p.reason].map(csvCell).join(","));
  }
  fs.writeFileSync(outPath, lines.join("\r\n") + "\r\n");

  console.log(`[repairCheckoutDate] scanned ${rows.length} rows with >24h span.`);
  console.log(`[repairCheckoutDate] auto-fixable (gap=1, 4-14h): ${auto.length}; needs-review: ${review.length}.`);
  console.log(`[repairCheckoutDate] CSV: ${outPath}`);

  if (!APPLY) { console.log("[repairCheckoutDate] DRY RUN — no changes written. Re-run with --apply --allow-remote to apply (auto-fixable only)."); await prisma.$disconnect(); return; }

  let applied = 0, skipped = 0;
  for (const p of plans) {
    if (p.needsReview) { skipped++; continue; }
    const row: any = await prisma.attendance.findUnique({ where: { id: p.id }, select: { checkIn: true, checkOut: true } });
    if (!row || !row.checkIn || !row.checkOut) { skipped++; continue; }
    // Only act if still in the buggy shape (check-out unchanged and still > 24h).
    const stillBad = (new Date(row.checkOut).getTime() - new Date(row.checkIn).getTime()) / 3_600_000 > 24 && new Date(row.checkOut).getTime() === p.co.getTime();
    if (!stillBad) { skipped++; continue; }
    await prisma.attendance.update({ where: { id: p.id }, data: { checkOut: p.propCo } });
    applied++;
  }
  console.log(`[repairCheckoutDate] APPLIED ${applied} rows, skipped ${skipped} (needs-review / already changed).`);
  await prisma.$disconnect();
}

runAsSystem(() => main()).catch(async (e) => { console.error("[repairCheckoutDate] error", e); await prisma.$disconnect(); process.exit(1); });
