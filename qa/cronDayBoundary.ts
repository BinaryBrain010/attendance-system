/**
 * Unit proof for the attendance-cron day/time computation (the getCurrentTimeInPST fix). Verifies that
 * at 23:55 Pakistan time the computed PKT day and hour/minute are correct and INDEPENDENT of the
 * server's local timezone — the old code parsed a PKT wall-clock string as server-local time, which on
 * the UTC-5 prod box rolled the day across midnight. Pure (no server, no DB).
 *   npx ts-node qa/cronDayBoundary.ts
 */
import { getStartOfDayPakistan, getPakistanHourMinute, isSundayPakistan } from "../src/modules/AMS/Attendance/helper/cronTime";

let pass = 0, fail = 0;
function check(label: string, ok: boolean, detail = "") { (ok ? pass++ : fail++); console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  — ${detail}` : ""}`); }

// 2026-12-08T18:55:00Z == 23:55 PKT on Tue 2026-12-08 (the absent-marking moment).
const at2355 = new Date("2026-12-08T18:55:00.000Z");
const hm = getPakistanHourMinute(at2355);
check("23:55 PKT -> hour 23", hm.hour === 23, `hour=${hm.hour}`);
check("23:55 PKT -> minute 55", hm.minute === 55, `minute=${hm.minute}`);
check("23:55 PKT -> PKT day start is Dec 8 (UTC 2026-12-07T19:00:00Z)",
  getStartOfDayPakistan(at2355).toISOString() === "2026-12-07T19:00:00.000Z",
  getStartOfDayPakistan(at2355).toISOString());

// Five minutes later it is 00:05 PKT on Dec 9 — the day must roll forward, not backward.
const at0005 = new Date("2026-12-08T19:05:00.000Z");
const hm2 = getPakistanHourMinute(at0005);
check("00:05 PKT -> hour 0", hm2.hour === 0, `hour=${hm2.hour}`);
check("00:05 PKT next day -> PKT day start is Dec 9 (UTC 2026-12-08T19:00:00Z)",
  getStartOfDayPakistan(at0005).toISOString() === "2026-12-08T19:00:00.000Z",
  getStartOfDayPakistan(at0005).toISOString());

// Independent of server TZ: compare against Intl computed for Asia/Karachi (the ground truth).
const probe = new Date("2026-12-08T18:55:00.000Z");
const intlDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit" }).format(probe); // "2026-12-08"
const computedDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit" }).format(getStartOfDayPakistan(probe));
check("PKT day start maps back to the same Pakistan calendar day", intlDay === computedDay, `${intlDay} vs ${computedDay}`);

// isSundayPakistan agrees with Intl for the same instant.
const isSunIntl = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Karachi", weekday: "short" }).format(at2355) === "Sun";
check("isSundayPakistan matches Intl weekday", isSundayPakistan(at2355) === isSunIntl, `helper=${isSundayPakistan(at2355)} intl=${isSunIntl}`);

console.log(`\n[cronDayBoundary] ${pass} passed, ${fail} failed`);
process.exitCode = fail === 0 ? 0 : 1;
