/**
 * A simulated morning for the attendance screens (LOCAL ONLY), sized from 09:46 on 31 Dec 2026:
 * three scanner devices, 120 photo downloads, each device refreshing its lists every 3.5 seconds.
 * LOAD_X multiplies the saves (1 = the 10 saves of the busiest real minute). Failed saves are sent
 * again once after a second, as the web does. Uses QA_ records only and removes them.
 *
 *   QA_BASE_URL=http://localhost:3012 LOAD_X=4 npx ts-node -T qa/attendanceLoad.ts "label"
 *   PHOTO_CACHE=1  the pages already hold the photos and ask only which ones changed
 */
process.env.AUDIT_LOG = "0";
import prisma from "../src/core/models/base.model";
import { BASE, IS_LOCAL, mintTokenFor } from "./lib";
import { purgeQaEmployees } from "./qaPurge";

if (!IS_LOCAL) process.exit(2);
const LABEL = process.argv[2] || "run";
const X = Number(process.env.LOAD_X || 1), SECONDS = Number(process.env.LOAD_SECONDS || 45), CACHED = process.env.PHOTO_CACHE === "1";
const SAVES = Math.round((10 * X * SECONDS) / 60);
const TAG = `QA_LOAD_${Date.now()}`;
const DAY = "2026-11-16";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pct = (a: number[], p: number) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor((p / 100) * a.length))] : 0);
const s = (ms: number) => `${(ms / 1000).toFixed(2)}s`;

function photo(side: number, seed: number): string {
  const { createCanvas } = require("canvas");
  const c = createCanvas(side, side), g = c.getContext("2d"), d = g.createImageData(side, side);
  let x = seed + 1;
  for (let i = 0; i < d.data.length; i += 4) { x = (x * 1103515245 + 12345) & 0x7fffffff; d.data[i] = x & 255; d.data[i + 1] = (x >> 8) & 255; d.data[i + 2] = (x >> 16) & 255; d.data[i + 3] = 255; }
  g.putImageData(d, 0, 0);
  return `data:image/jpeg;base64,${c.toBuffer("image/jpeg", 70).toString("base64")}`;
}

type Hit = { kind: string; ms: number; status: number; bytes: number; message?: string };
const hits: Hit[] = [];
async function call(kind: string, method: string, path: string, token: string, body?: any): Promise<{ status: number; json: any }> {
  const t = performance.now();
  try {
    const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
    const buf = Buffer.from(await r.arrayBuffer());
    let json: any = null;
    if ((r.headers.get("content-type") || "").includes("json")) try { json = JSON.parse(buf.toString()); } catch { /* not json */ }
    hits.push({ kind, ms: performance.now() - t, status: r.status, bytes: buf.length, message: r.status >= 400 ? json?.message : undefined });
    return { status: r.status, json };
  } catch (e: any) {
    hits.push({ kind, ms: performance.now() - t, status: 0, bytes: 0, message: e?.message });
    return { status: 0, json: null };
  }
}

async function main() {
  const unitIds: string[] = [], userIds: string[] = [];
  let shiftId = "";
  try {
    // About 250 KB each as a file, like the real ones; one very large; one in ten with a thumbnail.
    const usual = [1, 2, 3, 4].map((n) => photo(560, n)), large = photo(2100, 9), thumb = photo(48, 5);
    const emps: string[] = [];
    for (let i = 0; i < 112; i++) {
      const e = await prisma.employee.create({ data: { name: `QALoad${i}`, surname: "Emp", address: "QA", dob: new Date("1995-01-01"), joiningDate: new Date("2023-01-01"), bloodGroup: "O+", contactNo: "0300", designation: "Staff", department: "QA", martialStatus: "Single", company: "SOLARMAX", code: `${TAG}_${i}`, status: "ACTIVE", image: i === 50 ? large : usual[i % 4], imageThumb: i % 10 === 0 ? thumb : null, updatedAt: new Date() } as any });
      emps.push(e.id);
    }
    const shift = await prisma.shift.create({ data: { name: `${TAG} Shift`, startTime: new Date("2026-01-01T04:30:00Z"), endTime: new Date("2026-01-01T13:30:00Z") } as any });
    shiftId = shift.id;
    await prisma.shiftAssignment.createMany({ data: emps.map((employeeId) => ({ employeeId, shiftId, startDate: new Date("2026-01-01T00:00:00Z") })) as any });
    const tokens: string[] = [];
    // emps[0] and emps[1] are the two scanner users themselves, each in both of their own units
    const people = [[emps[0], ...emps.slice(2, 80)], emps.slice(1)];
    for (let u = 0; u < 2; u++) {
      const units: any[] = [];
      for (let k = 0; k < 2; k++) units.push(await prisma.unit.create({ data: { name: `${TAG} ${u}${k}`, type: "DEPARTMENT" } as any }));
      unitIds.push(...units.map((x) => x.id));
      await prisma.unitEmployee.createMany({ data: people[u].map((employeeId, i) => ({ employeeId, unitId: units[i % 2].id })) as any });
      await prisma.unitEmployee.create({ data: { employeeId: emps[u], unitId: units[1].id } as any });
    }
    for (let u = 0; u < 2; u++) {
      const user = await prisma.user.create({ data: { username: `${TAG}.${u}@test.local`, password: "x", mustChangePassword: false, employeeId: emps[u] } as any });
      userIds.push(user.id);
      await prisma.featurePermission.create({ data: { parentType: "User", parentId: user.id, permissions: { allowedFeatures: ["login.admin.*", "attendance.read.*", "attendance.markAttendance.*", "employee.read.*"] } as any, createdAt: new Date() } as any });
      tokens.push(mintTokenFor(user.id, unitIds.slice(u * 2, u * 2 + 2)));
    }
    const devices = [tokens[0], tokens[1], tokens[1]];
    await call("warm", "POST", "/attendance/summary", tokens[0], {});
    hits.length = 0;

    let holding = 0, longest = 0, active = 0, stop = false;
    const watch = (async () => {
      while (!stop) {
        const r: any[] = await prisma.$queryRawUnsafe(`select (count(*) filter (where state='idle in transaction'))::int h, coalesce(max(extract(epoch from now()-xact_start)) filter (where state='idle in transaction'),0)::float l, (count(*) filter (where state='active' and pid<>pg_backend_pid()))::int a from pg_stat_activity where datname=current_database()`);
        holding = Math.max(holding, r[0].h); longest = Math.max(longest, r[0].l); active = Math.max(active, r[0].a);
        await sleep(100);
      }
    })();

    const panel = (t: string) => Promise.all([
      call("list", "POST", "/attendance/summary", t, {}),
      call("list", "POST", "/attendance/get", t, { page: 1, pageSize: 20 }),
      call("list", "POST", "/attendance/markableEmployees", t, {}),
    ]);
    const end = Date.now() + SECONDS * 1000, jobs: Promise<any>[] = [], first: number[] = [], total: number[] = [];
    let lost = 0, again = 0;
    devices.forEach((t, d) => {
      jobs.push((async () => {
        await sleep(d * 1500);
        const own = emps.slice(2 + d * 35, 42 + d * 35);
        if (CACHED) await call("photo", "GET", "/employee/photoVersions", t);
        else await Promise.all(own.map((id) => call("photo", "GET", `/employee/photo?id=${id}&size=thumb`, t)));
      })());
      jobs.push((async () => { await sleep(d * 1000); while (Date.now() < end) { const w = sleep(3500); await panel(t); await w; } })());
    });
    const saved: { id: string; at: Date }[] = [];
    for (let i = 0; i < SAVES; i++) {
      const at = new Date(`${DAY}T04:46:00.000Z`); at.setSeconds(i % 60);
      jobs.push((async () => {
        await sleep(1000 + (i * (SECONDS - 4) * 1000) / SAVES);
        const t = devices[i % 3], id = emps[2 + (i % 78)], t0 = performance.now();
        const body = { employeeId: id, date: at, status: "PRESENT", checkIn: at, checkOut: null, location: "", comment: "Face recognition" };
        let r = await call("save", "POST", "/attendance/markAttendance", t, body);
        first.push(performance.now() - t0);
        if (r.status >= 500 || r.status === 0) { again++; await sleep(1000); r = await call("save again", "POST", "/attendance/markAttendance", t, body); }
        total.push(performance.now() - t0);
        if (r.status < 200 || r.status >= 300) lost++; else saved.push({ id, at });
        await Promise.all([panel(t), call("list", "GET", "/attendance/get", t)]);
      })());
    }
    await Promise.all(jobs);
    stop = true; await watch;

    const rows: any[] = await prisma.attendance.findMany({ where: { employeeId: { in: emps } }, select: { employeeId: true, checkIn: true, checkOut: true } as any });
    const per = new Map<string, number>(); rows.forEach((r) => per.set(r.employeeId, (per.get(r.employeeId) || 0) + 1));
    const of = (k: string) => hits.filter((h) => h.kind === k);
    const line = (k: string) => { const h = of(k), ms = h.map((x) => x.ms); return `${h.length} calls, half under ${s(pct(ms, 50))}, 95% under ${s(pct(ms, 95))}, slowest ${s(Math.max(0, ...ms))}, failed ${h.filter((x) => x.status === 0 || x.status >= 400).length}, ${(h.reduce((n, x) => n + x.bytes, 0) / 1048576).toFixed(2)} MB`; };
    console.log(`\n[${LABEL}] ${SAVES} people in ${SECONDS}s, ${hits.length} requests`);
    console.log(`  save, first try : ${SAVES} calls, half under ${s(pct(first, 50))}, 95% under ${s(pct(first, 95))}, slowest ${s(Math.max(...first))}, failed ${of("save").filter((x) => x.status !== 201 && x.status !== 200).length}`);
    console.log(`  sent again ${again}, lost ${lost}, rows ${rows.length}, people with two rows ${[...per.values()].filter((n) => n > 1).length}, check-ins turned into check-outs ${rows.filter((r) => r.checkOut).length}`);
    console.log(`  lists           : ${line("list")}`);
    console.log(`  photos          : ${line("photo")}`);
    console.log(`  database        : at most ${active} busy, ${holding} held open while waiting, longest ${s(longest * 1000)}`);
    const why = new Map<string, number>(); hits.filter((h) => h.status === 0 || h.status >= 400).forEach((h) => { const k = `${h.kind} ${h.status} ${String(h.message || "").replace(/\s+/g, " ").slice(-110)}`; why.set(k, (why.get(k) || 0) + 1); });
    [...why].slice(0, 5).forEach(([k, n]) => console.log(`  ${n} x ${k}`));
  } finally {
    const ids = (await prisma.employee.findMany({ where: { code: { startsWith: TAG } }, select: { id: true } })).map((e: any) => e.id);
    const att = (await prisma.attendance.findMany({ where: { employeeId: { in: ids } }, select: { id: true } })).map((a: any) => a.id);
    await prisma.auditLog.deleteMany({ where: { OR: [{ entityId: { in: att } }, { userId: { in: userIds } }] } } as any).catch((e: any) => console.log("audit cleanup", e.message.slice(-120)));
    await prisma.activityLog.deleteMany({ where: { userId: { in: userIds } } } as any).catch((e: any) => console.log("activity cleanup", e.message.slice(-120)));
    await prisma.featurePermission.deleteMany({ where: { parentId: { in: userIds } } });
    await prisma.unitEmployee.deleteMany({ where: { unitId: { in: unitIds } } });
    await prisma.shiftAssignment.deleteMany({ where: { employeeId: { in: ids } } });
    await purgeQaEmployees(prisma, TAG);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => {});
    await prisma.unit.deleteMany({ where: { id: { in: unitIds } } });
    if (shiftId) await prisma.shift.deleteMany({ where: { id: shiftId } });
    const left = (await prisma.employee.count({ where: { code: { startsWith: TAG } } })) + (await prisma.user.count({ where: { username: { startsWith: TAG } } })) + (await prisma.unit.count({ where: { name: { startsWith: TAG } } }));
    console.log(left ? `  cleanup: ${left} records left` : "  cleanup: nothing left behind");
    await prisma.$disconnect();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
