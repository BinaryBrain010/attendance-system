/**
 * One-time cleanup for the "absent/holiday row shows a 23:55 PM check-in" bug (fixed in the create
 * branch: a non-worked status created without a check-in no longer defaults to the run time).
 *
 * Target: status HOLIDAYS or ABSENT, with a check-in whose PKT time-of-day is 23:50–23:59 (the 23:55
 * absent/holiday job's run time). Repair: null the check-in (these days were never worked).
 * All such rows are auto-fixable (no review).
 *
 * Dry run by default (writes a CSV, changes nothing).
 *   npx ts-node repairHolidayAbsentCheckin.ts                         (dry run, local)
 *   npx ts-node repairHolidayAbsentCheckin.ts --allow-remote          (dry run, prod)   <-- read-only
 *   npx ts-node repairHolidayAbsentCheckin.ts --apply --allow-remote  (APPLIES, prod — only on request)
 */
import fs from "fs";
import path from "path";
import { formatInTimeZone } from "date-fns-tz";
import prisma from "./src/core/models/base.model";
import { runAsSystem } from "./src/core/context/requestContext";

const PKT = "Asia/Karachi";
const APPLY = process.argv.includes("--apply");
const DB = process.env.DATABASE_URL || "";
const host = (() => { try { return DB.split("://")[1].split("@").pop()!.split("/")[0].split(":")[0]; } catch { return ""; } })();
if (!["localhost", "127.0.0.1", "[::1]"].includes(host) && !process.argv.includes("--allow-remote")) {
  console.error(`[repairHolidayAbsentCheckin] REFUSING — DATABASE_URL host "${host}" is not local. Re-run with --allow-remote for prod.`); process.exit(2);
}

const pktStamp = (d: Date | null) => (d ? formatInTimeZone(d, PKT, "yyyy-MM-dd HH:mm") : "");
const csvCell = (v: any) => `"${String(v ?? "").replace(/"/g, '""')}"`;

async function main() {
  const rows: any[] = await prisma.$queryRawUnsafe(`
    SELECT a.id, e.code AS emp, (e.name || ' ' || e.surname) AS fullname, a.status,
           a."checkIn" AS ci
    FROM "Attendance" a JOIN "Employee" e ON e.id = a."employeeId"
    WHERE a."isDeleted" IS NULL AND a.status IN ('HOLIDAYS','ABSENT') AND a."checkIn" IS NOT NULL
      AND (a."checkIn" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Karachi')::time BETWEEN '23:50' AND '23:59:59'
    ORDER BY a.status, a."checkIn"
  `);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outPath = path.join(__dirname, `repair-holiday-absent-checkin-${APPLY ? "APPLIED" : "DRYRUN"}-${stamp}.csv`);
  const header = ["attendance_id", "emp", "status", "current_checkIn_PKT", "proposed_checkIn"];
  const lines = [header.map(csvCell).join(",")];
  for (const r of rows) {
    lines.push([r.id, `${r.emp} ${r.fullname}`, r.status, pktStamp(new Date(r.ci)), "(null)"].map(csvCell).join(","));
  }
  fs.writeFileSync(outPath, lines.join("\r\n") + "\r\n");

  const byStatus: Record<string, number> = {};
  for (const r of rows) byStatus[r.status] = (byStatus[r.status] || 0) + 1;
  console.log(`[repairHolidayAbsentCheckin] matched ${rows.length} rows (${Object.entries(byStatus).map(([k, v]) => `${k}:${v}`).join(", ")}).`);
  console.log(`[repairHolidayAbsentCheckin] CSV: ${outPath}`);

  if (!APPLY) { console.log("[repairHolidayAbsentCheckin] DRY RUN — no changes written. Re-run with --apply --allow-remote to apply."); await prisma.$disconnect(); return; }

  let applied = 0, skipped = 0;
  for (const r of rows) {
    const row: any = await prisma.attendance.findUnique({ where: { id: r.id }, select: { status: true, checkIn: true } });
    if (!row || !row.checkIn || !["HOLIDAYS", "ABSENT"].includes(row.status)) { skipped++; continue; }
    const t = formatInTimeZone(new Date(row.checkIn), PKT, "HH:mm");
    if (t < "23:50") { skipped++; continue; } // changed since scan
    await prisma.attendance.update({ where: { id: r.id }, data: { checkIn: null } });
    applied++;
  }
  console.log(`[repairHolidayAbsentCheckin] APPLIED ${applied} rows (checkIn nulled), skipped ${skipped}.`);
  await prisma.$disconnect();
}

runAsSystem(() => main()).catch(async (e) => { console.error("[repairHolidayAbsentCheckin] error", e); await prisma.$disconnect(); process.exit(1); });
