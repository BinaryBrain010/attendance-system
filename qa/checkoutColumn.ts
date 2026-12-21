/**
 * Proof that a CHECK-OUT marked through the kiosk/app path lands in checkOut (never in checkIn),
 * under RBAC_ENFORCE=on. Covers the prod bug where a check-out tap overwrote the stored check-in:
 *   - normal day: check-in 09:00 then check-out 18:00 via /attendance/markAttendance
 *       -> checkIn stays 09:00, checkOut becomes 18:00;
 *   - check-out AFTER a HALF_DAY re-mark (row is HALF_DAY with an open check-in)
 *       -> the tap is recorded as checkOut, checkIn is preserved (was overwritten before the fix);
 *   - a re-tap on an already-closed day (status differs) never moves the stored punches.
 *
 * The kiosk/app always POSTs { status: PRESENT, checkIn: <tap time> } and no checkOut, relying on the
 * server to recognise the second tap as a check-out. This test replays exactly that payload.
 *
 *   RBAC_ENFORCE=on  (server)   npx ts-node qa/checkoutColumn.ts   (results in qa/.checkoutcolumn-last.txt)
 * Self-cleaning (QA_ fixtures only).
 */
import fs from "fs";
import prisma from "../src/core/models/base.model";
import { http, mintTokenFor } from "./lib";
import { getStartOfDayPakistan } from "../src/modules/AMS/Attendance/helper/cronTime";

const TAG = `QA_CHECKOUT_${Date.now()}`;
let pass = 0, fail = 0;
const lines: string[] = [];
function out(s: string) { console.log(s); lines.push(s); }
function check(label: string, ok: boolean, detail = "") { (ok ? pass++ : fail++); out(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  — ${detail}` : ""}`); }

const DAY = "2026-11-15";
const IN_0900 = "2026-11-15T04:00:00.000Z"; // 09:00 PKT (UTC+5)
const OUT_1800 = "2026-11-15T13:00:00.000Z"; // 18:00 PKT
const LATE_2000 = "2026-11-15T15:00:00.000Z"; // 20:00 PKT
const rowDate = new Date("2026-11-15T07:00:00.000Z"); // inside the PKT day window

async function mkPersona(suffix: string, feats: string[]): Promise<{ userId: string; token: string }> {
  const u = await prisma.user.create({ data: { username: `${TAG}.${suffix}@test.local`, password: "x", mustChangePassword: false } as any });
  await prisma.featurePermission.create({ data: { parentType: "User", parentId: u.id, permissions: { allowedFeatures: feats } as any, createdAt: new Date() } as any });
  return { userId: u.id, token: mintTokenFor(u.id, []) };
}

async function seedRow(empId: string, data: { status: string; checkIn: string | null; checkOut: string | null }): Promise<string> {
  // Remove any existing row for the day, then seed a fresh known state.
  await prisma.attendance.deleteMany({ where: { employeeId: empId } });
  const att = await prisma.attendance.create({
    data: {
      employeeId: empId,
      date: getStartOfDayPakistan(rowDate),
      status: data.status as any,
      checkIn: data.checkIn ? new Date(data.checkIn) : null,
      checkOut: data.checkOut ? new Date(data.checkOut) : null,
    } as any,
  });
  return att.id;
}
async function punches(empId: string): Promise<{ ci: string | null; co: string | null; status: string }> {
  const r: any = await prisma.attendance.findFirst({ where: { employeeId: empId, isDeleted: null }, select: { checkIn: true, checkOut: true, status: true } });
  return { ci: r?.checkIn ? new Date(r.checkIn).toISOString() : null, co: r?.checkOut ? new Date(r.checkOut).toISOString() : null, status: r?.status };
}

async function main() {
  let empId = "";
  try {
    const emp = await prisma.employee.create({ data: { name: "QACheckout", surname: "Emp", address: "QA", dob: new Date("1995-01-01"), joiningDate: new Date("2023-01-01"), bloodGroup: "O+", contactNo: "0300", designation: "Staff", department: "QA", martialStatus: "Single", company: "SOLARMAX", code: `${TAG}_EMP`, status: "ACTIVE" } as any });
    empId = emp.id;

    // Kiosk-equivalent actor: can mark attendance + unit bypass so it reaches this QA employee.
    const kiosk = await mkPersona("kiosk", ["login.admin.*", "attendance.read.*", "attendance.markAttendance.*", "ams.viewAll.unit.*"]);

    // Canary: enforcement ON (no-perm persona cannot list employees).
    const noperm = await mkPersona("noperm", ["login.admin.*"]);
    const canary = await http("GET", "/employee/get?page=1&pageSize=5", { token: noperm.token });
    if (canary.status !== 403) { check("SERVER IS ENFORCING (canary 403)", false, `got ${canary.status} — is RBAC_ENFORCE=on? Aborting.`); return; }
    check("server is enforcing (canary 403)", true);

    const markIn = (checkIn: string) => http("POST", "/attendance/markAttendance", { token: kiosk.token, body: { employeeId: empId, status: "PRESENT", date: DAY, checkIn } });

    out("\n-- normal day: check-in 09:00 then check-out 18:00 via the kiosk path --");
    await prisma.attendance.deleteMany({ where: { employeeId: empId } });
    const r1 = await markIn(IN_0900);
    check("check-in 09:00 -> 2xx", r1.status >= 200 && r1.status < 300, `status ${r1.status}`);
    let p = await punches(empId);
    check("after check-in: checkIn = 09:00", p.ci === IN_0900, `ci=${p.ci}`);
    check("after check-in: checkOut still empty", p.co === null, `co=${p.co}`);
    const r2 = await markIn(OUT_1800);
    check("check-out 18:00 -> 2xx", r2.status >= 200 && r2.status < 300, `status ${r2.status}`);
    p = await punches(empId);
    check("after check-out: checkIn STAYS 09:00 (not overwritten)", p.ci === IN_0900, `ci=${p.ci}`);
    check("after check-out: checkOut = 18:00", p.co === OUT_1800, `co=${p.co}`);

    out("\n-- check-out AFTER a HALF_DAY re-mark (the prod bug) --");
    await seedRow(empId, { status: "HALF_DAY", checkIn: IN_0900, checkOut: null });
    const r3 = await markIn(OUT_1800);
    check("HALF_DAY check-out -> 2xx", r3.status >= 200 && r3.status < 300, `status ${r3.status}`);
    p = await punches(empId);
    check("HALF_DAY check-out: checkIn STAYS 09:00 (was overwritten before fix)", p.ci === IN_0900, `ci=${p.ci}`);
    check("HALF_DAY check-out: checkOut = 18:00 (not empty)", p.co === OUT_1800, `co=${p.co}`);

    out("\n-- re-tap on an already-closed day never moves stored punches --");
    await seedRow(empId, { status: "HALF_DAY", checkIn: IN_0900, checkOut: OUT_1800 });
    const r4 = await markIn(LATE_2000);
    check("re-tap -> 2xx", r4.status >= 200 && r4.status < 300, `status ${r4.status}`);
    p = await punches(empId);
    check("re-tap: checkIn STAYS 09:00", p.ci === IN_0900, `ci=${p.ci}`);
    check("re-tap: checkOut STAYS 18:00", p.co === OUT_1800, `co=${p.co}`);
  } finally {
    const users = await prisma.user.findMany({ where: { username: { startsWith: TAG } }, select: { id: true } }).catch(() => [] as any[]);
    const uids = users.map((u) => u.id);
    if (uids.length) {
      await prisma.featurePermission.deleteMany({ where: { parentType: "User", parentId: { in: uids } } }).catch(() => {});
      await prisma.user.deleteMany({ where: { id: { in: uids } } }).catch(() => {});
    }
    if (empId) {
      await prisma.attendanceRequest.deleteMany({ where: { employeeId: empId } }).catch(() => {});
      await prisma.attendance.deleteMany({ where: { employeeId: empId } }).catch(() => {});
      await prisma.employee.deleteMany({ where: { id: empId } }).catch(() => {});
    }
  }

  out(`\n[checkoutColumn] ${pass} passed, ${fail} failed`);
  try { fs.writeFileSync("qa/.checkoutcolumn-last.txt", lines.join("\n") + "\n"); } catch { /* ignore */ }
  await prisma.$disconnect();
  process.exitCode = fail === 0 ? 0 : 1;
}
main().catch(async (e) => { out(`ERROR ${e?.stack || e?.message || e}`); await prisma.$disconnect(); process.exitCode = 1; });
