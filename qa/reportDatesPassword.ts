/**
 * QA for two fixes (LOCAL ONLY, self-cleaning QA_FIX_ records), over HTTP against a running backend:
 *   #26 daily report dates are the Pakistan day, #19 changing your password needs the current one.
 *   QA_BASE_URL=http://localhost:3012 npx ts-node -T qa/reportDatesPassword.ts
 */
import bcrypt from "bcrypt";
import { api, mintGodToken, mintTokenFor } from "./lib";
import prisma from "../src/core/models/base.model";
import { pakistanCalendarDay } from "../src/core/utils/pakistanDay";
import { purgeQaEmployees } from "./qaPurge";

process.env.QA_KEEP_TEST_EMPLOYEES = "1";
const TAG = `QA_FIX_${Date.now()}`;
const god = mintGodToken();
let pass = 0, fail = 0;
const check = (label: string, ok: boolean, detail: any = "") => { if (ok) pass++; else fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail !== "" && detail != null ? `  [${detail}]` : ""}`); };
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const today = ymd(new Date(Date.now() + 5 * 3600e3)); // Pakistan is UTC+5 all year
const yesterday = ymd(new Date(Date.now() + 5 * 3600e3 - 864e5));
const users: string[] = [], emps: string[] = [];
let teamId = "";

async function reports() {
  console.log("\n-- #26 daily report dates --");
  const day = (s: string) => ymd(pakistanCalendarDay(s));
  check("day changes at midnight in Pakistan", day("2026-10-20T18:59:59Z") === "2026-10-20" && day("2026-10-20T19:00:00Z") === "2026-10-21" && day("2026-10-21") === "2026-10-21");
  const e = await prisma.employee.create({ data: { name: "QAFix", surname: "Reporter", address: "QA", dob: new Date("1990-01-01"), joiningDate: new Date("2020-01-01"), bloodGroup: "O+", contactNo: "0300", designation: "QA", department: "QA", martialStatus: "Single", company: "SOLARMAX", code: `${TAG}_R`, status: "ACTIVE" } as any });
  emps.push(e.id);
  const u = await prisma.user.create({ data: { username: `${TAG}.rep@test.local`, password: "x", employeeId: e.id } as any });
  users.push(u.id);
  await prisma.featurePermission.create({ data: { parentType: "User", parentId: u.id, permissions: { allowedFeatures: ["login.app.*", "work.*"] } as any, createdAt: new Date() } as any });
  const team = await prisma.team.create({ data: { name: `${TAG} Team`, members: { create: [{ employeeId: e.id, requiresDailyReport: true }] } } as any });
  teamId = team.id;
  const tok = mintTokenFor(u.id);
  let ask = 0; // widgets are cached for 60 s per filter, so every call sends a different one
  const widget = async () => { const r = await api("POST", "/insights/widget/data", god, { key: "work.reportCompliance", filters: { qa: `${TAG}${++ask}` } }); return Number(r.data?.value ?? r.data?.data?.value ?? NaN); };
  const w0 = await widget();
  await prisma.dailyReport.create({ data: { employeeId: e.id, date: pakistanCalendarDay(new Date(Date.now() - 864e5)), whatIDid: "QA yesterday", hours: 3 } });
  const w1 = await widget();

  const first = await api("POST", "/dailyReport/submit", tok, { whatIDid: "QA one", hours: 4 });
  const stored: any[] = await prisma.$queryRawUnsafe(`SELECT date::text AS d FROM "DailyReport" WHERE id = $1`, first.data?.id);
  check("a report sent today is stored under today's date", stored[0]?.d === today, `${stored[0]?.d}, today ${today}`);
  check("the answer shows the same date", String(first.data?.date).slice(0, 10) === today, first.data?.date);
  const again = await api("POST", "/dailyReport/submit", tok, { whatIDid: "QA two", hours: 5 });
  check("sending again the same day updates the same report", again.status === 200 && again.data?.id === first.data?.id && again.data?.whatIDid === "QA two", again.status);
  const mine = await api("POST", "/dailyReport/myToday", tok, {});
  check("today's report is found", mine.data?.id === first.data?.id);
  check("a report for yesterday is still refused", (await api("POST", "/dailyReport/submit", tok, { date: yesterday, whatIDid: "late" })).status === 403);
  const [onDay, range] = await Promise.all([api("POST", "/dailyReport/get", tok, { page: 1, pageSize: 10, date: yesterday }), api("POST", "/dailyReport/get", tok, { page: 1, pageSize: 10, from: yesterday, to: today })]);
  check("list by day and by range", onDay.data?.totalSize === 1 && onDay.data.data[0].whatIDid === "QA yesterday" && range.data?.totalSize === 2, `${onDay.data?.totalSize}/${range.data?.totalSize}`);
  const comp = await api("POST", "/dailyReport/compliance", god, { date: today });
  check("compliance for today marks it submitted", comp.data?.nonWorkingDay || comp.data?.rows?.find((r: any) => r.employeeId === e.id)?.submitted === true, comp.data?.nonWorkingDay ? "non-working day" : "");
  const week = await api("POST", "/workReport/compliance", tok, { from: ymd(new Date(Date.parse(today) - 6 * 864e5)), to: today });
  const wr: any[] = week.data?.rows || [];
  const sundays = wr.filter((r) => /Sunday/.test(r.reason || ""));
  check("the week has 7 days, ending today, with Sunday on the Sunday", wr.length === 7 && wr[6].date === today && sundays.every((r) => new Date(`${r.date}T00:00:00Z`).getUTCDay() === 0) && sundays.length === 1, wr.map((r) => r.date.slice(5)).join(" "));
  check("the week counts each report on its own day", !!wr[6]?.nonWorking || wr[6]?.submitted === 1, `${wr[6]?.submitted}`);
  const hrs = await api("POST", "/workReport/hours", tok, { from: today, to: today });
  check("hours for today only", hrs.data?.totalHours === 5, hrs.data?.totalHours);
  const w2 = await widget();
  check("the dashboard counts today's report and not yesterday's", w1 === w0 && w2 === w0 + 1, `${w0}, ${w1}, ${w2}`);
}

async function passwords() {
  console.log("\n-- #19 current password --");
  const mk = async (n: string) => { const u = await prisma.user.create({ data: { username: `${TAG}.${n}@test.local`, password: await bcrypt.hash("QaOld!2026", 4), createdAt: new Date() } }); users.push(u.id); return u; };
  const [u, v] = await Promise.all([mk("pw"), mk("pw2")]);
  const t1 = mintTokenFor(u.id), t2 = mintTokenFor(u.id, ["other-session"]), tv = mintTokenFor(v.id);
  const is = async (pw: string) => bcrypt.compare(pw, (await prisma.$queryRawUnsafe<any[]>(`SELECT password FROM "User" WHERE id = $1`, u.id))[0].password);
  const change = (t: string, b: any) => api("POST", "/user/changePassword", t, b);
  const ask = (t: string, password: string) => api("POST", "/user/checkPassword", t, { password });

  const bare = await change(t1, { password: "QaNew!2026a" });
  check("only a new password: refused, not changed", bare.status === 400 && (await is("QaOld!2026")), bare.message);
  const wrong = await change(t1, { currentPassword: "nope", password: "QaNew!2026a" });
  check("wrong current password: refused, not changed", wrong.status === 400 && (await is("QaOld!2026")), wrong.message);
  check("empty current password: refused", (await change(t1, { currentPassword: "", password: "QaNew!2026a" })).status === 400);
  check("right current password: changed", (await change(t1, { currentPassword: "QaOld!2026", password: "QaNew!2026a" })).status === 200 && (await is("QaNew!2026a")));
  const okCheck = await ask(t1, "QaNew!2026a");
  check("a check in one session does not count in another", okCheck.data === true && (await change(t2, { password: "QaNew!2026b" })).status === 400);
  check("the web and Quick Mark way still works (check, then change)", (await change(t1, { password: "QaNew!2026b" })).status === 200 && (await is("QaNew!2026b")));
  check("one check is good for one change", (await change(t1, { password: "QaNew!2026c" })).status === 400 && (await is("QaNew!2026b")));
  const falseCheck = await ask(t1, "nope");
  check("a wrong check answers false, as before, and proves nothing", falseCheck.status === 200 && falseCheck.data === false && (await change(t1, { password: "QaNew!2026c" })).status === 400);
  for (let i = 0; i < 12; i++) await ask(i % 2 ? t1 : t2, `guess${i}`);
  const limited = await ask(t1, "QaNew!2026b");
  check("10 wrong passwords, over any number of sessions, block more tries", limited.status === 429, `${limited.status} ${limited.message || limited.text || ""}`);
  check("another user is not blocked", (await ask(tv, "QaOld!2026")).data === true);
}

async function cleanup() {
  await prisma.dailyReport.deleteMany({ where: { employeeId: { in: emps } } });
  if (teamId) { await prisma.teamMember.deleteMany({ where: { teamId } }); await prisma.team.deleteMany({ where: { id: teamId } }); }
  await prisma.featurePermission.deleteMany({ where: { parentType: "User", parentId: { in: users } } });
  await prisma.notification.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await purgeQaEmployees(prisma, `${TAG}_`);
  const left = (await prisma.employee.count({ where: { id: { in: emps } } })) + (await prisma.user.count({ where: { id: { in: users } } }));
  console.log(`\ncleanup: ${left === 0 ? "nothing left behind" : `${left} record(s) LEFT`}`);
}

(async () => {
  // The two parts share nothing, so they run together.
  const r = await Promise.allSettled([reports(), passwords()]);
  for (const x of r) if (x.status === "rejected") { fail++; console.log("ERROR", x.reason?.stack || x.reason); }
  await cleanup().catch((e) => { fail++; console.log("CLEANUP ERROR", e?.message); });
  console.log(`\n[report dates, password] ${pass} passed, ${fail} failed`);
  await prisma.$disconnect();
  process.exit(fail ? 1 : 0);
})();
