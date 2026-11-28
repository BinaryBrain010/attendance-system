/**
 * Attendance approval-flow proof under RBAC_ENFORCE=on.
 *
 * Proves, against the running server with enforcement ON, that:
 *   - an Attendance-Manager-style persona (attendance.update.* but NOT attendance.update.direct.*)
 *     editing an attendance row CREATES a PENDING AttendanceRequest and leaves the row UNCHANGED;
 *   - the approvers (holders of attendance.request.approve.*) get an ATTENDANCE_REQUEST notification;
 *   - that persona CANNOT import (attendance.excelImport.* -> 403) and CANNOT self-approve (403);
 *   - an approver persona approving the request CHANGES the attendance row to the proposed values;
 *   - a persona that DOES hold attendance.update.direct.* edits directly (no request).
 *
 * This is the guard against the wildcard leak: attendance.update.direct.* / excelImport.* /
 * request.approve.* are explicit-only, so a broad attendance.* no longer implies them.
 *
 *   RBAC_ENFORCE=on  (server)   npx ts-node qa/attendanceApproval.ts   (results in qa/.attapprove-last.txt)
 * Self-cleaning (QA_ fixtures only).
 */
process.env.QA_KEEP_TEST_EMPLOYEES = "1";
import fs from "fs";
import prisma from "../src/core/models/base.model";
import { http, mintTokenFor } from "./lib";
import { purgeQaEmployees } from "./qaPurge";

const TAG = `QA_ATTAPPROVE_${Date.now()}`;
let pass = 0, fail = 0;
const lines: string[] = [];
function out(s: string) { console.log(s); lines.push(s); }
function check(label: string, ok: boolean, detail = "") { (ok ? pass++ : fail++); out(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  — ${detail}` : ""}`); }

async function mkPersona(suffix: string, feats: string[]): Promise<{ userId: string; token: string }> {
  const u = await prisma.user.create({ data: { username: `${TAG}.${suffix}@test.local`, password: "x", mustChangePassword: false } as any });
  await prisma.featurePermission.create({ data: { parentType: "User", parentId: u.id, permissions: { allowedFeatures: feats } as any, createdAt: new Date() } as any });
  return { userId: u.id, token: mintTokenFor(u.id, []) };
}

async function main() {
  try {
    const emp = await prisma.employee.create({ data: { name: "QAAttApprove", surname: "Emp", address: "QA", dob: new Date("1995-01-01"), joiningDate: new Date("2023-01-01"), bloodGroup: "O+", contactNo: "0300", designation: "Staff", department: "QA", martialStatus: "Single", company: "SOLARMAX", code: `${TAG}_EMP`, status: "ACTIVE" } as any });
    const att = await prisma.attendance.create({ data: { employeeId: emp.id, date: new Date(), status: "ABSENT" } as any });

    // Attendance-Manager-style editor: can reach the update route, but NOT direct/import/approve.
    const editor = await mkPersona("editor", ["login.admin.*", "attendance.read.*", "attendance.update.*"]);
    // Approver: holds the explicit approve leaf (+ unit bypass so it can act on any employee).
    const approver = await mkPersona("approver", ["login.admin.*", "attendance.read.*", "attendanceReq.read.*", "attendance.request.approve.*", "ams.viewAll.unit.*"]);
    // Direct editor: holds the explicit direct leaf -> edits immediately.
    const direct = await mkPersona("direct", ["login.admin.*", "attendance.read.*", "attendance.update.*", "attendance.update.direct.*"]);

    // Canary: enforcement must actually be ON (editor cannot list employees).
    const canary = await http("GET", "/employee/get?page=1&pageSize=5", { token: editor.token });
    if (canary.status !== 403) { check("SERVER IS ENFORCING (employee list 403 for editor)", false, `got ${canary.status} — is RBAC_ENFORCE=on? Aborting.`); return; }
    check("server is enforcing (canary 403)", true);

    out("\n-- editor without attendance.update.direct.* : edit -> request, row unchanged --");
    const editRes = await http("PUT", "/attendance/update", { token: editor.token, body: { id: att.id, data: { status: "PRESENT", checkIn: new Date().toISOString(), comment: "QA please correct to present" } } });
    check("editor edit -> 202 requiresApproval", editRes.status === 202 && editRes.json?.requiresApproval === true, `status ${editRes.status}`);
    const reqId: string = editRes.json?.requestId || "";
    const attAfterEdit: any = await prisma.attendance.findUnique({ where: { id: att.id } });
    check("attendance row UNCHANGED after edit (still ABSENT)", attAfterEdit?.status === "ABSENT", `status=${attAfterEdit?.status}`);
    const reqRow: any = reqId ? await prisma.attendanceRequest.findUnique({ where: { id: reqId } }) : null;
    check("PENDING AttendanceRequest created (proposedStatus PRESENT)", !!reqRow && reqRow.status === "PENDING" && reqRow.proposedStatus === "PRESENT", reqRow ? `status=${reqRow.status} proposed=${reqRow.proposedStatus}` : "no request row");

    out("\n-- approvers notified --");
    const notif = await prisma.notification.findFirst({ where: { userId: approver.userId, type: "ATTENDANCE_REQUEST" as any, entityId: reqId } });
    check("approver received ATTENDANCE_REQUEST notification", !!notif);

    out("\n-- editor cannot import, cannot self-approve --");
    const imp = await http("POST", "/attendance/import", { token: editor.token, body: {} });
    check("editor import -> 403 (attendance.excelImport.* not implied by attendance.*)", imp.status === 403, `status ${imp.status}`);
    const selfApprove = await http("POST", "/attendanceReq/updateStatus", { token: editor.token, body: { id: reqId, status: "APPROVED" } });
    check("editor self-approve -> 403 (attendance.request.approve.* not implied)", selfApprove.status === 403, `status ${selfApprove.status}`);
    const stillPending: any = await prisma.attendanceRequest.findUnique({ where: { id: reqId } });
    check("request still PENDING after blocked self-approve", stillPending?.status === "PENDING", `status=${stillPending?.status}`);

    out("\n-- approver approves -> attendance changes --");
    const appr = await http("POST", "/attendanceReq/updateStatus", { token: approver.token, body: { id: reqId, status: "APPROVED" } });
    check("approver approve -> 2xx", appr.status >= 200 && appr.status < 300, `status ${appr.status}`);
    const attFinal: any = await prisma.attendance.findUnique({ where: { id: att.id } });
    check("attendance row CHANGED to PRESENT after approval", attFinal?.status === "PRESENT", `status=${attFinal?.status}`);
    const reqFinal: any = await prisma.attendanceRequest.findUnique({ where: { id: reqId } });
    check("request now APPROVED", reqFinal?.status === "APPROVED", `status=${reqFinal?.status}`);

    out("\n-- persona WITH attendance.update.direct.* edits directly --");
    const att2 = await prisma.attendance.create({ data: { employeeId: emp.id, date: new Date(Date.now() - 86400000), status: "ABSENT" } as any });
    const beforeReqCount = await prisma.attendanceRequest.count({ where: { employeeId: emp.id } });
    const dres = await http("PUT", "/attendance/update", { token: direct.token, body: { id: att2.id, data: { status: "PRESENT", checkIn: new Date().toISOString(), comment: "QA direct edit" } } });
    check("direct persona edit -> 200 direct (no approval)", dres.status === 200 && !dres.json?.requiresApproval, `status ${dres.status}`);
    const att2After: any = await prisma.attendance.findUnique({ where: { id: att2.id } });
    check("direct persona: attendance changed immediately", att2After?.status === "PRESENT", `status=${att2After?.status}`);
    const afterReqCount = await prisma.attendanceRequest.count({ where: { employeeId: emp.id } });
    check("direct persona: no new request created", afterReqCount === beforeReqCount, `before=${beforeReqCount} after=${afterReqCount}`);
  } finally {
    const tagUsers = await prisma.user.findMany({ where: { username: { startsWith: TAG } }, select: { id: true } }).catch(() => [] as any[]);
    const ids = tagUsers.map((u) => u.id);
    if (ids.length) {
      await prisma.notification.deleteMany({ where: { userId: { in: ids } } }).catch(() => {});
      await prisma.featurePermission.deleteMany({ where: { parentType: "User", parentId: { in: ids } } }).catch(() => {});
      await prisma.user.deleteMany({ where: { id: { in: ids } } }).catch(() => {});
    }
    // Remove the QA employee's attendance + requests, then the employee.
    const emps = await prisma.employee.findMany({ where: { code: { startsWith: TAG } }, select: { id: true } }).catch(() => [] as any[]);
    const empIds = emps.map((e) => e.id);
    if (empIds.length) {
      await prisma.attendanceRequest.deleteMany({ where: { employeeId: { in: empIds } } }).catch(() => {});
      await prisma.attendance.deleteMany({ where: { employeeId: { in: empIds } } }).catch(() => {});
    }
    await purgeQaEmployees(prisma, "QA_ATTAPPROVE_").catch(() => {});
  }

  out(`\n[attendanceApproval] ${pass} passed, ${fail} failed`);
  try { fs.writeFileSync("qa/.attapprove-last.txt", lines.join("\n") + "\n"); } catch { /* ignore */ }
  await prisma.$disconnect();
  process.exitCode = fail === 0 ? 0 : 1;
}
main().catch(async (e) => { out(`ERROR ${e?.stack || e?.message || e}`); try { fs.writeFileSync("qa/.attapprove-last.txt", lines.join("\n") + "\nERROR\n"); } catch { /* ignore */ } await prisma.$disconnect(); process.exitCode = 1; });
