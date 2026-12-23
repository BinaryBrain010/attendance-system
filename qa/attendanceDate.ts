/**
 * Attendance date-anchoring + hours-cap + non-worked-checkIn + present-counting, under RBAC_ENFORCE=on.
 * Proves the +24h / wrong-day fixes:
 *   - a direct edit that sends a check-out on the WRONG day (today / days later) is re-anchored to the
 *     ROW'S OWN PKT day (never > 24h); overnight (checkout time-of-day <= checkin) rolls to +1 day only;
 *   - the markAttendance checkout branch anchors a cross-day tap to the row's day;
 *   - a non-worked status created without a check-in (the 23:55 absent/holiday cron) gets checkIn=null;
 *   - computeWorkedHours caps at 24h ("Check times"); isPresentStatus counts LATE + HALF_DAY as present.
 *
 *   RBAC_ENFORCE=on  (server)   npx ts-node qa/attendanceDate.ts   (results in qa/.attendancedate-last.txt)
 * Self-cleaning (QA_ fixtures only).
 */
import fs from "fs";
import { formatInTimeZone } from "date-fns-tz";
import prisma from "../src/core/models/base.model";
import { http, mintTokenFor } from "./lib";
import { getStartOfDayPakistan } from "../src/modules/AMS/Attendance/helper/cronTime";
import { anchorTimeToPktDay, anchorCheckOutToRow, computeWorkedHours, formatWorkedHours, isPresentStatus } from "../src/modules/AMS/Attendance/helper/attendanceTime.helper";

const TAG = `QA_ATTDATE_${Date.now()}`;
const TZ = "Asia/Karachi";
let pass = 0, fail = 0;
const lines: string[] = [];
function out(s: string) { console.log(s); lines.push(s); }
function check(label: string, ok: boolean, detail = "") { (ok ? pass++ : fail++); out(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  — ${detail}` : ""}`); }

const pktDay = (d: Date | null) => (d ? formatInTimeZone(d, TZ, "yyyy-MM-dd") : "null");
const pktTime = (d: Date | null) => (d ? formatInTimeZone(d, TZ, "HH:mm") : "null");
const hrs = (ci: Date | null, co: Date | null) => (ci && co ? (co.getTime() - ci.getTime()) / 3_600_000 : NaN);

async function mkPersona(suffix: string, feats: string[]) {
  const u = await prisma.user.create({ data: { username: `${TAG}.${suffix}@test.local`, password: "x", mustChangePassword: false } as any });
  await prisma.featurePermission.create({ data: { parentType: "User", parentId: u.id, permissions: { allowedFeatures: feats } as any, createdAt: new Date() } as any });
  return { userId: u.id, token: mintTokenFor(u.id, []) };
}
async function mkEmployee(suffix: string) {
  const e = await prisma.employee.create({ data: { name: `QAAttDate${suffix}`, surname: "Emp", address: "QA", dob: new Date("1995-01-01"), joiningDate: new Date("2023-01-01"), bloodGroup: "O+", contactNo: "0300", designation: "Staff", department: "QA", martialStatus: "Single", company: "SOLARMAX", code: `${TAG}_${suffix}`, status: "ACTIVE" } as any });
  return e.id;
}
async function rowById(id: string) {
  const r: any = await prisma.attendance.findUnique({ where: { id }, select: { checkIn: true, checkOut: true, status: true } });
  return { ci: r?.checkIn ? new Date(r.checkIn) : null, co: r?.checkOut ? new Date(r.checkOut) : null, status: r?.status };
}
async function rowForEmp(empId: string) {
  const r: any = await prisma.attendance.findFirst({ where: { employeeId: empId, isDeleted: null }, select: { checkIn: true, checkOut: true, status: true } });
  return r ? { ci: r.checkIn ? new Date(r.checkIn) : null, co: r.checkOut ? new Date(r.checkOut) : null, status: r.status } : null;
}

async function main() {
  const empIds: string[] = [];
  try {
    // ---------- pure helper unit tests (no server) ----------
    out("-- helper: anchorTimeToPktDay / anchorCheckOutToRow --");
    const rowDate = getStartOfDayPakistan(new Date("2026-11-10T07:00:00Z")); // PKT day 2026-11-10
    const wrongDayTime = new Date("2026-11-25T13:00:00Z"); // 18:00 PKT on the 25th
    const anchored = anchorTimeToPktDay(rowDate, wrongDayTime, TZ);
    check("anchor keeps time-of-day 18:00", pktTime(anchored) === "18:00", pktTime(anchored));
    check("anchor moves to row day 11-10", pktDay(anchored) === "2026-11-10", pktDay(anchored));

    const ci = anchorTimeToPktDay(rowDate, new Date("2026-11-10T05:00:00Z"), TZ); // 10:00 PKT
    const coDay = anchorCheckOutToRow(rowDate, ci, new Date("2026-11-25T13:00:00Z"), TZ); // 18:00 → same day
    check("checkout same-day when after checkin", pktDay(coDay) === "2026-11-10" && Math.round(hrs(ci, coDay)) === 8, `${pktDay(coDay)} ${hrs(ci, coDay)}h`);
    const ciNight = anchorTimeToPktDay(rowDate, new Date("2026-11-10T17:00:00Z"), TZ); // 22:00 PKT
    const coNight = anchorCheckOutToRow(rowDate, ciNight, new Date("2026-11-25T21:00:00Z"), TZ); // 02:00 → overnight +1
    check("overnight checkout rolls to next day", pktDay(coNight) === "2026-11-11" && Math.round(hrs(ciNight, coNight)) === 4, `${pktDay(coNight)} ${hrs(ciNight, coNight)}h`);

    out("\n-- helper: computeWorkedHours cap + isPresentStatus --");
    check("8h valid", computeWorkedHours(new Date("2026-11-10T05:00:00Z"), new Date("2026-11-10T13:00:00Z")).valid === true);
    const over = computeWorkedHours(new Date("2026-11-10T05:00:00Z"), new Date("2026-11-11T13:00:00Z")); // 32h
    check("32h flagged overLimit", over.overLimit === true && over.valid === false, `over=${over.overLimit}`);
    check('formatWorkedHours over -> "Check times"', formatWorkedHours(new Date("2026-11-10T05:00:00Z"), new Date("2026-11-11T13:00:00Z")) === "Check times");
    check("isPresentStatus LATE & HALF_DAY true", isPresentStatus("LATE") && isPresentStatus("HALF_DAY") && isPresentStatus("PRESENT") && !isPresentStatus("ABSENT"));

    // ---------- server tests ----------
    const editor = await mkPersona("editor", ["login.admin.*", "attendance.read.*", "attendance.markAttendance.*", "attendance.update.*", "attendance.update.direct.*", "ams.viewAll.unit.*"]);
    const noperm = await mkPersona("noperm", ["login.admin.*"]);
    const canary = await http("GET", "/employee/get?page=1&pageSize=5", { token: noperm.token });
    if (canary.status !== 403) { check("SERVER IS ENFORCING (canary 403)", false, `got ${canary.status}`); return; }
    check("\nserver is enforcing (canary 403)", true);

    // 1) Direct edit sends check-out on the WRONG day -> anchored to the row's day.
    out("\n-- direct edit: wrong-day check-out -> anchored to row day (no +24h) --");
    const empEdit = await mkEmployee("EDIT"); empIds.push(empEdit);
    const att = await prisma.attendance.create({ data: { employeeId: empEdit, date: getStartOfDayPakistan(new Date("2026-11-10T07:00:00Z")), status: "LATE", checkIn: new Date("2026-11-10T05:00:00Z") } as any });
    const upd = await http("PUT", "/attendance/update", { token: editor.token, body: { id: att.id, data: { status: "LATE", checkOut: "2026-11-25T13:00:00.000Z" } } }); // 18:00 PKT, wrong day
    check("edit -> 200", upd.status === 200, `status ${upd.status}`);
    let r = await rowById(att.id);
    check("checkout anchored to 11-10", pktDay(r.co) === "2026-11-10", `co=${pktDay(r.co)} ${pktTime(r.co)}`);
    check("hours = 8 (not 32)", Math.round(hrs(r.ci, r.co)) === 8, `${hrs(r.ci, r.co)}h`);

    // 2) markAttendance checkout branch anchors a cross-day tap.
    out("\n-- checkout branch: cross-day EXIT tap -> anchored to row day --");
    const empTap = await mkEmployee("TAP"); empIds.push(empTap);
    await prisma.attendance.create({ data: { employeeId: empTap, date: getStartOfDayPakistan(new Date("2026-11-12T07:00:00Z")), status: "PRESENT", checkIn: new Date("2026-11-12T05:00:00Z") } as any });
    const exit = await http("POST", "/attendance/markAttendance", { token: editor.token, body: { employeeId: empTap, date: "2026-11-12", status: "PRESENT", checkIn: "2026-11-28T13:00:00.000Z", mode: "EXIT", comment: "Face recognition" } });
    check("exit tap -> 2xx", exit.status >= 200 && exit.status < 300, `status ${exit.status}`);
    r = (await rowForEmp(empTap))!;
    check("checkout anchored to 11-12 18:00", pktDay(r.co) === "2026-11-12" && pktTime(r.co) === "18:00", `co=${pktDay(r.co)} ${pktTime(r.co)}`);
    check("hours = 8 (not 24+)", Math.round(hrs(r.ci, r.co)) === 8, `${hrs(r.ci, r.co)}h`);

    // 3) Non-worked status created without a check-in -> checkIn stays null (23:55 cron bug).
    out("\n-- HOLIDAYS / ABSENT created w/o check-in -> checkIn null --");
    const empHol = await mkEmployee("HOL"); empIds.push(empHol);
    const hol = await http("POST", "/attendance/markAttendance", { token: editor.token, body: { employeeId: empHol, date: "2026-11-13", status: "HOLIDAYS" } });
    check("holiday mark -> 2xx", hol.status >= 200 && hol.status < 300, `status ${hol.status}`);
    r = (await rowForEmp(empHol))!;
    check("HOLIDAYS checkIn is null", r.ci === null, `ci=${pktTime(r.ci)}`);
    check("HOLIDAYS status kept", r.status === "HOLIDAYS", `status=${r.status}`);

    const empAbs = await mkEmployee("ABS"); empIds.push(empAbs);
    await http("POST", "/attendance/markAttendance", { token: editor.token, body: { employeeId: empAbs, date: "2026-11-13", status: "ABSENT" } });
    r = (await rowForEmp(empAbs))!;
    check("ABSENT checkIn is null", r.ci === null, `ci=${pktTime(r.ci)}`);

    // 4) A genuine presence mark without an explicit check-in still records one.
    out("\n-- PRESENT w/o explicit check-in still gets a check-in --");
    const empPres = await mkEmployee("PRES"); empIds.push(empPres);
    await http("POST", "/attendance/markAttendance", { token: editor.token, body: { employeeId: empPres, date: "2026-11-13", status: "PRESENT" } });
    r = (await rowForEmp(empPres))!;
    check("PRESENT checkIn recorded", r.ci !== null, `ci=${pktTime(r.ci)}`);
  } finally {
    const users = await prisma.user.findMany({ where: { username: { startsWith: TAG } }, select: { id: true } }).catch(() => [] as any[]);
    const uids = users.map((u) => u.id);
    if (uids.length) {
      await prisma.featurePermission.deleteMany({ where: { parentType: "User", parentId: { in: uids } } }).catch(() => {});
      await prisma.user.deleteMany({ where: { id: { in: uids } } }).catch(() => {});
    }
    for (const empId of empIds) {
      await prisma.attendanceRequest.deleteMany({ where: { employeeId: empId } }).catch(() => {});
      await prisma.attendance.deleteMany({ where: { employeeId: empId } }).catch(() => {});
      await prisma.employee.deleteMany({ where: { id: empId } }).catch(() => {});
    }
  }

  out(`\n[attendanceDate] ${pass} passed, ${fail} failed`);
  try { fs.writeFileSync("qa/.attendancedate-last.txt", lines.join("\n") + "\n"); } catch { /* ignore */ }
  await prisma.$disconnect();
  process.exitCode = fail === 0 ? 0 : 1;
}
main().catch(async (e) => { out(`ERROR ${e?.stack || e?.message || e}`); await prisma.$disconnect(); process.exitCode = 1; });
