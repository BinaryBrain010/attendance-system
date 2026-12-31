/**
 * Face capture QA against the REAL face service (LOCAL ONLY, self-cleaning QA_FACE fixtures).
 * Everything goes over HTTP, the way the admin app, the phone page and the scanner do it. Needs:
 *   1. Face service:  cd "Project 40"; FACE_API_KEY=local-test-key GALLERY_PATH=<temp>/gallery.json python api.py
 *   2. This backend with RBAC_ENFORCE=on, FACE_API_URL + FACE_API_KEY pointing at it, and
 *      FACE_CAPTURE_UPLOAD_LIMIT=200 (this script uploads more than the 10 an hour a phone gets)
 *   3. QA_FACE_SAMPLES=<folder>: one sub-folder per person (3 people), files step_<1..8>_image_<n>.jpg.
 *      Real faces: keep them outside the repo and delete them afterwards.
 *   QA_BASE_URL=http://localhost:3012 FACE_API_KEY=local-test-key QA_FACE_SAMPLES=... npm run qa:facecapture
 * Results: qa/.facecapture-last.txt
 */
import fs from "fs";
import path from "path";
import { BASE, mintGodToken, mintTokenFor } from "./lib";
import prisma from "../src/core/models/base.model";
import { runAsSystem } from "../src/core/context/requestContext";
import { captureDir, FACE_ROOT } from "../src/modules/AMS/FaceCapture/helper/faceCaptureFiles";
import cleanupJob from "../src/modules/AMS/FaceCapture/helper/faceCaptureSchedule.helper";
import { purgeQaEmployees } from "./qaPurge";

process.env.QA_KEEP_TEST_EMPLOYEES = "1";
const TAG = `QA_FACE_${Date.now()}`;
const FACE_API = (process.env.FACE_API_URL || "http://localhost:8000").replace(/\/+$/, "");
const FACE_KEY = process.env.FACE_API_KEY || "";
const SAMPLES = process.env.QA_FACE_SAMPLES || "";
const POSE = ["", "front", "left", "right", "up", "down", "smile", "glasses", "light"];
if (!["localhost", "127.0.0.1"].includes(new URL(FACE_API).hostname)) { console.error("[QA] REFUSING: FACE_API_URL is not local."); process.exit(2); }

const lines: string[] = [];
let pass = 0, fail = 0;
const out = (s: string) => { lines.push(s); process.stdout.write(s + "\n"); };
const check = (label: string, ok: boolean, detail: any = "") => { if (ok) pass++; else fail++; out(`${ok ? "PASS" : "FAIL"}  ${label}${detail !== "" && detail != null ? `  [${detail}]` : ""}`); };

type Frame = { name: string; step: number; pose: string; data: Buffer };
type Res = { status: number; json: any; buf: Buffer; headers: Headers };

async function req(method: string, p: string, o: { token?: string; body?: any; form?: FormData } = {}): Promise<Res> {
  const headers: any = o.token ? { Authorization: `Bearer ${o.token}` } : {};
  let body: any = o.form;
  if (o.body !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(o.body); }
  const r = await fetch(BASE + p, { method, headers, body });
  const buf = Buffer.from(await r.arrayBuffer());
  let json: any = null;
  try { json = JSON.parse(buf.toString("utf8")); } catch { /* binary */ }
  return { status: r.status, json, buf, headers: r.headers };
}
const data = (r: Res) => r.json?.data ?? r.json;
const gallery = async () => (await fetch(`${FACE_API}/employees`, { headers: { "X-API-Key": FACE_KEY } })).json() as Promise<any>;
/** The call the attendance scanner makes from the browser: one photo, no key. */
async function scan(img: Buffer): Promise<any> {
  const f = new FormData();
  f.append("file", new Blob([new Uint8Array(img)], { type: "image/jpeg" }), "capture.jpg");
  return (await fetch(`${FACE_API}/get-employee`, { method: "POST", body: f })).json();
}

function person(dir: string): Frame[] {
  return fs.readdirSync(dir).map((f) => ({ f, m: f.match(/^step_(\d)_image_(\d+)\.jpe?g$/i) })).filter((x) => x.m)
    .map(({ f, m }) => ({ name: f, step: Number(m![1]), pose: POSE[Number(m![1])], data: fs.readFileSync(path.join(dir, f)) }));
}
/** The same multipart body the phone page sends. */
function form(frames: Frame[]): FormData {
  const f = new FormData();
  for (const x of frames) f.append("files", new Blob([new Uint8Array(x.data)], { type: "image/jpeg" }), x.name);
  f.append("meta", JSON.stringify({ device: "QA phone", frames: frames.map(({ name, step, pose }) => ({ name, step, pose, yaw: null, pitch: null })) }));
  return f;
}
/** A JPEG with a fake EXIF block after the start marker. */
function withExif(jpeg: Buffer): Buffer {
  const payload = Buffer.from("Exif\0\0QA-GPS-SECRET-31.5204N", "latin1");
  const seg = Buffer.alloc(4);
  seg.writeUInt16BE(0xffe1, 0);
  seg.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([jpeg.slice(0, 2), seg, payload, jpeg.slice(2)]);
}
const newEmployee = (suffix: string) => prisma.employee.create({ data: { name: "QAFace", surname: suffix, address: "QA", dob: new Date("1990-01-01"), joiningDate: new Date("2020-01-01"), bloodGroup: "O+", contactNo: "0300", designation: "QA", department: "QA", martialStatus: "Single", company: "SOLARMAX", code: `${TAG}_${suffix}`, status: "ACTIVE" } as any });

async function newUser(suffix: string, allowedFeatures: string[], employeeId?: string) {
  const u = await prisma.user.create({ data: { username: `${TAG}.${suffix}@test.local`, password: "x", employeeId } as any });
  await prisma.featurePermission.create({ data: { parentType: "User", parentId: u.id, permissions: { allowedFeatures } as any, createdAt: new Date() } as any });
  return u;
}

async function main() {
  const people = SAMPLES && fs.existsSync(SAMPLES) ? fs.readdirSync(SAMPLES).sort().map((d) => person(path.join(SAMPLES, d))).filter((p) => p.length >= 30) : [];
  if (people.length < 3) throw new Error("QA_FACE_SAMPLES needs 3 people with 30+ photos each.");
  const [P1, P2, P3] = people;
  const health: any = await fetch(`${FACE_API}/health`).then((r) => r.json());
  check("real face service is up with the trained model", health.status === "ok" && health.model_loaded === true, `threshold ${health.gallery_threshold}`);
  if (await prisma.faceCapture.count({ where: { deletedAt: null, deleteAfter: { lte: new Date() } } })) throw new Error("This database has real captures due for deletion; the cleanup test would remove them. Aborting.");

  const god = mintGodToken();
  const emps: string[] = [], users: string[] = [];
  let unitId = "";
  try {
    const anyUnit = await prisma.unit.findFirst({ select: { type: true } });
    unitId = (await prisma.unit.create({ data: { name: `${TAG} Unit`, type: anyUnit!.type } as any })).id;
    const [A, B, C, M] = await Promise.all(["A", "B", "Outside", "Manager"].map(newEmployee));
    emps.push(A.id, B.id, C.id, M.id);
    await prisma.unitEmployee.createMany({ data: [A, B, M].map((e) => ({ unitId, employeeId: e.id })) as any });
    // What the seed gives Attendance Manager; and a user with a login and nothing else.
    const mu = await newUser("mgr", ["login.admin.*", "faceCapture.link.create.*", "faceCapture.read.*", "faceCapture.register.*", "faceCapture.verify.*"], M.id);
    const lu = await newUser("low", ["login.admin.*"]);
    const tu = await newUser("tools", ["login.admin.*", "face.tools.*"]);
    users.push(mu.id, lu.id, tu.id);
    const mgr = mintTokenFor(mu.id, [unitId]), low = mintTokenFor(lu.id), tools = mintTokenFor(tu.id);
    const link = async (employeeId: string, hours?: number, token = mgr) => req("POST", "/faceCapture/link/create", { token, body: { employeeId, hours } });
    const info = (t: string) => req("GET", `/faceCapturePublic/info/${t}`);
    const upload = (t: string, f: Frame[]) => req("POST", `/faceCapturePublic/upload/${t}`, { form: form(f) });
    const act = (name: string, employeeId: string, token = mgr, extra = {}) => req("POST", `/faceCapture/${name}`, { token, body: { employeeId, ...extra } });

    out("\n-- links --");
    const [h0, h200, outside, lowLink] = await Promise.all([link(A.id, 0), link(A.id, 200), link(C.id), link(A.id, 24, low)]);
    check("validity under 1 h or over 7 days refused", h0.status === 400 && h200.status === 400, `${h0.status}/${h200.status}`);
    check("employee outside the manager's units refused", outside.status === 403, outside.status);
    check("RBAC is enforced (user without the permission gets 403)", lowLink.status === 403, lowLink.status);
    const l1 = data(await link(A.id));
    const hrs = (+new Date(l1.expiresAt) - Date.now()) / 3.6e6;
    check("default link lasts 24 h", hrs > 23.9 && hrs <= 24, hrs.toFixed(2));
    const rows = JSON.stringify(await prisma.faceCaptureLink.findMany({ where: { employeeId: A.id } }));
    check("only the token's hash is stored", !rows.includes(l1.token));
    const i1 = await info(l1.token);
    check("public info needs no login and shows only name and code", i1.status === 200 && Object.keys(data(i1).employee).sort().join() === "code,name", JSON.stringify(data(i1).employee));
    check("public answers say noindex and no-store", /noindex/.test(i1.headers.get("x-robots-tag") || "") && /no-store/.test(i1.headers.get("cache-control") || ""));
    const l2 = data(await link(A.id, 2));
    const [oldInfo, oldUp, unknown] = await Promise.all([info(l1.token), upload(l1.token, P1), info("z".repeat(43))]);
    check("a new link revokes the old one", data(oldInfo)?.state === "revoked" && oldUp.status === 410, `${data(oldInfo)?.state}, upload ${oldUp.status}`);
    check("unknown token is 404", unknown.status === 404, unknown.status);
    const lx = data(await link(B.id, 1));
    await prisma.faceCaptureLink.update({ where: { id: lx.linkId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const [xInfo, xUp] = await Promise.all([info(lx.token), upload(lx.token, P2)]);
    check("an expired link cannot upload", data(xInfo)?.state === "expired" && xUp.status === 410, `${data(xInfo)?.state}, upload ${xUp.status}`);

    out("\n-- upload --");
    const text: Frame = { ...P1[0], name: "step_1_image_9.jpg", data: Buffer.from("<script>not an image</script>") };
    const [few, notImage, big, many] = await Promise.all([
      upload(l2.token, P1.slice(0, 5)), upload(l2.token, [...P1.slice(0, 11), text]),
      upload(l2.token, [...P1.slice(0, 11), { ...P1[0], name: "step_1_image_8.jpg", data: Buffer.concat([P1[0].data, Buffer.alloc(1_600_000)]) }]),
      upload(l2.token, Array.from({ length: 73 }, (_, i) => ({ ...P1[i % P1.length], name: `step_1_image_${i + 1}.jpg` }))),
    ]);
    check("too few, not an image, too big, too many are refused", few.status === 400 && notImage.status === 415 && big.status === 413 && many.status === 400, [few, notImage, big, many].map((x) => x.status).join("/"));
    check("a refused upload does not spend the link", data(await info(l2.token)).state === "active");
    const withGps = P1.map((f, i) => (i === 0 ? { ...f, data: withExif(f.data) } : f));
    const race = await Promise.all([upload(l2.token, withGps), upload(l2.token, withGps)]);
    const upA = race.find((r) => r.status === 201)!;
    check("two uploads at once: exactly one wins", race.map((r) => r.status).sort().join() === "201,410", race.map((r) => r.status).join("/"));
    const cap1 = data(upA).captureId as string;
    check("the link creator is notified", !!(await prisma.notification.findFirst({ where: { userId: mu.id, type: "FACE_CAPTURE", entityId: A.id } })));

    out("\n-- photos are never reachable without a login and the permission --");
    const file = P1[0].name;
    const q = `captureId=${cap1}&name=${file}`;
    const onDisk = path.join(captureDir(A.id, cap1), file);
    check("fixture: the photo is on disk", fs.existsSync(onDisk), path.basename(onDisk));
    const privatePaths = [`/faceCapture/image?${q}`, `/faceCapture/thumb?${q}`, `/faceCapture/zip?captureId=${cap1}`];
    const anon = await Promise.all(privatePaths.map((p) => req("GET", p)));
    check("no login: image, thumbnail and ZIP are 401", anon.every((r) => r.status === 401), anon.map((r) => r.status).join("/"));
    const lowGet = await Promise.all(privatePaths.map((p) => req("GET", p, { token: low })));
    check("login without the permission: all 403", lowGet.every((r) => r.status === 403), lowGet.map((r) => r.status).join("/"));
    const rel = `${A.id}/${cap1}/${file}`;
    const statics = [`/uploads/face-captures/${rel}`, `/uploads//face-captures/${rel}`, `/uploads/Face-Captures/${rel}`, `/uploads/%66ace-captures/${rel}`, `/uploads/./face-captures/${rel}`, `/uploads/x/..%2fface-captures/${rel}`, `/uploads/face-captures%2f${rel}`, `/uploads/face-captures%5c${A.id}%5c${cap1}%5c${file}`, `/uploads/face-captures./${rel}`, `/Uploads/face-captures/${rel}`];
    const hits = await Promise.all(statics.map((p) => req("GET", p)));
    const leaked = statics.filter((_, i) => hits[i].status === 200 || (hits[i].buf[0] === 0xff && hits[i].buf[1] === 0xd8));
    check(`static /uploads never serves a face photo (${statics.length} spellings of the path)`, leaked.length === 0, leaked.join(" ") || hits.map((h) => h.status).join("/"));
    const [img, thumb, mgrZip, zip, trav] = await Promise.all([req("GET", privatePaths[0], { token: mgr }), req("GET", privatePaths[1], { token: mgr }), req("GET", privatePaths[2], { token: mgr }), req("GET", privatePaths[2], { token: god }), req("GET", `/faceCapture/image?captureId=${cap1}&name=..%2F..%2F..%2F.env`, { token: god })]);
    check("with the permission: image and smaller thumbnail are served", img.status === 200 && thumb.status === 200 && thumb.buf.length < img.buf.length, `${img.buf.length}/${thumb.buf.length} bytes`);
    check("EXIF and GPS text are gone from the stored photo", !img.buf.includes("QA-GPS-SECRET") && !fs.readFileSync(onDisk).includes("QA-GPS-SECRET"));
    check("ZIP needs its own permission; name and contents are right", mgrZip.status === 403 && zip.buf.slice(0, 2).toString() === "PK" && zip.buf.includes("details.json") && zip.buf.includes("manifest.json") && /_face_\d{4}-\d\d-\d\d\.zip/.test(zip.headers.get("content-disposition") || ""), zip.headers.get("content-disposition"));
    check("path tricks in the file name are refused", [400, 404].includes(trav.status), trav.status);

    out("\n-- register and test match on the real matcher --");
    const before = await scan(P1[2].data);
    const reg = data(await act("register", A.id));
    const dists = (reg?.test?.frames || []).map((f: any) => f.distance);
    check("Register passes the holdout test", reg?.passed === true && reg.status === "REGISTERED", reg?.reason || `distances ${dists.join(", ")}`);
    check("5 to 10 photos enrolled, holdout kept apart", reg?.enrolled >= 5 && reg.enrolled <= 10 && !reg.holdout.some((h: string) => reg.training.includes(h)), `${reg?.enrolled} enrolled, ${reg?.holdout?.length} held back`);
    const tm = data(await act("test", A.id));
    check("Test match passes", tm?.passed === true, tm?.frames?.map((f: any) => f.distance).join(", "));
    const held = P1.filter((f) => !reg.training.includes(f.name));
    const mine = await Promise.all(held.slice(0, 12).map((f) => scan(f.data)));
    const ok = mine.filter((r) => (r.employee?.employee_id ?? r.employee?.id) === A.id).length;
    check("the scanner recognises this person on photos it was not given", ok === mine.length, `${ok}/${mine.length}, before enrolment it said ${before.employee?.code ?? "nobody"}`);
    const others = await Promise.all([...P2, ...P3].filter((_, i) => i % 5 === 0).map((f) => scan(f.data)));
    const wrong = others.filter((r) => (r.employee?.employee_id ?? r.employee?.id) === A.id).length;
    check("the scanner does not take other people for them", wrong === 0, `${wrong}/${others.length} wrong`);

    out("\n-- failed registration is undone --");
    const mixed = P2.map((f, i) => (["light", "smile", "glasses"].includes(f.pose) ? { ...P3[i], name: f.name, step: f.step, pose: f.pose } : f));
    const upB = await upload(data(await link(B.id)).token, mixed);
    // Hold back only the other person's frames, so the outcome does not depend on sharpness.
    const capB = data(upB).captureId as string;
    const bRow: any = await prisma.faceCapture.findUnique({ where: { id: capB } });
    await prisma.faceCapture.update({ where: { id: capB }, data: { files: (bRow.files as any[]).map((f) => ({ ...f, yaw: ["light", "smile", "glasses"].includes(f.pose) ? 60 : 0 })) as any } });
    const regB = data(await act("register", B.id));
    const stB = data(await act("status", B.id));
    check("two people in one capture: Needs redo, with the reason", regB?.passed === false && stB.status === "NEEDS_REDO" && /Test match failed/.test(stB.capture.redoReason || ""), stB.capture?.redoReason);
    const g = (await gallery()).employees;
    check("the bad set is not left in the scanner; the good one is", !g[B.id] && !!g[A.id]);
    check("a face that failed cannot be marked verified", (await act("verify", B.id)).status === 409);

    out("\n-- verify, redo, tracking list --");
    check("redo needs a reason", (await act("redo", A.id)).status === 400);
    const lowActs = await Promise.all(["status", "register", "test", "verify", "redo", "note", "deletePhotos", "list", "export"].map((n) => act(n, A.id, low, { reason: "x" })));
    check("every signed-in route refuses a user without the permission", lowActs.every((r) => r.status === 403), lowActs.map((r) => r.status).join("/"));
    await act("verify", A.id, mgr, { note: "Scanned OK" });
    const list = data(await req("POST", "/faceCapture/list", { token: mgr, body: { search: TAG } }));
    const byCode = Object.fromEntries(list.data.map((r: any) => [r.code, r.status]));
    check("list is limited to the manager's units and has the right statuses", byCode[A.code] === "VERIFIED" && byCode[B.code] === "NEEDS_REDO" && !(C.code in byCode), JSON.stringify(byCode));

    out("\n-- deletion --");
    const row = await prisma.faceCapture.findUnique({ where: { id: cap1 } });
    const days = (+row!.deleteAfter! - +row!.registeredAt!) / 864e5;
    check("photos are due 7 days after registration", Math.abs(days - 7) < 0.01, days.toFixed(2));
    const runJob = () => runAsSystem(() => cleanupJob.run()) as Promise<number>;
    check("the 02:30 job leaves photos that are not due", (await runJob()) === 0 && fs.existsSync(onDisk));
    await prisma.faceCapture.update({ where: { id: cap1 }, data: { deleteAfter: new Date(Date.now() - 1000) } });
    const removed = await runJob();
    const gone = await prisma.faceCapture.findUnique({ where: { id: cap1 } });
    check("the 02:30 job deletes due photos and thumbnails, keeps the record", removed === 1 && !fs.existsSync(path.dirname(onDisk)) && !!gone?.deletedAt && gone.imageCount === P1.length, `removed ${removed}`);
    check("a second run does nothing", (await runJob()) === 0);
    const afterDel = await Promise.all(privatePaths.map((p) => req("GET", p, { token: god })));
    check("deleted photos are 410, even for an admin", afterDel.every((r) => r.status === 410), afterDel.map((r) => r.status).join("/"));
    const still = await scan(held[0].data);
    check("the person is still recognised after their photos are deleted", (still.employee?.employee_id ?? still.employee?.id) === A.id, still.distance);
    const up2 = await upload(data(await link(A.id)).token, P1);
    const cap2 = data(up2).captureId as string;
    const up3 = await upload(data(await link(A.id)).token, P1);
    check("a new upload removes the previous photos", up3.status === 201 && !fs.existsSync(captureDir(A.id, cap2)));
    const del = await act("deletePhotos", A.id, god);
    check("Delete photos now works, and only with its permission", del.status === 200 && !fs.existsSync(captureDir(A.id, data(up3).captureId)) && (await act("deletePhotos", A.id)).status === 403);

    out("\n-- face tools screens --");
    const [tHealth, tList, tLow] = await Promise.all([req("GET", "/faceTools/health", { token: tools }), req("GET", "/faceTools/employees", { token: tools }), req("GET", "/faceTools/employees", { token: low })]);
    check("health and the enrolled list load", tHealth.status === 200 && tList.status === 200 && !!tList.json?.employees?.[A.id], `${tHealth.status}/${tList.status}`);
    check("face tools need face.tools", tLow.status === 403, tLow.status);
    const tDel = await req("POST", "/faceTools/employees/delete", { token: tools, body: { id: A.id } });
    check("removing someone from the scanner works", tDel.status === 200 && !(await gallery()).employees[A.id], tDel.status);

    out("\n-- rate limit --");
    const burst = await Promise.all(Array.from({ length: 70 }, () => info("y".repeat(43))));
    check("public link checks are rate limited", burst.some((r) => r.status === 429), `${burst.filter((r) => r.status === 429).length} of 70 got 429`);
  } finally {
    for (const id of emps) {
      fs.rmSync(path.join(FACE_ROOT, id), { recursive: true, force: true });
      await fetch(`${FACE_API}/employees/${id}`, { method: "DELETE", headers: { "X-API-Key": FACE_KEY } }).catch(() => undefined);
    }
    await prisma.faceCapture.deleteMany({ where: { employeeId: { in: emps } } });
    await prisma.faceCaptureLink.deleteMany({ where: { employeeId: { in: emps } } });
    await prisma.notification.deleteMany({ where: { userId: { in: users } } });
    await prisma.featurePermission.deleteMany({ where: { parentType: "User", parentId: { in: users } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    if (unitId) { await prisma.unitEmployee.deleteMany({ where: { unitId } }); await prisma.unit.deleteMany({ where: { id: unitId } }); }
    await purgeQaEmployees(prisma, `${TAG}_`);
    const left = (await prisma.employee.count({ where: { id: { in: emps } } })) + emps.filter((id) => fs.existsSync(path.join(FACE_ROOT, id))).length;
    out(`\ncleanup: ${left === 0 ? "nothing left behind" : `${left} item(s) LEFT`}`);
  }
}

main()
  .catch((e) => { fail++; out(`ERROR ${e?.stack || e}`); })
  .finally(async () => {
    out(`\n[faceCapture, real service] ${pass} passed, ${fail} failed`);
    fs.writeFileSync(path.join(__dirname, ".facecapture-last.txt"), lines.join("\n") + "\n");
    await prisma.$disconnect();
    process.exit(fail ? 1 : 0); // the cleanup helper's own 02:30 timer would keep the process alive
  });
