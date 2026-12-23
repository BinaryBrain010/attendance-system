/**
 * Face-scan Entry/Exit mode + MISSING_CHECKIN + missed-morning guard, under RBAC_ENFORCE=on.
 * Proves the A+B fix:
 *   - ENTRY then EXIT keeps the morning check-in and sets the real check-out (for PRESENT/LATE/HALF_DAY);
 *   - an EXIT scan with NO row for the day creates checkOut-only + status MISSING_CHECKIN (never a check-in);
 *   - a no-mode FIRST tap within 2h of shift end (day shift) is treated as a missed check-out (MISSING_CHECKIN);
 *   - a night-shift worker's normal evening arrival (no mode) is still a check-in (NOT MISSING_CHECKIN).
 *
 *   RBAC_ENFORCE=on  (server)   npx ts-node qa/faceMode.ts   (results in qa/.facemode-last.txt)
 * Self-cleaning (QA_ fixtures only).
 */
import fs from "fs";
import prisma from "../src/core/models/base.model";
import { http, mintTokenFor } from "./lib";
import { getStartOfDayPakistan } from "../src/modules/AMS/Attendance/helper/cronTime";

const TAG = `QA_FACEMODE_${Date.now()}`;
let pass = 0, fail = 0;
const lines: string[] = [];
function out(s: string) { console.log(s); lines.push(s); }
function check(label: string, ok: boolean, detail = "") { (ok ? pass++ : fail++); out(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  — ${detail}` : ""}`); }

const DAY = "2026-11-20";
const rowDate = getStartOfDayPakistan(new Date("2026-11-20T07:00:00.000Z")); // inside the PKT day window
const IN_1000 = "2026-11-20T05:00:00.000Z";  // 10:00 PKT
const OUT_1806 = "2026-11-20T13:06:00.000Z"; // 18:06 PKT
const NIGHT_IN = "2026-11-20T17:00:00.000Z"; // 22:00 PKT

// Shift time-of-day anchors (date part irrelevant; the helper reads wall-clock in Asia/Karachi).
const T = (utc: string) => new Date(`2000-01-01T${utc}:00.000Z`);

async function mkPersona(suffix: string, feats: string[]): Promise<{ userId: string; token: string }> {
  const u = await prisma.user.create({ data: { username: `${TAG}.${suffix}@test.local`, password: "x", mustChangePassword: false } as any });
  await prisma.featurePermission.create({ data: { parentType: "User", parentId: u.id, permissions: { allowedFeatures: feats } as any, createdAt: new Date() } as any });
  return { userId: u.id, token: mintTokenFor(u.id, []) };
}

async function mkEmployee(suffix: string): Promise<string> {
  const e = await prisma.employee.create({ data: { name: `QAFace${suffix}`, surname: "Emp", address: "QA", dob: new Date("1995-01-01"), joiningDate: new Date("2023-01-01"), bloodGroup: "O+", contactNo: "0300", designation: "Staff", department: "QA", martialStatus: "Single", company: "SOLARMAX", code: `${TAG}_${suffix}`, status: "ACTIVE" } as any });
  return e.id;
}

async function assignShift(employeeId: string, shiftId: string) {
  await prisma.shiftAssignment.create({ data: { employeeId, shiftId, startDate: new Date("2023-01-01"), endDate: null } as any });
}

async function row(employeeId: string): Promise<{ ci: string | null; co: string | null; status: string } | null> {
  const r: any = await prisma.attendance.findFirst({ where: { employeeId, isDeleted: null }, select: { checkIn: true, checkOut: true, status: true } });
  if (!r) return null;
  return { ci: r.checkIn ? new Date(r.checkIn).toISOString() : null, co: r.checkOut ? new Date(r.checkOut).toISOString() : null, status: r.status };
}

async function main() {
  const empIds: string[] = [];
  let dayShiftId = "", nightShiftId = "";
  try {
    const dayShift = await prisma.shift.create({ data: { name: `${TAG}_DAY`, startTime: T("05:00"), endTime: T("13:00") } as any });   // 10:00–18:00 PKT
    const nightShift = await prisma.shift.create({ data: { name: `${TAG}_NIGHT`, startTime: T("17:00"), endTime: T("01:00") } as any }); // 22:00–06:00 PKT
    dayShiftId = dayShift.id; nightShiftId = nightShift.id;

    const editor = await mkPersona("editor", ["login.admin.*", "attendance.read.*", "attendance.markAttendance.*", "ams.viewAll.unit.*"]);

    // Canary: enforcement ON.
    const noperm = await mkPersona("noperm", ["login.admin.*"]);
    const canary = await http("GET", "/employee/get?page=1&pageSize=5", { token: noperm.token });
    if (canary.status !== 403) { check("SERVER IS ENFORCING (canary 403)", false, `got ${canary.status} — is RBAC_ENFORCE=on? Aborting.`); return; }
    check("server is enforcing (canary 403)", true);

    const mark = (employeeId: string, body: any) => http("POST", "/attendance/markAttendance", { token: editor.token, body: { employeeId, date: DAY, location: "", comment: "Face recognition", ...body } });

    // 1) ENTRY then EXIT (happy path) keeps morning check-in, sets real check-out.
    out("\n-- ENTRY 10:00 then EXIT 18:06 (keeps checkIn, sets checkOut) --");
    const empA = await mkEmployee("A"); empIds.push(empA); await assignShift(empA, dayShiftId);
    const e1 = await mark(empA, { status: "PRESENT", checkIn: IN_1000, mode: "ENTRY" });
    check("ENTRY -> 2xx", e1.status >= 200 && e1.status < 300, `status ${e1.status}`);
    const x1 = await mark(empA, { status: "PRESENT", checkIn: OUT_1806, mode: "EXIT" });
    check("EXIT -> 2xx", x1.status >= 200 && x1.status < 300, `status ${x1.status}`);
    let r = await row(empA);
    check("ENTRY/EXIT: checkIn stays 10:00", r?.ci === IN_1000, `ci=${r?.ci}`);
    check("ENTRY/EXIT: checkOut is 18:06", r?.co === OUT_1806, `co=${r?.co}`);

    // 2) HALF_DAY row + EXIT keeps checkIn, sets checkOut.
    out("\n-- HALF_DAY (checkIn 10:00) then EXIT 18:06 --");
    const empHD = await mkEmployee("HD"); empIds.push(empHD); await assignShift(empHD, dayShiftId);
    await prisma.attendance.create({ data: { employeeId: empHD, date: rowDate, status: "HALF_DAY", checkIn: new Date(IN_1000) } as any });
    const x2 = await mark(empHD, { status: "PRESENT", checkIn: OUT_1806, mode: "EXIT" });
    check("HALF_DAY EXIT -> 2xx", x2.status >= 200 && x2.status < 300, `status ${x2.status}`);
    r = await row(empHD);
    check("HALF_DAY: checkIn stays 10:00", r?.ci === IN_1000, `ci=${r?.ci}`);
    check("HALF_DAY: checkOut is 18:06", r?.co === OUT_1806, `co=${r?.co}`);

    // 3) LATE row + EXIT keeps checkIn, sets checkOut.
    out("\n-- LATE (checkIn 10:00) then EXIT 18:06 --");
    const empLate = await mkEmployee("LATE"); empIds.push(empLate); await assignShift(empLate, dayShiftId);
    await prisma.attendance.create({ data: { employeeId: empLate, date: rowDate, status: "LATE", checkIn: new Date(IN_1000) } as any });
    const x3 = await mark(empLate, { status: "PRESENT", checkIn: OUT_1806, mode: "EXIT" });
    check("LATE EXIT -> 2xx", x3.status >= 200 && x3.status < 300, `status ${x3.status}`);
    r = await row(empLate);
    check("LATE: checkIn stays 10:00", r?.ci === IN_1000, `ci=${r?.ci}`);
    check("LATE: checkOut is 18:06", r?.co === OUT_1806, `co=${r?.co}`);

    // 4) EXIT with NO row -> MISSING_CHECKIN (checkOut only, no check-in).
    out("\n-- EXIT with no row for the day -> MISSING_CHECKIN --");
    const empExit = await mkEmployee("EXIT"); empIds.push(empExit); await assignShift(empExit, dayShiftId);
    const x4 = await mark(empExit, { status: "PRESENT", checkIn: OUT_1806, mode: "EXIT" });
    check("EXIT-no-row -> 2xx", x4.status >= 200 && x4.status < 300, `status ${x4.status}`);
    r = await row(empExit);
    check("EXIT-no-row: status MISSING_CHECKIN", r?.status === "MISSING_CHECKIN", `status=${r?.status}`);
    check("EXIT-no-row: checkIn empty", r?.ci === null, `ci=${r?.ci}`);
    check("EXIT-no-row: checkOut is 18:06", r?.co === OUT_1806, `co=${r?.co}`);

    // 5) Missed morning: no mode, first tap after (shiftEnd - 2h) on a day shift -> MISSING_CHECKIN.
    out("\n-- no-mode first tap 18:06 (day shift) -> MISSING_CHECKIN (guard) --");
    const empMiss = await mkEmployee("MISS"); empIds.push(empMiss); await assignShift(empMiss, dayShiftId);
    const x5 = await mark(empMiss, { status: "PRESENT", checkIn: OUT_1806 }); // no mode
    check("no-mode late tap -> 2xx", x5.status >= 200 && x5.status < 300, `status ${x5.status}`);
    r = await row(empMiss);
    check("guard: status MISSING_CHECKIN", r?.status === "MISSING_CHECKIN", `status=${r?.status}`);
    check("guard: checkIn empty", r?.ci === null, `ci=${r?.ci}`);
    check("guard: checkOut is 18:06", r?.co === OUT_1806, `co=${r?.co}`);

    // 6) Night shift: normal evening arrival (no mode) is a CHECK-IN, not MISSING_CHECKIN.
    out("\n-- night shift 22:00 arrival (no mode) -> check-in, NOT MISSING_CHECKIN --");
    const empNight = await mkEmployee("NIGHT"); empIds.push(empNight); await assignShift(empNight, nightShiftId);
    const x6 = await mark(empNight, { status: "PRESENT", checkIn: NIGHT_IN }); // no mode
    check("night arrival -> 2xx", x6.status >= 200 && x6.status < 300, `status ${x6.status}`);
    r = await row(empNight);
    check("night: not MISSING_CHECKIN", r?.status !== "MISSING_CHECKIN", `status=${r?.status}`);
    check("night: checkIn recorded at 22:00", r?.ci === NIGHT_IN, `ci=${r?.ci}`);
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
      await prisma.shiftAssignment.deleteMany({ where: { employeeId: empId } }).catch(() => {});
      await prisma.employee.deleteMany({ where: { id: empId } }).catch(() => {});
    }
    await prisma.shift.deleteMany({ where: { name: { startsWith: TAG } } }).catch(() => {});
  }

  out(`\n[faceMode] ${pass} passed, ${fail} failed`);
  try { fs.writeFileSync("qa/.facemode-last.txt", lines.join("\n") + "\n"); } catch { /* ignore */ }
  await prisma.$disconnect();
  process.exitCode = fail === 0 ? 0 : 1;
}
main().catch(async (e) => { out(`ERROR ${e?.stack || e?.message || e}`); await prisma.$disconnect(); process.exitCode = 1; });
