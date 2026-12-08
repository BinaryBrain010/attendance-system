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
import prisma from "./src/core/models/base.model";
import { runAsSystem } from "./src/core/context/requestContext";

const DB = process.env.DATABASE_URL || "";
const host = (() => { try { return DB.split("://")[1].split("@").pop()!.split("/")[0].split(":")[0]; } catch { return ""; } })();
if (!["localhost", "127.0.0.1", "[::1]"].includes(host) && !process.argv.includes("--allow-remote")) {
  console.error(`[repairHalfDayPunches] REFUSING — DATABASE_URL host "${host}" is not local. Re-run with --allow-remote for prod.`); process.exit(2);
}
const APPLY = process.argv.includes("--apply");

type Plan = {
  attendanceId: string; emp: string; day: string; field: "checkIn" | "checkOut";
  current: string | null; proposed: string; sourceAuditId: string; allValues: string[];
};

function csvCell(v: any): string { return `"${String(v ?? "").replace(/"/g, '""')}"`; }

async function main() {
  // Candidate rows: a punch is null now and the AuditLog proves it was overwritten from non-null.
  const candidates: any[] = await prisma.$queryRawUnsafe(`
    SELECT a.id, e.code AS emp, to_char(a.date,'YYYY-MM-DD') AS day, a."checkIn" AS ci, a."checkOut" AS co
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
  for (const c of candidates) {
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

    if (c.ci === null) {
      const seen = collect(["ci_b", "ci_a"]);
      const values = [...seen.keys()].sort(); // ISO sorts chronologically
      if (values.length) {
        const proposed = values[0]; // earliest check-in
        plans.push({ attendanceId: c.id, emp: c.emp, day: c.day, field: "checkIn", current: null, proposed, sourceAuditId: seen.get(proposed)!, allValues: values });
      }
    }
    if (c.co === null) {
      const seen = collect(["co_b", "co_a"]);
      const values = [...seen.keys()].sort();
      if (values.length) {
        const proposed = values[values.length - 1]; // latest check-out
        plans.push({ attendanceId: c.id, emp: c.emp, day: c.day, field: "checkOut", current: null, proposed, sourceAuditId: seen.get(proposed)!, allValues: values });
      }
    }
  }

  // Write CSV.
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outPath = path.join(__dirname, `repair-halfday-punches-${APPLY ? "APPLIED" : "DRYRUN"}-${stamp}.csv`);
  const header = ["emp_code", "date", "field", "current", "proposed", "source_audit_id", "all_values_seen"];
  const lines = [header.map(csvCell).join(",")];
  for (const p of plans) {
    lines.push([p.emp, p.day, p.field, p.current, p.proposed, p.sourceAuditId, p.allValues.join(" | ")].map(csvCell).join(","));
  }
  fs.writeFileSync(outPath, lines.join("\r\n") + "\r\n");

  const multi = plans.filter((p) => p.allValues.length > 1);
  console.log(`[repairHalfDayPunches] candidates: ${candidates.length} rows; restorable fields: ${plans.length} (checkIn=${plans.filter(p=>p.field==="checkIn").length}, checkOut=${plans.filter(p=>p.field==="checkOut").length}).`);
  console.log(`[repairHalfDayPunches] rows with MORE THAN ONE historical punch for a field: ${multi.length}`);
  for (const p of multi.slice(0, 40)) console.log(`   ${p.emp} ${p.day} ${p.field}: using ${p.field === "checkIn" ? "earliest" : "latest"} ${p.proposed}  (all: ${p.allValues.join(" | ")})`);
  console.log(`[repairHalfDayPunches] CSV written: ${outPath}`);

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
