/**
 * Pure Pakistan-timezone helpers for the attendance cron, with NO side effects (importing this never
 * starts the scheduler), so they can be unit-tested directly.
 *
 * The bug this fixes: the cron used getCurrentTimeInPST(), which builds a Date by parsing a PKT
 * wall-clock STRING in the server's LOCAL timezone. On the prod server (America/New_York, UTC-5) that
 * produced an instant ~10h off real, so getStartOfDayPakistan() landed on the wrong PKT day near the
 * 23:55 boundary. Here the PKT day and PKT hour/minute are computed from the REAL instant via an
 * explicit Asia/Karachi conversion (formatInTimeZone), so they are correct regardless of server TZ.
 */
import { formatInTimeZone, toZonedTime } from "date-fns-tz";

export const PAKISTAN_TIMEZONE = "Asia/Karachi";

/** Start of the given instant's Pakistan day, as the UTC instant stored in the DB (PKT midnight). */
export function getStartOfDayPakistan(date: Date): Date {
  const year = parseInt(formatInTimeZone(date, PAKISTAN_TIMEZONE, "yyyy"), 10);
  const month = parseInt(formatInTimeZone(date, PAKISTAN_TIMEZONE, "MM"), 10) - 1;
  const day = parseInt(formatInTimeZone(date, PAKISTAN_TIMEZONE, "dd"), 10);
  const pakistanMidnight = new Date(Date.UTC(year, month, day, 0, 0, 0, 0));
  pakistanMidnight.setUTCHours(pakistanMidnight.getUTCHours() - 5);
  return pakistanMidnight;
}

/** The wall-clock hour (0-23) and minute (0-59) of the given instant in Pakistan time. */
export function getPakistanHourMinute(date: Date): { hour: number; minute: number } {
  return {
    hour: parseInt(formatInTimeZone(date, PAKISTAN_TIMEZONE, "HH"), 10),
    minute: parseInt(formatInTimeZone(date, PAKISTAN_TIMEZONE, "mm"), 10),
  };
}

/** True when the given instant falls on a Sunday in Pakistan time. */
export function isSundayPakistan(date: Date): boolean {
  return toZonedTime(date, PAKISTAN_TIMEZONE).getDay() === 0;
}
