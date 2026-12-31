/**
 * Saving attendance (LOCAL ONLY): every kind of save, two saves for one person at the same moment,
 * and the web's automatic second try after a save that had already gone through.
 *   QA_BASE_URL=http://localhost:3012 npx ts-node -T qa/attendanceSave.ts
 * SNAPSHOT=<file> writes what each kind of save returned, to compare two versions of the code.
 */
import fs from "fs";
process.env.AUDIT_LOG = "0";
import prisma from "../src/core/models/base.model";
import { http, IS_LOCAL, mintTokenFor } from "./lib";
import { purgeQaEmployees } from "./qaPurge";

if (!IS_LOCAL) process.exit(2);
const TAG = `QA_SAVE_${Date.now()}`;
const at = (hhmm: string, sec = 0, ms = 0) => { const d = new Date(`2026-11-16T${hhmm}:00.000+05:00`); d.setSeconds(sec, ms); return d.toISOString(); };
let pass = 0, fail = 0;
const check = (label: string, ok: boolean, detail: any = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail !== "" ? `  [${detail}]` : ""}`); };

async function main() {
  const shifts: string[] = [], userIds: string[] = [];
  let unitId = "", n = 0;
  const snap: Record<string, any> = {};
  try {
    const mkShift = async (name: string, a: string, b: string) => { const x = await prisma.shift.create({ data: { name: `${TAG} ${name}`, startTime: new Date(a), endTime: new Date(b) } as any }); shifts.push(x.id); return x.id; };
    const day = await mkShift("day", "2026-01-01T04:30:00Z", "2026-01-01T13:30:00Z"); // 09:30 to 18:30
    const night = await mkShift("night", "2026-01-01T17:00:00Z", "2026-01-01T01:00:00Z"); // 22:00 to 06:00
    unitId = (await prisma.unit.create({ data: { name: `${TAG} Unit`, type: "DEPARTMENT" } as any })).id;
    const person = async (shift: string | null = day, inUnit = true) => {
      const e = await prisma.employee.create({ data: { name: "QASave", surname: "Emp", address: "QA", dob: new Date("1995-01-01"), joiningDate: new Date("2023-01-01"), bloodGroup: "O+", contactNo: "0300", designation: "Staff", department: "QA", martialStatus: "Single", company: "SOLARMAX", code: `${TAG}_${n++}`, status: "ACTIVE" } as any });
      if (shift) await prisma.shiftAssignment.create({ data: { employeeId: e.id, shiftId: shift, startDate: new Date("2026-01-01T00:00:00Z") } as any });
      if (inUnit) await prisma.unitEmployee.create({ data: { employeeId: e.id, unitId } as any });
      return e.id;
    };
    const me = await person();
    const user = await prisma.user.create({ data: { username: `${TAG}@test.local`, password: "x", mustChangePassword: false, employeeId: me } as any });
    userIds.push(user.id);
    await prisma.featurePermission.create({ data: { parentType: "User", parentId: user.id, permissions: { allowedFeatures: ["login.admin.*", "attendance.read.*", "attendance.markAttendance.*"] } as any, createdAt: new Date() } as any });
    const token = mintTokenFor(user.id, [unitId]);
    const body = (employeeId: string, t: string | null, o: any = {}) => ({ employeeId, date: t ?? at("09:00"), status: "PRESENT", checkIn: t, checkOut: null, location: "", ...o });
    const send = (b: any) => http("POST", "/attendance/markAttendance", { token, body: b });
    const rows = (employeeId: string): Promise<any[]> => prisma.attendance.findMany({ where: { employeeId, isDeleted: null } }) as any;
    const show = (r: any) => (r ? { status: r.status, date: r.date, checkIn: r.checkIn, checkOut: r.checkOut, comment: r.comment, location: r.location, history: (r.previousUpdates || []).length } : null);

    // ---- every kind of save ----
    const kind = async (name: string, steps: any[], shift: string | null = day) => {
      const id = await person(shift), out: any[] = [];
      for (const s of steps) {
        const r = await send(body(id, s.t ?? null, s.o));
        const row: any = await prisma.attendance.findFirst({ where: { employeeId: id, isDeleted: null } });
        out.push({ code: r.status, message: r.json?.message, answer: show(r.json?.data?.data ?? r.json?.data), row: show(row) });
      }
      snap[name] = { steps: out, rows: (await rows(id)).length, leaves: await prisma.leaveRequest.count({ where: { employeeId: id } }) };
    };
    await Promise.all([
      kind("on time", [{ t: at("09:20") }]),
      kind("late", [{ t: at("10:20") }]),
      kind("half day by lateness", [{ t: at("14:00") }]),
      kind("first scan near the end of the shift", [{ t: at("17:30") }]),
      kind("exit scan with no entry, then a later one", [{ t: at("18:35"), o: { mode: "EXIT" } }, { t: at("18:55"), o: { mode: "EXIT" } }]),
      kind("entry scan, exit scan", [{ t: at("09:25"), o: { mode: "ENTRY" } }, { t: at("18:40"), o: { mode: "EXIT" } }]),
      kind("in, out", [{ t: at("09:25") }, { t: at("18:40") }]),
      kind("in, early out", [{ t: at("09:25") }, { t: at("17:00") }]),
      kind("in, out after an hour", [{ t: at("09:25") }, { t: at("10:25") }]),
      kind("in, out, later scan", [{ t: at("10:20") }, { t: at("18:40") }, { t: at("19:10") }]),
      kind("in, out, later exit scan", [{ t: at("09:20") }, { t: at("18:40") }, { t: at("19:10"), o: { mode: "EXIT" } }]),
      kind("absent, then in", [{ o: { status: "ABSENT" } }, { t: at("10:20") }]),
      kind("in, then marked half day", [{ t: at("09:25") }, { o: { status: "HALF_DAY", comment: "by hand" } }]),
      kind("in, then leave with request", [{ o: { status: "ABSENT" } }, { o: { status: "ON_LEAVE", createLeaveRequest: true, leaveType: "CASUAL", leaveReason: "QA" } }]),
      kind("leave with request", [{ o: { status: "ON_LEAVE", createLeaveRequest: true, leaveType: "SICK", leaveReason: "QA" } }]),
      kind("holiday", [{ o: { status: "HOLIDAYS" } }]),
      kind("no shift", [{ t: at("12:00") }], null),
      kind("night shift", [{ t: at("21:55") }], night),
      kind("comment and location", [{ t: at("09:25"), o: { comment: "Face recognition", location: "Gate" } }, { t: at("18:40"), o: { comment: "Out", location: "Yard" } }]),
      kind("day as text", [{ t: at("09:20"), o: { date: "2026-11-16" } }]),
    ]);
    const outsider = await person(day, false);
    const no = await send(body(outsider, at("09:20")));
    snap["outside my units"] = { code: no.status, message: no.json?.message, rows: (await rows(outsider)).length };
    if (process.env.SNAPSHOT) { fs.writeFileSync(process.env.SNAPSHOT, JSON.stringify(snap, null, 1)); console.log(`wrote ${Object.keys(snap).length} kinds of save`); }
    check("a person outside my units is refused", no.status === 403 && snap["outside my units"].rows === 0, no.status);

    // ---- two saves for one person at the same moment ----
    const twice = async (label: string, make: (id: string) => [any, any], want: (row: any) => boolean) => {
      const res = await Promise.all(Array.from({ length: 20 }, async () => {
        const id = await person(), [a, b] = make(id);
        const r = await Promise.all([send(a), send(b)]);
        return { codes: r.map((x) => x.status), rows: await rows(id) };
      }));
      check(`${label}: one row each`, res.every((r) => r.rows.length === 1), `${res.filter((r) => r.rows.length === 1).length} of 20`);
      check(`${label}: both answered as saved`, res.every((r) => r.codes.every((c) => c === 201)), `${res.filter((r) => r.codes.every((c) => c === 201)).length} of 20`);
      check(`${label}: the row is right`, res.every((r) => r.rows.length === 1 && want(r.rows[0])), `${res.filter((r) => r.rows.length === 1 && want(r.rows[0])).length} of 20`);
    };
    const isIn = (r: any) => r.checkIn && !r.checkOut && r.status === "PRESENT";
    await twice("same scan sent twice at once", (id) => [body(id, at("09:20", 5)), body(id, at("09:20", 5))], isIn);
    await twice("two devices, 3 seconds apart", (id) => [body(id, at("09:20", 5)), body(id, at("09:20", 8, 250))], isIn);
    await twice("two exit scans at once", (id) => [body(id, at("18:35"), { mode: "EXIT" }), body(id, at("18:35"), { mode: "EXIT" })], (r) => !r.checkIn && !!r.checkOut && r.status === "MISSING_CHECKIN" && !/missing.*missing/i.test(r.comment));

    // ---- the automatic second try after a save that had gone through ----
    const again = async (label: string, steps: any[], want: (r: any) => boolean) => {
      const id = await person();
      for (const s of steps) await send(body(id, s.t, s.o));
      const before = show((await rows(id))[0]);
      const last = steps[steps.length - 1], r = await send(body(id, last.t, last.o)), all = await rows(id), after = show(all[0]);
      check(`second try of ${label} changes nothing and says so`, r.status === 201 && r.json?.message === "Already marked a moment ago" && r.json?.data?.repeated === true && all.length === 1 && JSON.stringify(after) === JSON.stringify(before) && want(after), `${r.status}, ${after?.status}, in ${after?.checkIn ? "yes" : "no"}, out ${after?.checkOut ? "yes" : "no"}`);
    };
    await again("a check-in", [{ t: at("09:20") }], isIn);
    await again("a late check-in", [{ t: at("10:20") }], (r) => r.status === "LATE" && !r.checkOut);
    await again("a check-in with the entry button", [{ t: at("09:20"), o: { mode: "ENTRY" } }], isIn);
    await again("a check-out", [{ t: at("10:20") }, { t: at("18:40") }], (r) => r.status === "LATE" && !!r.checkOut);
    await again("a half day check-out", [{ t: at("09:20") }, { t: at("10:25") }], (r) => r.status === "HALF_DAY");
    await again("an exit scan", [{ t: at("09:20") }, { t: at("18:40"), o: { mode: "EXIT" } }], (r) => r.status === "PRESENT" && !!r.checkOut);
    await again("an exit scan with no entry", [{ t: at("18:35"), o: { mode: "EXIT" } }], (r) => r.status === "MISSING_CHECKIN");
    // ---- "Check out" in the phone apps: the stored check-in is sent back, without a checkOut field ----
    const now = Date.now(), pkt = new Date(now + 5 * 3600e3).toISOString().slice(0, 10), inAt = new Date(now - 5 * 3600e3 + 123).toISOString();
    const app = async (label: string, make: (id: string, row: any) => any) => {
      const id = await person(null);
      await send(body(id, inAt));
      const row = (await rows(id))[0], out = make(id, row), r = await send(out);
      const after = (await rows(id))[0], late = Math.abs(new Date(after.checkOut || 0).getTime() - Date.now());
      check(`${label}: checked out at the time of the tap`, r.status === 201 && !r.json?.data?.repeated && late < 15000 && String(after.checkIn) === String(row.checkIn), `${r.status}, in ${after.checkIn?.toISOString()}, out ${after.checkOut?.toISOString()}`);
      await send(out);
      check(`${label}: tapping again changes nothing`, String((await rows(id))[0].checkOut) === String(after.checkOut));
    };
    if (new Date(now + 5 * 3600e3).getUTCHours() >= 6) { // the check-in above must be on the same day
      await app("new app", (id, row) => ({ employeeId: id, date: pkt, status: "PRESENT", checkIn: row.checkIn }));
      await app("new app, late", (id, row) => ({ employeeId: id, date: pkt, status: "LATE", checkIn: row.checkIn }));
      await app("old app", (id, row) => ({ employeeId: id, date: inAt, status: "PRESENT", checkIn: inAt, location: "Gate" }));
    }
    const real = await person();
    await send(body(real, at("09:20"))); await send(body(real, at("09:22")));
    check("a scan two minutes later is still a check-out", !!(await rows(real))[0].checkOut);
  } finally {
    const ids = (await prisma.employee.findMany({ where: { code: { startsWith: TAG } }, select: { id: true } })).map((e: any) => e.id);
    await prisma.auditLog.deleteMany({ where: { userId: { in: userIds } } } as any);
    await prisma.activityLog.deleteMany({ where: { userId: { in: userIds } } } as any);
    await prisma.featurePermission.deleteMany({ where: { parentId: { in: userIds } } });
    await prisma.shiftAssignment.deleteMany({ where: { employeeId: { in: ids } } });
    await prisma.unitEmployee.deleteMany({ where: { unitId } });
    await purgeQaEmployees(prisma, TAG);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.unit.deleteMany({ where: { id: unitId } });
    await prisma.shift.deleteMany({ where: { id: { in: shifts } } });
    const left = await prisma.employee.count({ where: { code: { startsWith: TAG } } });
    console.log(left ? `cleanup: ${left} left` : "cleanup: nothing left behind");
    console.log(`[attendance save] ${pass} passed, ${fail} failed`);
    await prisma.$disconnect();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
