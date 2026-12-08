/**
 * One-time repair for punch times wiped by the half-day / status re-mark bug (checkIn/checkOut set to
 * null by a status-only write). Restores each lost punch from the AuditLog history.
 *
 * Rules (per spec):
 *   - A row is a candidate when its checkIn (or checkOut) is NULL now AND the AuditLog shows that field
 *     was overwritten from a non-null value to null at some point (the bug's signature).
 *   - Restore value = the row's real punch from history: the EARLIEST non-null checkIn and the LATEST
 *     non-null checkOut ever seen in the AuditLog for that row (handles a row that had two punches,
 *     e.g. 07:47 then 13:17 — both are shown; earliest in / latest out is used).
 *   - Only restore a field that is NULL now. Never overwrite a time someone set after the loss.
 *
 * Dry run by default (writes a CSV, changes nothing). Apply with:  --apply --allow-remote
 *   npx ts-node repairHalfDayPunches.ts                 (dry run, local)
 *   npx ts-node repairHalfDayPunches.ts --allow-remote  (dry run, prod)  <-- what the deploy runs
 *   npx ts-node repairHalfDayPunches.ts --apply --allow-remote  (APPLIES, prod — only on request)
 */
import fs from "fs";
import path from "path";
import { formatInTimeZone } from "date-fns-tz";
import prisma from "./src/core/models/base.model";
import { runAsSystem } from "./src/core/context/requestContext";
import { getPakistanHourMinute } from "./src/modules/AMS/Attendance/helper/cronTime";

const PKT = "Asia/Karachi";
// A candidate punch value only qualifies for auto-restore when it falls on the attendance row's OWN
// Pakistan day AND within normal working hours (06:00–22:00 PKT). This filters out the bogus
// timestamps the bug left behind (next-day re-marks, 23:55 absent-cron instants, 00:xx night values).
const WORK_START_MIN = 6 * 60;   // 06:00 PKT
const WORK_END_MIN = 22 * 60;    // 22:00 PKT (inclusive)
function pktDay(d: Date): string { return formatInTimeZone(d, PKT, "yyyy-MM-dd"); }
function pktMinuteOfDay(d: Date): number { const { hour, minute } = getPakistanHourMinute(d); return hour * 60 + minute; }
function qualifies(value: string, rowDay: string): boolean {
  const d = new Date(value);
  if (isNaN(d.getTime())) return false;
  if (pktDay(d) !== rowDay) return false;
  const m = pktMinuteOfDay(d);
  return m >= WORK_START_MIN && m <= WORK_END_MIN;
}

const DB = process.env.DATABASE_URL || "";
const host = (() => { try { return DB.split("://")[1].split("@").pop()!.split("/")[0].split(":")[0]; } catch { return ""; } })();
if (!["localhost", "127.0.0.1", "[::1]"].includes(host) && !process.argv.includes("--allow-remote")) {
  console.error(`[repairHalfDayPunches] REFUSING — DATABASE_URL host "${host}" is not local. Re-run with --allow-remote for prod.`); process.exit(2);
}
const APPLY = process.argv.includes("--apply");

type Plan = {
  attendanceId: string; emp: string; day: string; field: "checkIn" | "checkOut";
  current: string | null; proposed: string; sourceAuditId: string; qualifying: string[]; allValues: string[];
};
type Manual = {
  attendanceId: string; emp: string; day: string; field: "checkIn" | "checkOut"; allValues: string[]; reason: string;
};

function csvCell(v: any): string { return `"${String(v ?? "").replace(/"/g, '""')}"`; }

async function main() {
  // Candidate rows: a punch is null now and the AuditLog proves it was overwritten from non-null.
  const candidates: any[] = await prisma.$queryRawUnsafe(`
    SELECT a.id, e.code AS emp, a.date AS rowdate, a."checkIn" AS ci, a."checkOut" AS co
    FROM "Attendance" a JOIN "Employee" e ON e.id = a."employeeId"
    WHERE a."isDeleted" IS NULL AND (a."checkIn" IS NULL OR a."checkOut" IS NULL)
      AND EXISTS (
        SELECT 1 FROM "AuditLog" l WHERE l.entity='Attendance' AND l."entityId"=a.id
          AND ((l.changes->'checkIn'->>'before' IS NOT NULL AND l.changes->'checkIn'->>'after' IS NULL)
            OR (l.changes->'checkOut'->>'before' IS NOT NULL AND l.changes->'checkOut'->>'after' IS NULL))
      )
    ORDER BY a.date DESC
  `);

  const plans: Plan[] = [];
  const manual: Manual[] = [];
  for (const c of candidates) {
    const rowDay = pktDay(new Date(c.rowdate)); // the attendance row's OWN Pakistan day
    const audits: any[] = await prisma.$queryRawUnsafe(`
      SELECT id, "createdAt",
             changes->'checkIn'->>'before'  AS ci_b, changes->'checkIn'->>'after'  AS ci_a,
             changes->'checkOut'->>'before' AS co_b, changes->'checkOut'->>'after' AS co_a
      FROM "AuditLog" WHERE entity='Attendance' AND "entityId"='${c.id}'
      ORDER BY "createdAt" ASC
    `);

    // Collect every non-null value ever recorded for each field, with the earliest audit row id that
    // carried it (as the "source").
    const collect = (keys: [string, string]) => {
      const seen = new Map<string, string>(); // value -> source audit id (first occurrence)
      for (const a of audits) {
        for (const k of keys) {
          const v = a[k];
          if (v && !seen.has(v)) seen.set(v, a.id);
        }
      }
      return seen;
    };

    // field "checkIn" uses the EARLIEST qualifying value; "checkOut" the LATEST. A value qualifies only
    // when it is on the row's own Pakistan day and within 06:00–22:00 PKT. If nothing qualifies, the
    // field goes to the manual-review CSV (never guessed).
    const plan = (field: "checkIn" | "checkOut", keys: [string, string], pick: "earliest" | "latest") => {
      const seen = collect(keys);
      const all = [...seen.keys()].sort(); // ISO sorts chronologically
      const ok = all.filter((v) => qualifies(v, rowDay)).sort();
      if (ok.length) {
        const proposed = pick === "earliest" ? ok[0] : ok[ok.length - 1];
        plans.push({ attendanceId: c.id, emp: c.emp, day: rowDay, field, current: null, proposed, sourceAuditId: seen.get(proposed)!, qualifying: ok, allValues: all });
      } else {
        manual.push({ attendanceId: c.id, emp: c.emp, day: rowDay, field, allValues: all, reason: all.length ? "no audit value on the row's Pakistan day within 06:00–22:00" : "no non-null value in audit history" });
      }
    };

    // Only repair a field that THIS row actually lost — the audit shows it going from a non-null value
    // to null. A field that was simply never set (e.g. a half-day with only a check-in and no checkout)
    // never lost anything, so it is not a candidate and is not flagged for manual review.
    const ciWiped = audits.some((a) => a.ci_b !== null && a.ci_a === null);
    const coWiped = audits.some((a) => a.co_b !== null && a.co_a === null);
    if (c.ci === null && ciWiped) plan("checkIn", ["ci_b", "ci_a"], "earliest");
    if (c.co === null && coWiped) plan("checkOut", ["co_b", "co_a"], "latest");
  }

  // Write the restore CSV + a separate manual-review CSV.
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outPath = path.join(__dirname, `repair-halfday-punches-${APPLY ? "APPLIED" : "DRYRUN"}-${stamp}.csv`);
  const header = ["emp_code", "date", "field", "current", "proposed", "source_audit_id", "qualifying_values", "all_values_seen"];
  const lines = [header.map(csvCell).join(",")];
  for (const p of plans) {
    lines.push([p.emp, p.day, p.field, p.current, p.proposed, p.sourceAuditId, p.qualifying.join(" | "), p.allValues.join(" | ")].map(csvCell).join(","));
  }
  fs.writeFileSync(outPath, lines.join("\r\n") + "\r\n");

  const manualPath = path.join(__dirname, `repair-halfday-punches-MANUAL-REVIEW-${stamp}.csv`);
  const mHeader = ["emp_code", "date", "field", "current", "reason", "all_values_seen"];
  const mLines = [mHeader.map(csvCell).join(",")];
  for (const m of manual) {
    mLines.push([m.emp, m.day, m.field, "", m.reason, m.allValues.join(" | ")].map(csvCell).join(","));
  }
  fs.writeFileSync(manualPath, mLines.join("\r\n") + "\r\n");

  const multi = plans.filter((p) => p.qualifying.length > 1);
  console.log(`[repairHalfDayPunches] candidates: ${candidates.length} rows.`);
  console.log(`[repairHalfDayPunches] AUTO-RESTORE fields: ${plans.length} (checkIn=${plans.filter(p=>p.field==="checkIn").length}, checkOut=${plans.filter(p=>p.field==="checkOut").length}).`);
  console.log(`[repairHalfDayPunches] MANUAL REVIEW fields: ${manual.length} (checkIn=${manual.filter(m=>m.field==="checkIn").length}, checkOut=${manual.filter(m=>m.field==="checkOut").length}).`);
  console.log(`[repairHalfDayPunches] auto-restore fields with MORE THAN ONE qualifying punch: ${multi.length}`);
  for (const p of multi.slice(0, 40)) console.log(`   ${p.emp} ${p.day} ${p.field}: using ${p.field === "checkIn" ? "earliest" : "latest"} ${p.proposed}  (qualifying: ${p.qualifying.join(" | ")}; all: ${p.allValues.join(" | ")})`);
  console.log(`[repairHalfDayPunches] restore CSV:       ${outPath}`);
  console.log(`[repairHalfDayPunches] manual-review CSV:  ${manualPath}`);

  if (!APPLY) { console.log("[repairHalfDayPunches] DRY RUN — no changes written. Re-run with --apply --allow-remote to apply."); await prisma.$disconnect(); return; }

  let applied = 0, skipped = 0;
  for (const p of plans) {
    // Re-check the field is STILL null (never overwrite a value set after the loss).
    const row: any = await prisma.attendance.findUnique({ where: { id: p.attendanceId }, select: { checkIn: true, checkOut: true } });
    if (!row) { skipped++; continue; }
    if ((p.field === "checkIn" && row.checkIn !== null) || (p.field === "checkOut" && row.checkOut !== null)) { skipped++; continue; }
    await prisma.attendance.update({ where: { id: p.attendanceId }, data: { [p.field]: new Date(p.proposed) } as any });
    applied++;
  }
  console.log(`[repairHalfDayPunches] APPLIED ${applied} field restores, skipped ${skipped} (already set / gone).`);
  await prisma.$disconnect();
}

runAsSystem(() => main()).catch(async (e) => { console.error("[repairHalfDayPunches] error", e); await prisma.$disconnect(); process.exit(1); });
