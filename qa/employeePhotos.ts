/**
 * Employee photos (LOCAL ONLY): thumbnails made when missing, "not changed" answers, the version list
 * and unit access.   QA_BASE_URL=http://localhost:3012 npx ts-node -T qa/employeePhotos.ts
 * KEEP=<file> leaves the QA_ records in place and writes them to that file; CLEAN=<tag> removes them.
 */
import fs from "fs";
process.env.AUDIT_LOG = "0";
import prisma from "../src/core/models/base.model";
import { BASE, IS_LOCAL, mintTokenFor } from "./lib";
import { purgeQaEmployees } from "./qaPurge";

if (!IS_LOCAL) process.exit(2);
const TAG = process.env.CLEAN || `QA_PHOTO_${Date.now()}`;
let pass = 0, fail = 0;
const check = (label: string, ok: boolean, detail: any = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail !== "" ? `  [${detail}]` : ""}`); };
function photo(color: string, side = 900): string {
  const c = require("canvas").createCanvas(side, side), g = c.getContext("2d");
  g.fillStyle = color; g.fillRect(0, 0, side, side);
  for (let i = 0; i < 4000; i++) { g.fillStyle = `hsl(${(i * 37) % 360} 60% 50%)`; g.fillRect((i * 71) % side, (i * 53) % side, 9, 9); }
  return `data:image/jpeg;base64,${c.toBuffer("image/jpeg", { quality: 0.9 }).toString("base64")}`;
}

async function clean() {
  const users = (await prisma.user.findMany({ where: { username: { startsWith: TAG } }, select: { id: true } })).map((u: any) => u.id);
  await prisma.activityLog.deleteMany({ where: { userId: { in: users } } } as any);
  await prisma.auditLog.deleteMany({ where: { userId: { in: users } } } as any);
  await prisma.featurePermission.deleteMany({ where: { parentId: { in: users } } });
  await prisma.unitEmployee.deleteMany({ where: { unit: { name: { startsWith: TAG } } } });
  await purgeQaEmployees(prisma, TAG);
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.unit.deleteMany({ where: { name: { startsWith: TAG } } });
  console.log(`cleanup: ${(await prisma.employee.count({ where: { code: { startsWith: TAG } } })) + (await prisma.user.count({ where: { username: { startsWith: TAG } } }))} left`);
}

async function main() {
  if (process.env.CLEAN) return clean();
  try {
    let n = 0;
    const emp = async (image: string | null) => (await prisma.employee.create({ data: { name: `QAPhoto${n}`, surname: "Emp", address: "QA", dob: new Date("1995-01-01"), joiningDate: new Date("2023-01-01"), bloodGroup: "O+", contactNo: "0300", designation: "Staff", department: "QA", martialStatus: "Single", company: "SOLARMAX", code: `${TAG}_${n++}`, status: "ACTIVE", image } as any })).id;
    const people = [await emp(photo("#a33")), await emp(photo("#3a3")), await emp(null), await emp(photo("#33a"))], outside = await emp(photo("#aa3"));
    const unit = await prisma.unit.create({ data: { name: `${TAG} Unit`, type: "DEPARTMENT" } as any });
    await prisma.unitEmployee.createMany({ data: people.map((employeeId) => ({ employeeId, unitId: unit.id })) as any });
    const user = await prisma.user.create({ data: { username: `${TAG}@test.local`, password: "x", mustChangePassword: false, employeeId: people[0] } as any });
    await prisma.featurePermission.create({ data: { parentType: "User", parentId: user.id, permissions: { allowedFeatures: ["login.admin.*", "attendance.read.*", "attendance.markAttendance.*", "employee.read.*"] } as any, createdAt: new Date() } as any });
    const token = mintTokenFor(user.id, [unit.id]);
    if (process.env.KEEP) { fs.writeFileSync(process.env.KEEP, JSON.stringify({ tag: TAG, token, people })); console.log("kept"); return; }

    const get = async (id: string, size = "thumb", etag?: string) => {
      const r = await fetch(`${BASE}/employee/photo?id=${id}&size=${size}`, { headers: { Authorization: `Bearer ${token}`, ...(etag ? { "If-None-Match": etag } : {}) } });
      return { status: r.status, etag: r.headers.get("etag") || "", cache: r.headers.get("cache-control"), bytes: (await r.arrayBuffer()).byteLength };
    };
    const list = async () => (await (await fetch(`${BASE}/employee/photoVersions`, { headers: { Authorization: `Bearer ${token}` } })).json()).data as Record<string, string>;
    const full = await get(people[0], "full"), many = await Promise.all([get(people[0]), get(people[0]), get(people[1]), get(people[3])]);
    check("a missing thumbnail is made on first use", many.every((r) => r.status === 200 && r.bytes < 20000) && full.bytes > 50000, `full ${full.bytes}, thumb ${many[0].bytes} bytes`);
    const kept: any = await prisma.employee.findUnique({ where: { id: people[0] }, select: { image: true, imageThumb: true } });
    check("and stored, with the full photo untouched", !!kept.imageThumb && Buffer.from(kept.image.split(",")[1], "base64").length === full.bytes);
    const again = await get(people[0], "thumb", many[0].etag);
    check("asked again: not changed, nothing sent", again.status === 304 && again.bytes === 0, again.cache);
    const v = await list();
    check("the list has the photos I may see and no others", Object.keys(v).sort().join() === [people[0], people[1], people[3]].sort().join(), Object.keys(v).length);
    check("the list and the photo give the same version", many[0].etag.includes(v[people[0]]));
    await prisma.employee.update({ where: { id: people[0] }, data: { image: photo("#fff"), imageThumb: null } as any });
    const v2 = await list(), changed = await get(people[0], "thumb", many[0].etag);
    check("a new photo changes only that person's version", v2[people[0]] !== v[people[0]] && v2[people[1]] === v[people[1]]);
    check("and is sent again", changed.status === 200 && changed.bytes > 0 && changed.etag !== many[0].etag);
    check("an employee without a photo: 404", (await get(people[2])).status === 404);
    check("an employee outside my units: 403, also when asking with a version", (await get(outside)).status === 403 && (await get(outside, "thumb", many[0].etag)).status === 403);
    check("signed out: refused", (await fetch(`${BASE}/employee/photoVersions`)).status === 401);
    const pre = await fetch(`${BASE}/attendance/summary`, { method: "OPTIONS", headers: { Origin: "http://localhost:3010", "Access-Control-Request-Method": "POST" } });
    check("browsers may remember the permission answer for 2 hours", pre.headers.get("access-control-max-age") === "7200");
  } finally {
    if (!process.env.KEEP) await clean();
    console.log(`[employee photos] ${pass} passed, ${fail} failed`);
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
