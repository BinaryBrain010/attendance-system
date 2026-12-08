/**
 * Proof that attendance punch times (checkIn/checkOut) are never wiped by a status change, under
 * RBAC_ENFORCE=on. Covers the half-day bug and the fix:
 *   - half-day re-mark (markAttendance HALF_DAY) keeps the existing punches;
 *   - ABSENT re-mark (what the nightly cron does) keeps the existing punches;
 *   - a direct edit (PUT /attendance/update) with null checkIn/checkOut PRESERVES the stored punches;
 *   - a direct edit may still CLEAR a time, but only with the explicit clearCheckIn/clearCheckOut flag.
 *
 *   RBAC_ENFORCE=on  (server)   npx ts-node qa/halfDayPunch.ts   (results in qa/.halfdaypunch-last.txt)
 * Self-cleaning (QA_ fixtures only).
 */
import fs from "fs";
import prisma from "../src/core/models/base.model";
import { http, mintTokenFor } from "./lib";
import { getStartOfDayPakistan } from "../src/modules/AMS/Attendance/helper/cronTime";

const TAG = `QA_HALFDAY_${Date.now()}`;
let pass = 0, fail = 0;
const lines: string[] = [];
function out(s: string) { console.log(s); lines.push(s); }
function check(label: string, ok: boolean, detail = "") { (ok ? pass++ : fail++); out(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  — ${detail}` : ""}`); }

const DAY = "2026-11-15";
const C1 = "2026-11-15T04:00:00.000Z"; // check-in
const O1 = "2026-11-15T12:00:00.000Z"; // check-out
const rowDate = new Date("2026-11-15T07:00:00.000Z"); // inside the PKT day window

async function mkPersona(suffix: string, feats: string[]): Promise<{ userId: string; token: string }> {
  const u = await prisma.user.create({ data: { username: `${TAG}.${suffix}@test.local`, password: "x", mustChangePassword: false } as any });
  await prisma.featurePermission.create({ data: { parentType: "User", parentId: u.id, permissions: { allowedFeatures: feats } as any, createdAt: new Date() } as any });
  return { userId: u.id, token: mintTokenFor(u.id, []) };
}

async function resetRow(id: string) {
  await prisma.attendance.update({ where: { id }, data: { status: "PRESENT", checkIn: new Date(C1), checkOut: new Date(O1) } as any });
}
async function punches(id: string): Promise<{ ci: string | null; co: string | null; status: string }> {
  const r: any = await prisma.attendance.findUnique({ where: { id }, select: { checkIn: true, checkOut: true, status: true } });
  return { ci: r?.checkIn ? new Date(r.checkIn).toISOString() : null, co: r?.checkOut ? new Date(r.checkOut).toISOString() : null, status: r?.status };
}

async function main() {
  let empId = "", attId = "";
  try {
    const emp = await prisma.employee.create({ data: { name: "QAHalfDay", surname: "Emp", address: "QA", dob: new Date("1995-01-01"), joiningDate: new Date("2023-01-01"), bloodGroup: "O+", contactNo: "0300", designation: "Staff", department: "QA", martialStatus: "Single", company: "SOLARMAX", code: `${TAG}_EMP`, status: "ACTIVE" } as any });
    empId = emp.id;
    const att = await prisma.attendance.create({ data: { employeeId: emp.id, date: getStartOfDayPakistan(rowDate), status: "PRESENT", checkIn: new Date(C1), checkOut: new Date(O1) } as any });
    attId = att.id;

    // Holds direct-edit + mark + unit bypass so it can act on this QA employee.
    const editor = await mkPersona("editor", ["login.admin.*", "attendance.read.*", "attendance.update.*", "attendance.update.direct.*", "attendance.markAttendance.*", "ams.viewAll.unit.*"]);

    // Canary: enforcement ON (no-perm persona cannot list employees).
    const noperm = await mkPersona("noperm", ["login.admin.*"]);
    const canary = await http("GET", "/employee/get?page=1&pageSize=5", { token: noperm.token });
    if (canary.status !== 403) { check("SERVER IS ENFORCING (canary 403)", false, `got ${canary.status} — is RBAC_ENFORCE=on? Aborting.`); return; }
    check("server is enforcing (canary 403)", true);

    out("\n-- half-day re-mark via markAttendance keeps punches --");
    await resetRow(attId);
    const hd = await http("POST", "/attendance/markAttendance", { token: editor.token, body: { employeeId: empId, status: "HALF_DAY", date: DAY } });
    check("markAttendance HALF_DAY -> 2xx", hd.status >= 200 && hd.status < 300, `status ${hd.status}`);
    let p = await punches(attId);
    check("HALF_DAY: checkIn preserved", p.ci === C1, `ci=${p.ci}`);
    check("HALF_DAY: checkOut preserved", p.co === O1, `co=${p.co}`);
    check("HALF_DAY: status applied", p.status === "HALF_DAY", `status=${p.status}`);

    out("\n-- ABSENT re-mark (nightly-cron behaviour) keeps punches --");
    await resetRow(attId);
    const ab = await http("POST", "/attendance/markAttendance", { token: editor.token, body: { employeeId: empId, status: "ABSENT", date: DAY } });
    check("markAttendance ABSENT -> 2xx", ab.status >= 200 && ab.status < 300, `status ${ab.status}`);
    p = await punches(attId);
    check("ABSENT: checkIn preserved (no longer cleared)", p.ci === C1, `ci=${p.ci}`);
    check("ABSENT: checkOut preserved (no longer cleared)", p.co === O1, `co=${p.co}`);
    check("ABSENT: status applied", p.status === "ABSENT", `status=${p.status}`);

    out("\n-- direct edit with null punches (the '(Leverage)' payload) PRESERVES punches --");
    await resetRow(attId);
    const nullEdit = await http("PUT", "/attendance/update", { token: editor.token, body: { id: attId, data: { status: "HALF_DAY", checkIn: null, checkOut: null, comment: "Face recognition (Leverage)" } } });
    check("direct update (null times) -> 200", nullEdit.status === 200, `status ${nullEdit.status}`);
    p = await punches(attId);
    check("null-times edit: checkIn preserved", p.ci === C1, `ci=${p.ci}`);
    check("null-times edit: checkOut preserved", p.co === O1, `co=${p.co}`);
    check("null-times edit: status applied", p.status === "HALF_DAY", `status=${p.status}`);

    out("\n-- explicit clear flag still works (direct edit may clear) --");
    await resetRow(attId);
    const clearEdit = await http("PUT", "/attendance/update", { token: editor.token, body: { id: attId, data: { status: "HALF_DAY", clearCheckIn: true } } });
    check("direct update (clearCheckIn) -> 200", clearEdit.status === 200, `status ${clearEdit.status}`);
    p = await punches(attId);
    check("clearCheckIn: checkIn cleared", p.ci === null, `ci=${p.ci}`);
    check("clearCheckIn: checkOut untouched", p.co === O1, `co=${p.co}`);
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

  out(`\n[halfDayPunch] ${pass} passed, ${fail} failed`);
  try { fs.writeFileSync("qa/.halfdaypunch-last.txt", lines.join("\n") + "\n"); } catch { /* ignore */ }
  await prisma.$disconnect();
  process.exitCode = fail === 0 ? 0 : 1;
}
main().catch(async (e) => { out(`ERROR ${e?.stack || e?.message || e}`); await prisma.$disconnect(); process.exitCode = 1; });
