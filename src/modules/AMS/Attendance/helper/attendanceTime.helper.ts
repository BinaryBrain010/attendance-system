import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';

export const PAKISTAN_TIMEZONE = 'Asia/Karachi';

/**
 * Re-anchor a timestamp onto a specific PKT calendar day while keeping its PKT time-of-day.
 * `rowDate` is any instant within (or the start of) the target PKT day; `time` is the timestamp
 * whose wall-clock time we keep. Returns a Date at rowDate's PKT day + time's PKT time-of-day.
 *
 * This is the fix for check-in/check-out being stored on the wrong calendar day (today / the UTC
 * date / the next day): a time entered for a row must live on the ROW'S OWN PKT date.
 */
export function anchorTimeToPktDay(rowDate: Date, time: Date, tz: string = PAKISTAN_TIMEZONE): Date {
  const ymd = formatInTimeZone(rowDate, tz, 'yyyy-MM-dd');
  const hms = formatInTimeZone(time, tz, 'HH:mm:ss.SSS');
  const [y, m, d] = ymd.split('-').map(Number);
  const [hPart, minPart, secMsPart] = hms.split(':');
  const [sPart, msPart] = secMsPart.split('.');
  return fromZonedTime(
    new Date(y, m - 1, d, Number(hPart), Number(minPart), Number(sPart), Number(msPart || 0)),
    tz
  );
}

/**
 * Build the correct check-out instant for a row: anchored to the row's PKT day with the entered
 * time-of-day. An overnight shift is the ONLY case the check-out may land on the next day — detected
 * by the check-out time-of-day being at/before the check-in time-of-day. Never returns "today" or a
 * date more than one day after the row.
 */
export function anchorCheckOutToRow(
  rowDate: Date,
  checkIn: Date | null | undefined,
  checkOutTime: Date,
  tz: string = PAKISTAN_TIMEZONE
): Date {
  let out = anchorTimeToPktDay(rowDate, checkOutTime, tz);
  if (checkIn) {
    const inAnchored = anchorTimeToPktDay(rowDate, new Date(checkIn), tz);
    if (out.getTime() <= inAnchored.getTime()) {
      out = new Date(out.getTime() + 24 * 60 * 60 * 1000); // crossed midnight → overnight shift
    }
  }
  return out;
}

export const MAX_WORKED_HOURS = 24;

export interface WorkedHours {
  /** Raw difference in hours (may be negative or > 24 when the data is bad). */
  hours: number | null;
  /** Both punches present and the span is a plausible 0..24h. */
  valid: boolean;
  /** Impossible span (negative, or more than 24h) — the times are wrong, not the maths. */
  overLimit: boolean;
}

/**
 * Worked hours between two punches. The single source of truth used by the report, PDF and Excel so
 * they never disagree. `overLimit` flags an impossible span (> 24h, e.g. a check-out stored on the
 * wrong day) instead of ever reporting more than a day.
 */
export function computeWorkedHours(checkIn: Date | string | null | undefined, checkOut: Date | string | null | undefined): WorkedHours {
  if (!checkIn || !checkOut) return { hours: null, valid: false, overLimit: false };
  const h = (new Date(checkOut).getTime() - new Date(checkIn).getTime()) / 3_600_000;
  if (!Number.isFinite(h)) return { hours: null, valid: false, overLimit: false };
  if (h < 0 || h > MAX_WORKED_HOURS) return { hours: h, valid: false, overLimit: true };
  return { hours: h, valid: true, overLimit: false };
}

/** Display string for a worked-hours cell: '-' when missing, 'Check times' when impossible, else 1dp. */
export function formatWorkedHours(checkIn: Date | string | null | undefined, checkOut: Date | string | null | undefined): string {
  const w = computeWorkedHours(checkIn, checkOut);
  if (w.hours === null) return '-';
  if (w.overLimit) return 'Check times';
  return w.hours!.toFixed(1);
}

/** Statuses that count as the employee being physically present for the day. */
export const PRESENT_STATUSES = ['PRESENT', 'LATE', 'HALF_DAY'] as const;
export function isPresentStatus(status?: string | null): boolean {
  return status === 'PRESENT' || status === 'LATE' || status === 'HALF_DAY';
}
