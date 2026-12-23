import prisma from "../../../../core/models/base.model";
import { startOfDay, endOfDay, parseISO } from 'date-fns';
import { toZonedTime, formatInTimeZone, fromZonedTime } from 'date-fns-tz';
import { Attendance } from "../types/Attendance";
import {
  formatTime,
  getCurrentTimeInPST,
} from "../../../../helper/date.helper";

import { AttendanceStatus, Employee } from "@prisma/client";
import { convertToPST } from "../helper/date.helper";
import { anchorTimeToPktDay, anchorCheckOutToRow } from "../helper/attendanceTime.helper";

// Pakistan timezone constant
const PAKISTAN_TIMEZONE = 'Asia/Karachi';

// Admin user ID constant
const ADMIN_USER_ID = "58c55d6a-910c-46f8-a422-4604bea6cd15";

// Helper function to get username from userId
async function getUpdatedByName(updatedBy: string | null): Promise<string | null> {
  if (!updatedBy) {
    return null;
  }
  
  if (updatedBy === ADMIN_USER_ID) {
    return "Admin";
  }
  
  try {
    const user = await prisma.user.findUnique({
      where: { id: updatedBy },
      select: { username: true },
    });
    
    return user?.username || null;
  } catch (error) {
    console.error(`Error fetching username for userId ${updatedBy}:`, error);
    return null;
  }
}

// Helper function to get start of day in Pakistan timezone, then convert to UTC for database query
function getStartOfDayPakistan(date: Date): Date {
  // Get the date components in Pakistan timezone
  const year = parseInt(formatInTimeZone(date, PAKISTAN_TIMEZONE, 'yyyy'));
  const month = parseInt(formatInTimeZone(date, PAKISTAN_TIMEZONE, 'MM')) - 1; // Month is 0-indexed
  const day = parseInt(formatInTimeZone(date, PAKISTAN_TIMEZONE, 'dd'));
  
  // Create a date object representing 00:00:00 in Pakistan timezone
  // We create it as if it were UTC, then adjust
  const pakistanMidnight = new Date(Date.UTC(year, month, day, 0, 0, 0, 0));
  
  // Pakistan is UTC+5, so 00:00:00 PKT = 19:00:00 previous day UTC
  // We need to subtract 5 hours from the UTC representation
  pakistanMidnight.setUTCHours(pakistanMidnight.getUTCHours() - 5);
  
  return pakistanMidnight;
}

// Helper function to get end of day in Pakistan timezone, then convert to UTC for database query
function getEndOfDayPakistan(date: Date): Date {
  // Get the date components in Pakistan timezone
  const year = parseInt(formatInTimeZone(date, PAKISTAN_TIMEZONE, 'yyyy'));
  const month = parseInt(formatInTimeZone(date, PAKISTAN_TIMEZONE, 'MM')) - 1; // Month is 0-indexed
  const day = parseInt(formatInTimeZone(date, PAKISTAN_TIMEZONE, 'dd'));
  
  // Create a date object representing 23:59:59.999 in Pakistan timezone
  const pakistanEndOfDay = new Date(Date.UTC(year, month, day, 23, 59, 59, 999));
  
  // Pakistan is UTC+5, so 23:59:59.999 PKT = 18:59:59.999 same day UTC
  // We need to subtract 5 hours from the UTC representation
  pakistanEndOfDay.setUTCHours(pakistanEndOfDay.getUTCHours() - 5);
  
  return pakistanEndOfDay;
}

/**
 * Parse a date/datetime string as local time in the given timezone (e.g. Asia/Karachi).
 * Use this so Vercel (or any server) timezone never affects attendance.
 * - "YYYY-MM-DD" → start of that day in timezone
 * - "YYYY-MM-DDTHH:mm:ss" or with .sss (no Z or offset) → that moment in timezone
 * - If string has 'Z' or ends with +/-offset, parse as UTC and return as-is.
 */
function parseInSystemTimezone(value: string | Date | null | undefined, timezone: string): Date | null {
  if (value == null) return null;
  if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
  const s = String(value).trim();
  if (!s) return null;
  const hasOffset = /Z|[+-]\d{2}:?\d{2}$/.test(s);
  if (hasOffset) return new Date(s);
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(s);
  if (dateOnly) {
    const [y, m, d] = s.split('-').map(Number);
    return fromZonedTime(new Date(y, m - 1, d, 0, 0, 0, 0), timezone);
  }
  const dateTime = s.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?/);
  if (dateTime) {
    const [, y, mo, d, h, min, sec, ms] = dateTime;
    const msNum = ms ? parseInt(ms.padEnd(3, '0').slice(0, 3), 10) : 0;
    return fromZonedTime(new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(min), Number(sec), msNum), timezone);
  }
  return new Date(s);
}

// import { FaceComparisonService } from "../../Face-api/services/face-api.service";
function formatDate(date: Date): string {
  return new Intl.DateTimeFormat('en-US', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  })
    .format(date)
    .replace(/ /g, '/'); // Converts "07 May 2025" to "07/May/2025"
}

// Helper function to format time as HH:MM (24-hour)
function formatCommentTime(date: Date | null): string {
  if (!date) return 'no check-in time';
  return new Intl.DateTimeFormat('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date); // e.g., "14:30"
}

const attendanceModel = prisma.$extends({
  model: {
    attendance: {
      async checkAttendance(
        employeeId: string,
        status: AttendanceStatus,
        date?: Date,
        userId?: string
      ) {
        // Check unit-based access control if userId is provided
        if (userId) {
          const { getAccessibleEmployeeIds } = await import('../../Unit/helper/unitAccess.helper');
          const accessibleEmployeeIds = await getAccessibleEmployeeIds(userId, 'attendance');
          
          // If null, user has supervisor permission (access all)
          // If empty array, user has no access
          // If array with IDs, check if employee is in the list
          if (accessibleEmployeeIds !== null) {
            if (accessibleEmployeeIds.length === 0 || !accessibleEmployeeIds.includes(employeeId)) {
              const { ForbiddenError } = await import('../../../../core/errors/app.error');
              throw new ForbiddenError('You don\'t have permission to check attendance for this employee. You can only check attendance for employees in your assigned unit(s).');
            }
          }
        }

        // Use Pakistan timezone for date filtering
        const targetDate = date ? new Date(date) : new Date();
        const todayStart = getStartOfDayPakistan(targetDate);
        const todayEnd = getEndOfDayPakistan(targetDate);

        const employee: Employee = await prisma.employee.gpFindById(employeeId);
        const existingAttendance: any = await prisma.attendance.findFirst({
          where: {
            employeeId: employeeId,
            date: {
              gte: todayStart,
              lt: todayEnd,
            },
          },
        });

        const employeeName = `${employee.name} ${employee.surname}`;

        if (existingAttendance && existingAttendance.status === "ON_LEAVE") {
          return {
            success: true,
            status: existingAttendance.status,
            message: `${employeeName} is on Leave`,
          };
        }

        if (existingAttendance && existingAttendance.status === "LATE") {
          return {
            success: true,
            status: existingAttendance.status,
            message: `${employeeName} is late `,
          };
        }

        if (existingAttendance && (existingAttendance.status === "PRESENT" || existingAttendance.status === "LATE")) {
          if (existingAttendance.checkIn && !existingAttendance.checkOut) {
            return {
              success: true,
              status: existingAttendance.status,
              message: `${employeeName} has checked in at: ${formatTime(
                convertToPST(existingAttendance.checkIn).toString()
              )} and has not checked out.\nDo you want to check out ${employeeName}?`,
            };
          }
          if (existingAttendance.checkOut && existingAttendance.checkIn) {
            return {
              success: true,
              status: existingAttendance.status,
              message: `${employeeName} has already checked in at: ${formatTime(
                convertToPST(existingAttendance.checkIn).toString()
              )} and checked out at: ${formatTime(
                convertToPST(existingAttendance.checkOut).toString()
              )}`,
            };
          }
        }

        if (existingAttendance && existingAttendance.status === "ABSENT") {
          return {
            success: true,
            status: existingAttendance.status,
            message: `${employeeName} is absent.`,
          };
        }

        // No attendance for today: show "not checked in" and mention absent marking if applicable
        let notMarkedMessage = `${employeeName} has not checked in yet! Do you want to mark attendance for ${employeeName} as ${status}?`;
        try {
          const SystemConfigService = (await import('../../SystemConfig/services/systemConfig.service')).default;
          const { hour, minute } = await SystemConfigService.getAbsentMarkingTime();
          const absentTimeStr = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
          notMarkedMessage += `\nIf not marked, ${employeeName} will be marked absent at ${absentTimeStr}.`;
        } catch {
          // If config unavailable, keep message without absent note
        }

        return {
          success: true,
          status: null,
          message: notMarkedMessage,
        };
      },
 

      async getSpecificAttendances(type: any, employeeId: string) {
        // console.log(type);
        const data = await prisma.attendance.findMany({
          where: {
            employeeId: employeeId,
            status: type,
            isDeleted: null,
          },
          select: {
            date: true,
          },
        });

        return data;
      },
  
      
      // Helper function to generate comment based on status
       generateComment(
        employee: Employee,
        status: string,
        date: Date,
        checkIn: any,
        checkOut: any
      ): string {
        const employeeName = `${employee.name} ${employee.surname}`;
        const formattedDate = formatDate(date);
      
        switch (status) {
          case 'PRESENT':
            return `${employeeName} was present on ${formattedDate} and checked in at ${formatCommentTime(
              checkIn
            )} and checked out at ${formatCommentTime(checkOut)}`;
          case 'ABSENT':
            return `${employeeName} was absent on ${formattedDate}`;
          case 'LATE':
            return `${employeeName} was late on ${formattedDate} and checked in at ${formatCommentTime(checkIn)}`;
          case 'ON_LEAVE':
            return `${employeeName} was on leave on ${formattedDate}`;
          case 'HALF_DAY':
            return `${employeeName} worked half day on ${formattedDate} and checked in at ${formatCommentTime(
              checkIn
            )} and checked out at ${formatCommentTime(checkOut)}`;
          case 'HOLIDAYS':
            return `${employeeName} was on holiday on ${formattedDate}`;
          default:
            return 'No comment available';
        }
      },
      
      // Method to mark attendance
      async markAttendance(attendanceData: Attendance & { createdByUserId?: string; updatedByUserId?: string; createLeaveRequest?: boolean; leaveType?: string; leaveReason?: string }) {
        // Use database transaction to prevent race conditions
        return await prisma.$transaction(async (tx: any) => {
          // Extract audit trail fields and leave-related fields. `mode` (ENTRY/EXIT) is a scan-intent
          // hint from the face scanner — it is NOT a column, so pull it out of attendanceFields.
          const { createdByUserId, updatedByUserId, createLeaveRequest, leaveType, leaveReason, mode: rawMode, ...attendanceFields } = attendanceData as any;
          const scanMode: 'ENTRY' | 'EXIT' | null =
            rawMode === 'ENTRY' || rawMode === 'EXIT' ? rawMode : null;
          const shouldClearTimes = (status?: string | null) =>
            status === "ABSENT" || status === "ON_LEAVE";
          
          // Check unit-based access control if userId is provided
          if (createdByUserId) {
            const { getAccessibleEmployeeIds } = await import('../../Unit/helper/unitAccess.helper');
            const accessibleEmployeeIds = await getAccessibleEmployeeIds(createdByUserId, 'attendance');
            
            // If null, user has supervisor permission (access all)
            // If empty array, user has no access
            // If array with IDs, check if employee is in the list
            if (accessibleEmployeeIds !== null) {
              if (accessibleEmployeeIds.length === 0 || !accessibleEmployeeIds.includes(attendanceFields.employeeId)) {
                const { ForbiddenError } = await import('../../../../core/errors/app.error');
                throw new ForbiddenError('You don\'t have permission to mark attendance for this employee. You can only mark attendance for employees in your assigned unit(s).');
              }
            }
          }

          // Use system timezone (e.g. Asia/Karachi) so Vercel/frontend and New York server never conflict
          const SystemConfigService = (await import('../../SystemConfig/services/systemConfig.service')).default;
          const config = await SystemConfigService.getConfig();
          const systemTimezone = config.timezone ?? PAKISTAN_TIMEZONE;

          let targetDate: Date;
          const dateOnlyStr = typeof attendanceFields.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(String(attendanceFields.date).trim());
          if (attendanceFields.date != null && dateOnlyStr) {
            const parsed = parseInSystemTimezone(attendanceFields.date, systemTimezone);
            targetDate = parsed ?? new Date();
          } else {
            targetDate = attendanceFields.date ? new Date(attendanceFields.date) : new Date();
          }
          const todayStart = getStartOfDayPakistan(targetDate);
          const todayEnd = getEndOfDayPakistan(targetDate);
        
          const employee = await tx.employee.findUnique({
            where: { id: attendanceFields.employeeId },
          });
        
          if (!employee) {
            const { NotFoundError } = await import('../../../../core/errors/app.error');
            throw new NotFoundError(`Employee with ID ${attendanceFields.employeeId}`);
          }
        
          // Normalize the date to start of day in Pakistan timezone for consistent storage
          const normalizedDate = dateOnlyStr && attendanceFields.date != null
            ? (parseInSystemTimezone(attendanceFields.date, systemTimezone) ?? getStartOfDayPakistan(targetDate))
            : getStartOfDayPakistan(targetDate);

          // Parse check-in in system timezone so server (e.g. New York) never misinterprets "14:12" as local
          const rawCheckIn = attendanceFields.checkIn;
          const normalizedCheckIn: Date | null = rawCheckIn == null
            ? null
            : parseInSystemTimezone(rawCheckIn, systemTimezone) ?? (rawCheckIn instanceof Date ? rawCheckIn : new Date(rawCheckIn));
          
          // Check for existing attendance within the same day (Pakistan timezone)
          const existingAttendance = await tx.attendance.findFirst({
            where: {
              employeeId: attendanceFields.employeeId,
              date: {
                gte: todayStart,
                lt: todayEnd,
              },
              isDeleted: null, // Only check non-deleted records
            },
          });
        
          if (existingAttendance) {
            // Prepare previous update record for audit trail
            const existingAttendanceWithAudit = existingAttendance as any;
            const previousUpdate = {
              data: {
                status: existingAttendance.status,
                checkIn: existingAttendance.checkIn,
                checkOut: existingAttendance.checkOut,
                comment: existingAttendance.comment,
                location: existingAttendance.location,
                date: existingAttendance.date,
              },
              updatedBy: existingAttendanceWithAudit.updatedBy || null,
              updatedAt: existingAttendance.updatedAt || new Date(),
            };

            // Get existing previousUpdates  array or initialize empty array
            const existingPreviousUpdates = (existingAttendanceWithAudit.previousUpdates as any[]) || [];

            // Add current state to previousUpdates and keep only last 3
            const updatedPreviousUpdates = [previousUpdate, ...existingPreviousUpdates].slice(0, 3);

            // A re-mark on a day that already has an OPEN check-in (checkIn set, no checkOut) is a
            // CHECK-OUT — whatever the stored status. The kiosk/app always posts status=PRESENT,
            // checkIn=<now> and no checkOut, and relies on the server to recognise the second tap as a
            // check-out. For PRESENT/LATE we keep the original behaviour exactly. For any other status
            // (e.g. HALF_DAY) we additionally require that the incoming punch carries no explicit
            // checkOut and is at/after the stored check-in, so an admin bulk re-mark (whose checkIn is
            // the day start, before the real punch) is never mistaken for a check-out. Without this,
            // a HALF_DAY row's check-out tap fell through to the status-change branch below and its
            // time was written into checkIn instead of checkOut.
            const existingHasOpenPunch = !!existingAttendance.checkIn && !existingAttendance.checkOut;
            const incomingIsLaterPunch =
              normalizedCheckIn != null && existingAttendance.checkIn != null &&
              normalizedCheckIn.getTime() >= new Date(existingAttendance.checkIn).getTime();
            // An explicit EXIT-mode scan is ALWAYS a check-out, whatever the stored state. Otherwise
            // keep the auto-detection: an open check-in (checkIn set, no checkOut) is a check-out for
            // PRESENT/LATE, or for any status when the incoming punch is later and carries no explicit
            // checkOut (so an admin bulk re-mark with a day-start checkIn is never mistaken for one).
            const treatAsCheckout =
              scanMode === 'EXIT' ||
              (existingHasOpenPunch && (
                existingAttendance.status === "PRESENT" ||
                existingAttendance.status === "LATE" ||
                (attendanceFields.checkOut == null && incomingIsLaterPunch)
              ));
            // If attendance already exists with an open check-in, mark it as a checkout
            if (treatAsCheckout) {
              // Record the actual punch time the client sent (the kiosk posts the tap time as
              // `checkIn`); fall back to server-now only when none was supplied. Using the real tap
              // time keeps the check-out accurate even if the mark is synced/processed a bit later.
              const tapTime = normalizedCheckIn ?? new Date();
              const storedCheckIn = existingAttendance.checkIn
                ? (existingAttendance.checkIn instanceof Date ? existingAttendance.checkIn : new Date(existingAttendance.checkIn))
                : null;
              const storedCheckOut = existingAttendance.checkOut
                ? (existingAttendance.checkOut instanceof Date ? existingAttendance.checkOut : new Date(existingAttendance.checkOut))
                : null;
              // Anchor the tap to the ROW'S OWN PKT day (never today / next day); overnight shifts are
              // the only case the check-out rolls to the next day (handled inside anchorCheckOutToRow).
              const anchoredTap = anchorCheckOutToRow(normalizedDate, storedCheckIn, tapTime, systemTimezone);
              // Never move an already-recorded check-out earlier: keep the latest departure seen.
              const checkOutTime = storedCheckOut && storedCheckOut.getTime() > anchoredTap.getTime() ? storedCheckOut : anchoredTap;
              let checkoutComment = attendanceFields.comment || existingAttendance.comment || '';

              // No stored check-in to pair with (e.g. an EXIT scan on a day whose morning entry was
              // never captured): record the check-out and flag the row MISSING_CHECKIN for HR. Never
              // fabricate a check-in from the exit time.
              if (!storedCheckIn) {
                const updatedAttendance = await tx.attendance.update({
                  where: { id: existingAttendance.id },
                  data: {
                    checkOut: checkOutTime,
                    checkIn: null,
                    status: 'MISSING_CHECKIN',
                    comment: checkoutComment ? `${checkoutComment}; Check-in missing` : 'Exit scan — check-in missing',
                    updatedBy: updatedByUserId || null,
                    updatedAt: new Date(),
                    previousUpdates: updatedPreviousUpdates,
                  } as any,
                });
                return {
                  success: true,
                  message: `Check-out recorded (check-in missing) for ${employee.name} ${employee.surname}!`,
                  data: updatedAttendance,
                };
              }

              const checkInTime = storedCheckIn;
              let effectiveStatus = existingAttendance.status as string;
              // A row that was flagged MISSING_CHECKIN but now has a real check-in should no longer be
              // half-day-by-lateness; fall back to PRESENT before the hours recompute below.
              if (effectiveStatus === 'MISSING_CHECKIN') effectiveStatus = 'PRESENT';

              try {
                const { getShiftEndOnDate } = await import('../../SystemConfig/helper/attendanceStatus.helper');
                const SystemConfigService = (await import('../../SystemConfig/services/systemConfig.service')).default;
                const shiftEnd = await getShiftEndOnDate(tx, attendanceFields.employeeId, normalizedDate);
                const earlyGraceMinutes = await SystemConfigService.getEarlyCheckOutGraceMinutes();

                if (shiftEnd && earlyGraceMinutes >= 0) {
                  const graceThreshold = new Date(shiftEnd.getTime() - earlyGraceMinutes * 60 * 1000);
                  if (checkOutTime < graceThreshold) {
                    checkoutComment = checkoutComment
                      ? `${checkoutComment}; Early check-out`
                      : 'Early check-out';
                  }
                }

                // Half-day vs full day: if hours worked < halfDayThresholdHours, mark as HALF_DAY
                const halfDayThresholdHours = await SystemConfigService.getHalfDayThresholdHours();
                const hoursWorked = (checkOutTime.getTime() - checkInTime.getTime()) / (60 * 60 * 1000);
                if (hoursWorked < halfDayThresholdHours) {
                  effectiveStatus = 'HALF_DAY';
                }
              } catch (e) {
                // If config/shift lookup fails, leave comment and status as-is
              }

              const updatedAttendance = await tx.attendance.update({
                where: { id: existingAttendance.id },
                data: {
                  checkOut: checkOutTime,
                  status: effectiveStatus,
                  comment: checkoutComment,
                  updatedBy: updatedByUserId || null,
                  updatedAt: new Date(),
                  previousUpdates: updatedPreviousUpdates,
                } as any,
              });
              return {
                success: true,
                message: `Check-out marked successfully for ${employee.name} ${employee.surname}!`,
                data: updatedAttendance,
              };
            }
        
            // If checkOut already exists, update the attendance if needed
            if (attendanceFields.status && attendanceFields.status !== existingAttendance.status) {
              // A status change (incl. ABSENT / ON_LEAVE / HALF_DAY) NEVER clears an existing punch —
              // it changes status only and keeps checkIn/checkOut. Only a direct edit or an approved
              // request (via gpUpdate's clearCheckIn/clearCheckOut) may remove a stored time.
              const updatedAttendance = await tx.attendance.update({
                where: { id: existingAttendance.id },
                data: {
                  status: attendanceFields.status,
                  // Preserve the stored punch. A status/comment re-mark — including the kiosk's
                  // status=PRESENT, checkIn=<now> re-tap on a row that is NOT a clean open PRESENT/LATE
                  // (e.g. already checked out, or HALF_DAY) — must NOT overwrite the real check-in/out.
                  // Keep the stored value and fill from the incoming payload only when nothing is stored
                  // yet. Clearing a time is done solely via the direct-edit path (gpUpdate's
                  // clearCheckIn/clearCheckOut). This was the bug: `sent || stored` let a later re-tap
                  // time replace the morning check-in.
                  checkIn: existingAttendance.checkIn ?? attendanceFields.checkIn ?? null,
                  checkOut: existingAttendance.checkOut ?? attendanceFields.checkOut ?? null,
                  comment: attendanceFields.comment || existingAttendance.comment || '',
                  location: attendanceFields.location || existingAttendance.location,
                  updatedBy: updatedByUserId || null,
                  updatedAt: new Date(),
                  previousUpdates: updatedPreviousUpdates,
                } as any,
              });

              // If status changed to ON_LEAVE and createLeaveRequest is true, create a leave request
              if (attendanceFields.status === 'ON_LEAVE' && createLeaveRequest) {
                try {
                  const leaveReqModel = (await import('../../Leaves/models/leaveReq.model')).default;
                  
                  const leaveRequestData: any = {
                    employeeId: attendanceFields.employeeId,
                    startDate: normalizedDate,
                    endDate: normalizedDate,
                    status: 'APPROVED',
                    reason: leaveReason || 'Leave marked during attendance update',
                    leaveType: leaveType || 'CASUAL',
                  };

                  // Idempotent: links to an existing leave for this date instead of duplicating.
                  await leaveReqModel.leaveRequest.gpEnsureForDate(leaveRequestData);
                } catch (error) {
                  console.warn('Leave link skipped during attendance update:', (error as any)?.message || error);
                }
              }

              return {
                success: true,
                message: `Attendance updated successfully for ${employee.name} ${employee.surname}!`,
                data: updatedAttendance,
              };
            }
        
            // If checkOut already exists and no changes needed
            return {
              success: true,
              message: `Attendance already marked, including check-out for ${employee.name} ${employee.surname}`,
              data: existingAttendance,
            };
          }
        
          // ----- Exit / missed-morning handling when the day has NO row yet -----
          // A departure scan (mode EXIT), or — when no mode is sent — a FIRST punch that lands within
          // 2h of the employee's shift end, is a CHECK-OUT with no check-in. Record checkOut and flag
          // the row MISSING_CHECKIN for HR instead of inventing a very-late HALF_DAY check-in.
          // Evening/night shifts are unaffected: their shift end is late, so a normal arrival is well
          // before (shiftEnd - 2h) and is still treated as a check-in. If no shift is configured the
          // guard cannot run, so we fall through to the normal check-in path.
          const tapForCreate = normalizedCheckIn ?? new Date();
          let isExitWithoutCheckIn = scanMode === 'EXIT';
          if (!isExitWithoutCheckIn && scanMode == null && attendanceFields.status === 'PRESENT' && attendanceFields.checkOut == null) {
            try {
              // Use the overnight-aware shift end (relative to the tap): for a night shift (e.g.
              // 22:00–06:00) this resolves to the NEXT day's 06:00, so a normal 22:00 arrival is well
              // before (shiftEnd - 2h) and is correctly treated as a check-in, not a missed check-out.
              const { getShiftEndForAbsentCheck } = await import('../../SystemConfig/helper/attendanceStatus.helper');
              const shiftEnd = await getShiftEndForAbsentCheck(tx, attendanceFields.employeeId, normalizedDate, tapForCreate);
              if (shiftEnd) {
                const guardStart = new Date(shiftEnd.getTime() - 2 * 60 * 60 * 1000);
                if (tapForCreate.getTime() >= guardStart.getTime()) {
                  isExitWithoutCheckIn = true;
                }
              }
            } catch (e) {
              // No shift/config: cannot apply the guard — treat as a normal check-in below.
            }
          }
          if (isExitWithoutCheckIn && !shouldClearTimes(attendanceFields.status)) {
            const missComment = attendanceFields.comment ? `${attendanceFields.comment}; Check-in missing` : 'Exit scan — check-in missing';
            const missData = {
              ...attendanceFields,
              status: 'MISSING_CHECKIN',
              date: normalizedDate,
              checkIn: null,
              checkOut: tapForCreate,
              comment: missComment,
              createdBy: createdByUserId || null,
              previousUpdates: [],
            } as any;
            try {
              const created = await tx.attendance.create({ data: missData });
              return {
                success: true,
                message: `Check-out recorded (check-in missing) for ${employee.name} ${employee.surname}!`,
                data: created,
              };
            } catch (e: any) {
              if (e?.code !== 'P2002') throw e;
              // Lost the day-guard race (e.g. the absent-cron created a row this instant). Attach the
              // check-out to the winning row if it has none.
              const winner = await tx.attendance.findFirst({
                where: { employeeId: attendanceFields.employeeId, date: { gte: todayStart, lt: todayEnd }, isDeleted: null },
              });
              if (!winner) throw e;
              if (!winner.checkOut) {
                const upd = await tx.attendance.update({
                  where: { id: winner.id },
                  data: {
                    checkOut: tapForCreate,
                    status: winner.checkIn ? winner.status : 'MISSING_CHECKIN',
                    comment: missComment,
                    updatedBy: updatedByUserId || null,
                    updatedAt: new Date(),
                  } as any,
                });
                return {
                  success: true,
                  message: `Check-out recorded (check-in missing) for ${employee.name} ${employee.surname}!`,
                  data: upd,
                };
              }
              return { success: true, message: `Attendance already marked for ${employee.name} ${employee.surname}`, data: winner };
            }
          }

          // If no existing attendance, resolve PRESENT vs LATE using shift + system config
          let effectiveStatus = attendanceFields.status;
          if (effectiveStatus === 'PRESENT' && !shouldClearTimes(effectiveStatus)) {
            const checkInForCompare = normalizedCheckIn ?? new Date();
            try {
              const { getEffectiveStatusForCheckIn } = await import('../../SystemConfig/helper/attendanceStatus.helper');
              effectiveStatus = await getEffectiveStatusForCheckIn(
                tx,
                attendanceFields.employeeId,
                normalizedDate,
                checkInForCompare
              );
            } catch (e) {
              // If helper fails (e.g. no shift/config), keep PRESENT
            }
          }

          // If no existing attendance, proceed to create with normalized date
          const clearTimesOnCreate = shouldClearTimes(effectiveStatus);
          // A check-in is only fabricated (server-now) for a genuine presence mark. For a non-worked
          // status created WITHOUT a check-in (e.g. the 23:55 absent/holiday cron), never stamp the run
          // time as a check-in — that was the "HOLIDAYS shows 11:55 PM" bug. A supplied check-in is
          // anchored to the row's own PKT day.
          const presenceCreate = effectiveStatus === 'PRESENT' || effectiveStatus === 'LATE' || effectiveStatus === 'HALF_DAY';
          const createData = {
            ...attendanceFields,
            status: effectiveStatus,
            date: normalizedDate, // Use normalized date (start of day in Pakistan timezone)
            checkIn: clearTimesOnCreate
              ? null
              : normalizedCheckIn
                ? anchorTimeToPktDay(normalizedDate, normalizedCheckIn, systemTimezone)
                : (presenceCreate ? new Date() : null),
            comment: attendanceFields.comment || '',
            createdBy: createdByUserId || null,
            previousUpdates: [],
          } as any;
          let newAttendance;
          try {
            newAttendance = await tx.attendance.create({ data: createData });
          } catch (e: any) {
            // Lost a race to a concurrent writer (e.g. the absent-cron) for this employee+day: the
            // findFirst above saw nothing, both tried to create, and the unique day guard rejected the
            // loser. Re-fetch the row that won and reconcile — if ours is a real presence (has a
            // check-in) and theirs is an auto ABSENT/leave/holiday, upgrade it instead of duplicating.
            if (e?.code !== 'P2002') throw e;
            const winner = await tx.attendance.findFirst({
              where: { employeeId: attendanceFields.employeeId, date: { gte: todayStart, lt: todayEnd }, isDeleted: null },
            });
            if (!winner) throw e;
            if (createData.checkIn && ['ABSENT', 'ON_LEAVE', 'HOLIDAYS'].includes(winner.status)) {
              newAttendance = await tx.attendance.update({
                where: { id: winner.id },
                data: {
                  status: effectiveStatus,
                  checkIn: createData.checkIn,
                  checkOut: createData.checkOut ?? null,
                  comment: createData.comment,
                  location: createData.location ?? winner.location,
                  updatedBy: updatedByUserId || null,
                  updatedAt: new Date(),
                } as any,
              });
            } else {
              newAttendance = winner;
            }
          }

          // If status is ON_LEAVE and createLeaveRequest is true, create a leave request
          if (attendanceFields.status === 'ON_LEAVE' && createLeaveRequest) {
            try {
              // Import leave request model dynamically to avoid circular dependency
              const leaveReqModel = (await import('../../Leaves/models/leaveReq.model')).default;
              
              // Create leave request for the same date
              const leaveRequestData: any = {
                employeeId: attendanceFields.employeeId,
                startDate: normalizedDate,
                endDate: normalizedDate,
                status: 'APPROVED', // Auto-approve when marked during attendance
                reason: leaveReason || 'Leave marked during attendance',
                leaveType: leaveType || 'CASUAL',
              };

              // Create the leave request (this will automatically link to leave allocation if configured)
              // Idempotent: links to an existing leave for this date instead of duplicating.
              await leaveReqModel.leaveRequest.gpEnsureForDate(leaveRequestData);
            } catch (error) {
              console.warn('Leave link skipped during attendance marking:', (error as any)?.message || error);
              // Don't fail the attendance marking if leave request creation fails
            }
          }
        
          return {
            success: true,
            message: `Attendance marked successfully for ${employee.name} ${employee.surname}!`,
            data: newAttendance,
          };
        });
      },

      // Bulk mark leave for selected employees
      async bulkMarkLeave(
        employeeIds: string[],
        date: Date,
        leaveType?: string,
        reason?: string,
        createLeaveRequest?: boolean,
        createdByUserId?: string
      ): Promise<any> {
        // Check unit-based access control if userId is provided
        let accessibleEmployeeIds: string[] | null = null;
        if (createdByUserId) {
          const { getAccessibleEmployeeIds } = await import('../../Unit/helper/unitAccess.helper');
          accessibleEmployeeIds = await getAccessibleEmployeeIds(createdByUserId, 'attendance');
          
          // If null, user has supervisor permission (access all)
          // If empty array, user has no access
          // If array with IDs, filter employeeIds to only include accessible ones
          if (accessibleEmployeeIds !== null) {
            if (accessibleEmployeeIds.length === 0) {
              return {
                success: false,
                message: `You don't have permission to mark attendance. You are not assigned to any units.`,
                total: 0,
                successful: 0,
                failed: 0,
                results: [],
              };
            }
            // Filter employeeIds to only include accessible ones
            employeeIds = employeeIds.filter(id => accessibleEmployeeIds!.includes(id));
            if (employeeIds.length === 0) {
              return {
                success: false,
                message: `None of the selected employees are in your assigned unit(s).`,
                total: 0,
                successful: 0,
                failed: 0,
                results: [],
              };
            }
          }
        }

        const normalizedDate = getStartOfDayPakistan(date);
        const dateStart = new Date(normalizedDate);
        dateStart.setHours(0, 0, 0, 0);
        const dateEnd = new Date(normalizedDate);
        dateEnd.setHours(23, 59, 59, 999);

        const results = [];

        for (const employeeId of employeeIds) {
          try {
            // Check if employee exists
            const employee = await prisma.employee.findUnique({
              where: { id: employeeId, isDeleted: null },
            });

            if (!employee) {
              results.push({
                employeeId,
                success: false,
                message: `Employee not found`,
              });
              continue;
            }

            // Check if attendance already exists
            const existingAttendance = await prisma.attendance.findFirst({
              where: {
                employeeId,
                date: {
                  gte: dateStart,
                  lte: dateEnd,
                },
                isDeleted: null,
              },
            });

            if (existingAttendance) {
              // Update existing attendance to ON_LEAVE
              const updatedAttendance = await prisma.attendance.update({
                where: { id: existingAttendance.id },
                data: {
                  status: AttendanceStatus.ON_LEAVE,
                  comment: reason || existingAttendance.comment || '',
                  updatedBy: createdByUserId || null,
                  updatedAt: new Date(),
                } as any,
              });

              results.push({
                employeeId,
                employeeName: `${employee.name} ${employee.surname}`,
                success: true,
                message: `Leave marked successfully`,
                data: updatedAttendance,
              });
            } else {
              // Create new attendance record as ON_LEAVE
              let newAttendance;
              try {
                newAttendance = await prisma.attendance.create({
                  data: {
                    employeeId,
                    date: normalizedDate,
                    status: AttendanceStatus.ON_LEAVE,
                    comment: reason || '',
                    createdBy: createdByUserId || null,
                    createdAt: new Date(),
                  } as any,
                });
              } catch (e: any) {
                // Day guard: a row already exists for this employee+day (race). Update it to ON_LEAVE.
                if (e?.code !== 'P2002') throw e;
                const w = await prisma.attendance.findFirst({
                  where: { employeeId, date: { gte: dateStart, lte: dateEnd }, isDeleted: null },
                });
                if (!w) throw e;
                newAttendance = await prisma.attendance.update({
                  where: { id: w.id },
                  data: { status: AttendanceStatus.ON_LEAVE, comment: reason || w.comment || '', updatedBy: createdByUserId || null, updatedAt: new Date() } as any,
                });
              }

              results.push({
                employeeId,
                employeeName: `${employee.name} ${employee.surname}`,
                success: true,
                message: `Leave marked successfully`,
                data: newAttendance,
              });
            }

            // If createLeaveRequest is true, create a leave request
            if (createLeaveRequest) {
              try {
                const leaveReqModel = (await import('../../Leaves/models/leaveReq.model')).default;
                
                const leaveRequestData: any = {
                  employeeId,
                  startDate: normalizedDate,
                  endDate: normalizedDate,
                  status: 'APPROVED',
                  reason: reason || 'Bulk leave marking',
                  leaveType: leaveType || 'CASUAL',
                };

                // Idempotent: links to an existing leave for this date instead of duplicating.
                await leaveReqModel.leaveRequest.gpEnsureForDate(leaveRequestData);
              } catch (error) {
                console.warn(`Leave link skipped for employee ${employeeId}:`, (error as any)?.message || error);
              }
            }
          } catch (error: any) {
            results.push({
              employeeId,
              success: false,
              message: error.message || 'Error marking leave',
            });
          }
        }

        return {
          success: true,
          message: `Bulk leave marking completed`,
          total: employeeIds.length,
          successful: results.filter(r => r.success).length,
          failed: results.filter(r => !r.success).length,
          results,
        };
      },

      // Bulk mark attendance for selected employees
      async bulkMarkAttendance(
        employeeIds: string[],
        status: AttendanceStatus,
        date: Date,
        options?: {
          checkIn?: Date | null;
          checkOut?: Date | null;
          location?: string;
          comment?: string;
          createLeaveRequest?: boolean;
          leaveType?: string;
          leaveReason?: string;
        },
        createdByUserId?: string
      ): Promise<any> {
        if (!employeeIds || employeeIds.length === 0) {
          return {
            success: false,
            message: "employeeIds array is required and must not be empty",
            total: 0,
            successful: 0,
            failed: 0,
            results: [],
          };
        }

        const results: any[] = [];
        let successful = 0;
        let failed = 0;

        for (const employeeId of employeeIds) {
          try {
            const attendancePayload: any = {
              employeeId,
              date,
              status,
              checkIn:
                options?.checkIn !== undefined
                  ? options.checkIn
                  : status === "PRESENT"
                  ? date
                  : null,
              checkOut: options?.checkOut ?? null,
              location: options?.location || "",
              comment: options?.comment || "",
              createLeaveRequest: options?.createLeaveRequest,
              leaveType: options?.leaveType,
              leaveReason: options?.leaveReason,
              createdByUserId,
              updatedByUserId: createdByUserId,
            };

            const result = await this.markAttendance(attendancePayload);
            if (result?.success === false) {
              failed += 1;
              results.push({
                employeeId,
                success: false,
                message: result?.message || "Failed to mark attendance",
              });
              continue;
            }

            successful += 1;
            results.push({
              employeeId,
              success: true,
              message: result?.message || "Attendance marked successfully",
              data: result?.data,
            });
          } catch (error: any) {
            failed += 1;
            results.push({
              employeeId,
              success: false,
              message: error?.message || "Failed to mark attendance",
            });
          }
        }

        return {
          success: failed === 0,
          message: `Bulk attendance completed. ${successful}/${employeeIds.length} succeeded.`,
          total: employeeIds.length,
          successful,
          failed,
          results,
        };
      },

      // Bulk mark attendance with per-employee status
      async bulkMarkAttendanceByEmployee(
        items: {
          employeeId: string;
          status: AttendanceStatus;
          date: Date;
          checkIn?: Date | null;
          checkOut?: Date | null;
          location?: string;
          comment?: string;
          createLeaveRequest?: boolean;
          leaveType?: string;
          leaveReason?: string;
        }[],
        createdByUserId?: string
      ): Promise<any> {
        if (!items || items.length === 0) {
          return {
            success: false,
            message: "items array is required and must not be empty",
            total: 0,
            successful: 0,
            failed: 0,
            results: [],
          };
        }

        const results: any[] = [];
        let successful = 0;
        let failed = 0;

        for (const item of items) {
          try {
            const attendancePayload: any = {
              employeeId: item.employeeId,
              date: item.date,
              status: item.status,
              checkIn:
                item.checkIn !== undefined
                  ? item.checkIn
                  : item.status === "PRESENT"
                  ? item.date
                  : null,
              checkOut: item.checkOut ?? null,
              location: item.location || "",
              comment: item.comment || "",
              createLeaveRequest: item.createLeaveRequest,
              leaveType: item.leaveType,
              leaveReason: item.leaveReason,
              createdByUserId,
              updatedByUserId: createdByUserId,
            };

            const result = await this.markAttendance(attendancePayload);
            if (result?.success === false) {
              failed += 1;
              results.push({
                employeeId: item.employeeId,
                success: false,
                message: result?.message || "Failed to mark attendance",
              });
              continue;
            }

            successful += 1;
            results.push({
              employeeId: item.employeeId,
              success: true,
              message: result?.message || "Attendance marked successfully",
              data: result?.data,
            });
          } catch (error: any) {
            failed += 1;
            results.push({
              employeeId: item.employeeId,
              success: false,
              message: error?.message || "Failed to mark attendance",
            });
          }
        }

        return {
          success: failed === 0,
          message: `Bulk attendance completed. ${successful}/${items.length} succeeded.`,
          total: items.length,
          successful,
          failed,
          results,
        };
      },

      async gpFindEmployeeAttendance(
        this: any,
        employeeId: string,
        from: Date | string | null,
        to: Date | string | null
      ) {
        // Convert input dates to Date objects if they're strings
        const fromDate = from ? (typeof from === 'string' ? new Date(from) : from) : null;
        const toDate = to ? (typeof to === 'string' ? new Date(to) : to) : null;

        let todayStart: Date;
        let todayEnd: Date;

        if (fromDate) {
          // Get start of day in Pakistan timezone for the given date
          todayStart = getStartOfDayPakistan(fromDate);
        } else {
          // If no from date, use start of current month in Pakistan timezone
          const now = new Date();
          const nowInPakistan = toZonedTime(now, PAKISTAN_TIMEZONE);
          const startOfMonth = new Date(nowInPakistan.getFullYear(), nowInPakistan.getMonth(), 1);
          todayStart = getStartOfDayPakistan(startOfMonth);
        }

        if (toDate) {
          // Get end of day in Pakistan timezone for the given date
          todayEnd = getEndOfDayPakistan(toDate);
        } else {
          // If no to date, use end of today in Pakistan timezone
          const now = new Date();
          todayEnd = getEndOfDayPakistan(now);
        }

        // Fetch full attendance details with employee data
        // const data = await prisma.$queryRaw`

        //   SELECT
        //     a.*,
        //     e."name" AS "employeeName",
        //     e."surname" AS "employeeSurname",
        //     e."designation",
        //     e."contactNo",
        //     e."address",
        //     e."department",
        //     e."code" -- Include additional employee fields if needed
        //   FROM "Attendance" a
        //   LEFT JOIN "Employee" e
        //     ON a."employeeId" = ${employeeId}
        //   WHERE a."isDeleted" IS NULL
        //     AND a."date" >= ${todayStart.toISOString()}::timestamp
        //     AND a."date" <= ${todayEnd.toISOString()}::timestamp
        // `;
        const data = await prisma.$queryRaw`
SELECT 
    a.id,
    a."employeeId",
    a."date",
    a.status,
    a."checkIn",
    a."comment",
    a."checkOut",
    a.location,
    a."createdAt",
    a."updatedAt",
    a."isDeleted",
    e.code,
    e."name" AS "employeeName",
    e."surname" AS "employeeSurname",
    e."designation",
    e."contactNo",
    e."address",
    e."department"
FROM 
    public."Attendance" a
JOIN 
    public."Employee" e ON a."employeeId" = e.id
WHERE 
    a."employeeId" = ${employeeId} 
    AND a."isDeleted" IS NULL
    AND a."date" >= ${todayStart.toISOString()}::timestamp
    AND a."date" <= ${todayEnd.toISOString()}::timestamp
ORDER BY 
    a."date" ASC; 
        `;

        return data;
      },

      async gpFindDatedMany(this: any, from: Date | string | null, to: Date | string | null, userId?: string) {
        // Convert input dates to Date objects if they're strings
        const fromDate = from ? (typeof from === 'string' ? new Date(from) : from) : null;
        const toDate = to ? (typeof to === 'string' ? new Date(to) : to) : null;

        let todayStart: Date;
        let todayEnd: Date;

        if (fromDate) {
          // Get start of day in Pakistan timezone for the given date
          todayStart = getStartOfDayPakistan(fromDate);
        } else {
          // If no from date, use start of current month in Pakistan timezone
          const now = new Date();
          const nowInPakistan = toZonedTime(now, PAKISTAN_TIMEZONE);
          const startOfMonth = new Date(nowInPakistan.getFullYear(), nowInPakistan.getMonth(), 1);
          todayStart = getStartOfDayPakistan(startOfMonth);
        }

        if (toDate) {
          // Get end of day in Pakistan timezone for the given date
          todayEnd = getEndOfDayPakistan(toDate);
        } else {
          // If no to date, use end of today in Pakistan timezone
          const now = new Date();
          todayEnd = getEndOfDayPakistan(now);
        }

        console.log('Date filter - From:', todayStart.toISOString(), 'To:', todayEnd.toISOString());
        console.log('Date filter (Pakistan time) - From:', formatInTimeZone(todayStart, PAKISTAN_TIMEZONE, 'yyyy-MM-dd HH:mm:ss'), 'To:', formatInTimeZone(todayEnd, PAKISTAN_TIMEZONE, 'yyyy-MM-dd HH:mm:ss'));

        // Apply unit-based access control if userId is provided
        let employeeFilter = '';
        if (userId) {
          const { getAccessibleEmployeeIds } = await import('../../Unit/helper/unitAccess.helper');
          const accessibleEmployeeIds = await getAccessibleEmployeeIds(userId, 'attendance');
          
          // If null, user has supervisor permission (access all) - no filter needed
          // If empty array, user has no access - return empty result
          // If array with IDs, filter by those IDs
          if (accessibleEmployeeIds !== null) {
            if (accessibleEmployeeIds.length === 0) {
              return [];
            }
            const idsString = accessibleEmployeeIds.map(id => `'${id}'`).join(',');
            employeeFilter = `AND a."employeeId" IN (${idsString})`;
          }
        }

        // Fetch full attendance details with employee data
        const data = await prisma.$queryRawUnsafe(`
          SELECT 
            a.*,
            e."name" AS "employeeName",
            e."surname" AS "employeeSurname",
            e."designation",
            e."contactNo",
            e."address",
            e."department", 
            e."code"
          FROM "Attendance" a
          LEFT JOIN "Employee" e 
            ON a."employeeId" = e.id
          WHERE a."isDeleted" IS NULL
            AND a."date" >= '${todayStart.toISOString()}'::timestamp
            AND a."date" <= '${todayEnd.toISOString()}'::timestamp
            ${employeeFilter}
            ORDER BY 
            a."date" ASC
        `);

        return data;
      },
      async gpFindMany(this: any, userId?: string) {
        // Get current date and calculate start/end of today in Pakistan timezone
        const now = new Date();
        const todayStart = getStartOfDayPakistan(now);
        const todayEnd = getEndOfDayPakistan(now);

        console.log('Today filter (UTC) - From:', todayStart.toISOString(), 'To:', todayEnd.toISOString());
        console.log('Today filter (Pakistan time) - From:', formatInTimeZone(todayStart, PAKISTAN_TIMEZONE, 'yyyy-MM-dd HH:mm:ss'), 'To:', formatInTimeZone(todayEnd, PAKISTAN_TIMEZONE, 'yyyy-MM-dd HH:mm:ss'));

        // Apply unit-based access control if userId is provided
        let employeeFilter = '';
        if (userId) {
          const { getAccessibleEmployeeIds } = await import('../../Unit/helper/unitAccess.helper');
          const accessibleEmployeeIds = await getAccessibleEmployeeIds(userId, 'attendance');
          
          // If null, user has supervisor permission (access all) - no filter needed
          // If empty array, user has no access - return empty result
          // If array with IDs, filter by those IDs
          if (accessibleEmployeeIds !== null) {
            if (accessibleEmployeeIds.length === 0) {
              return [];
            }
            const idsString = accessibleEmployeeIds.map(id => `'${id}'`).join(',');
            employeeFilter = `AND a."employeeId" IN (${idsString})`;
          }
        }

        // Fetch full attendance details with employee data
        const data = await prisma.$queryRawUnsafe(`
          SELECT 
            a.*,
            e."name" AS "employeeName",
            e."surname" AS "employeeSurname",
            e."designation",
            e."contactNo",
            e."address",
            e."department", 
            e."code"
          FROM "Attendance" a
          LEFT JOIN "Employee" e 
            ON a."employeeId" = e.id
          WHERE a."isDeleted" IS NULL
            AND a."date" >= '${todayStart.toISOString()}'::timestamp
            AND a."date" <= '${todayEnd.toISOString()}'::timestamp
            ${employeeFilter}
            ORDER BY 
            a."date" ASC
        `);

        return data;
      },

      // Export: all attendance rows in scope, newest first, capped (+1 to detect the ceiling).
      async gpExportMany(this: any, cap: number, userId?: string, filters?: { from?: string | Date; to?: string | Date; employeeId?: string }) {
        let employeeFilter = '';
        if (userId) {
          const { getAccessibleEmployeeIds } = await import('../../Unit/helper/unitAccess.helper');
          const scopedIds = await getAccessibleEmployeeIds(userId);
          if (scopedIds !== null) {
            const safe = scopedIds.length > 0 ? scopedIds : ['__none__'];
            const idsString = safe.map(id => `'${id.replace(/'/g, "''")}'`).join(',');
            employeeFilter = `AND a."employeeId" IN (${idsString})`;
          }
        }
        // Honour the list's own date-range + single-employee filters so the export matches the screen.
        let extra = '';
        const esc = (v: string) => v.replace(/'/g, "''");
        if (filters?.employeeId) extra += ` AND a."employeeId" = '${esc(String(filters.employeeId))}'`;
        if (filters?.from) extra += ` AND a."date" >= '${esc(new Date(filters.from).toISOString())}'`;
        if (filters?.to) extra += ` AND a."date" <= '${esc(new Date(filters.to).toISOString())}'`;
        const data = await prisma.$queryRawUnsafe(`
          SELECT a.id, a."employeeId", a.date, a.status, a."checkIn", a."checkOut", a.location, a.comment,
                 e."code", e."name" AS "employeeName", e."surname" AS "employeeSurname",
                 e."designation", e."department"
          FROM "Attendance" a
          LEFT JOIN "Employee" e ON a."employeeId" = e.id
          WHERE a."isDeleted" IS NULL ${employeeFilter} ${extra}
          ORDER BY a."date" DESC
          LIMIT ${cap + 1}
        `) as any[];
        return data;
      },

      async gpPgFindMany(this: any, page: number, pageSize: number, userId?: string, _unitIds?: string[]) {
        const skip = (page - 1) * pageSize;

        // HOTFIX: scope to the caller's accessible units (ams.viewAll.unit bypasses; no unit = self
        // only). null = see all; otherwise restrict to the resolved employee ids.
        let employeeFilter = '';
        if (userId) {
          const { getAccessibleEmployeeIds } = await import('../../Unit/helper/unitAccess.helper');
          const scopedIds = await getAccessibleEmployeeIds(userId);
          if (scopedIds !== null) {
            const safe = scopedIds.length > 0 ? scopedIds : ['__none__'];
            const idsString = safe.map(id => `'${id.replace(/'/g, "''")}'`).join(',');
            employeeFilter = `AND a."employeeId" IN (${idsString})`;
          }
        }

        const data = await prisma.$queryRawUnsafe(`
          SELECT 
            a.*,
            e."name" AS "employeeName",
            e."surname" AS "employeeSurname",
            e."designation",
            e."contactNo",
            e."address",
            e."department", 
            e."code"
          FROM "Attendance" a
          LEFT JOIN "Employee" e 
            ON a."employeeId" = e.id
          WHERE a."isDeleted" IS NULL
            ${employeeFilter}
          ORDER BY a."createdAt" DESC
          LIMIT ${pageSize}
          OFFSET ${skip}
        `) as any[];

        const totalSizeResult = await prisma.$queryRawUnsafe(`
          SELECT COUNT(*)::int AS count
          FROM "Attendance" a
          WHERE a."isDeleted" IS NULL
            ${employeeFilter}
        `) as any[];
        
        const totalSize = totalSizeResult[0]?.count || 0;

        return { data, totalSize };
      },

      async markFaceAttendance(this: any, image: string) {
        const employees = await prisma.employee.findMany({
          where: {
            isDeleted: null,
            status: { notIn: ["RESIGNED", "FIRE"] },
          },
          select: { id: true, image: true },
        });
      
        const validEmployees = employees.filter(emp => emp.image !== null) as { id: string; image: string }[];
      
        // const matchedEmployeeId = await FaceComparisonService.compareFace(image, validEmployees);
        const matchedEmployeeId = '';
      
        if (matchedEmployeeId) {

          const attendance  = {
            employeeId: matchedEmployeeId,
            date: new Date(),
            status: AttendanceStatus.ABSENT,
            checkIn: new Date(),
            checkOut: new Date(),
            location: '',
          }
          const Response = await attendanceModel.attendance.markAttendance(attendance);
          return Response;
        } else {

          return {
            success:false,
            message: 'No matching face found'
          };
        }
      },

      async gpCreate(this: any, createdData: any) {
        if (!Array.isArray(createdData)) {
          createdData = [createdData];
        }

        const createdItems = [];

        for (const data of createdData) {
          const { createdByUserId, ...remainingData } = data;
          
          let newData = {
            ...remainingData,
            createdAt: new Date(),
            createdBy: createdByUserId || null,
            previousUpdates: [],
          };

          try {
            const createdItem = await this.create({ data: newData as any });
            createdItems.push(createdItem);
          } catch (e: any) {
            // Day guard: a row already exists for this employee+PK-day. Skip the duplicate create and
            // return the existing row instead of erroring (this is the no-dedup /attendance/create path).
            if (e?.code !== 'P2002') throw e;
            const d = newData.date ? new Date(newData.date) : new Date();
            const existing = await prisma.attendance.findFirst({
              where: { employeeId: newData.employeeId, date: { gte: getStartOfDayPakistan(d), lt: getEndOfDayPakistan(d) }, isDeleted: null },
            });
            if (!existing) throw e;
            createdItems.push(existing);
          }
        }

        return createdItems;
      },

      async gpUpdate(this: any, updateId: string, data: any) {
        // `clearCheckIn` / `clearCheckOut` are the ONLY way to null an existing punch. They are set by
        // the direct attendance-edit path and the approved attendance-request apply path. Any other
        // flow (status/comment re-marks from the kiosk, bulk, etc.) that sends checkIn/checkOut = null
        // must NOT wipe a stored punch — see the preservation block below.
        const { updatedByUserId, createLeaveRequest, leaveType, leaveReason, clearCheckIn, clearCheckOut, ...remainingData } = data;

        // Get current state before update for audit trail
        const currentAttendance = await prisma.attendance.findUnique({
          where: { id: updateId },
        }) as any;

        if (!currentAttendance) {
          throw new Error(`Attendance with ID ${updateId} not found.`);
        }

        // Prepare previous update record
        const previousUpdate = {
          data: {
            status: currentAttendance.status,
            checkIn: currentAttendance.checkIn,
            checkOut: currentAttendance.checkOut,
            comment: currentAttendance.comment,
            location: currentAttendance.location,
            date: currentAttendance.date,
          },
          updatedBy: currentAttendance.updatedBy || null,
          updatedAt: currentAttendance.updatedAt || new Date(),
        };

        // Get existing previousUpdates array or initialize empty array
        const existingPreviousUpdates = (currentAttendance.previousUpdates as any[]) || [];

        // Add current state to previousUpdates and keep only last 3
        const updatedPreviousUpdates = [previousUpdate, ...existingPreviousUpdates].slice(0, 3);

        // Prepare update data with audit trail
        const updateData: any = {
          ...remainingData,
          updatedAt: new Date(),
          updatedBy: updatedByUserId || null,
          previousUpdates: updatedPreviousUpdates,
        };

        // Preserve the existing comment/location when the update carries an empty/missing value.
        // Editing other fields (or approving an edit request) must NOT wipe a previously saved
        // comment — this matches markAttendance's `comment || existingComment` behaviour and
        // fixes comments disappearing for past days.
        if (updateData.comment === undefined || updateData.comment === null || updateData.comment === '') {
          delete updateData.comment;
        }
        if (updateData.location === undefined || updateData.location === null || updateData.location === '') {
          delete updateData.location;
        }

        // Punch times: a null / missing / empty checkIn or checkOut PRESERVES the stored value (it is
        // dropped from the update). A time is cleared ONLY when the caller explicitly asks via
        // clearCheckIn / clearCheckOut (direct edit or approved request). A concrete non-null value
        // still updates the time as before. This is the core fix for punches vanishing when a status /
        // comment re-mark carried null times.
        if (clearCheckIn === true) {
          updateData.checkIn = null;
        } else if (updateData.checkIn === undefined || updateData.checkIn === null || updateData.checkIn === '') {
          delete updateData.checkIn;
        }
        if (clearCheckOut === true) {
          updateData.checkOut = null;
        } else if (updateData.checkOut === undefined || updateData.checkOut === null || updateData.checkOut === '') {
          delete updateData.checkOut;
        }

        // Anchor any concrete punch time to the ROW'S OWN PKT day. The admin edit form's time picker
        // defaults to TODAY'S date, so editing a past row's check-out used to stamp today's day on it
        // (→ 24h+ "hours", or multi-day gaps). Rebuild each supplied time on the row's date, in PKT;
        // an overnight shift is the only case the check-out may roll to the next day.
        const rowDate = currentAttendance.date ? new Date(currentAttendance.date) : null;
        if (rowDate) {
          if (updateData.checkIn != null && updateData.checkIn !== '') {
            updateData.checkIn = anchorTimeToPktDay(rowDate, new Date(updateData.checkIn), PAKISTAN_TIMEZONE);
          }
          if (updateData.checkOut != null && updateData.checkOut !== '') {
            const ciRef = updateData.checkIn != null
              ? new Date(updateData.checkIn)
              : (currentAttendance.checkIn ? new Date(currentAttendance.checkIn) : null);
            updateData.checkOut = anchorCheckOutToRow(rowDate, ciRef, new Date(updateData.checkOut), PAKISTAN_TIMEZONE);
          }
        }

        // Update the attendance data
        const updatedData = await prisma.attendance.update({
          where: { id: updateId },
          data: updateData as any,
        });

        // If attendance was ON_LEAVE and is changed to a non-leave status,
        // cancel any approved leave requests for that date
        if (
          currentAttendance.status === 'ON_LEAVE' &&
          remainingData.status &&
          remainingData.status !== 'ON_LEAVE'
        ) {
          try {
            const leaveReqModel = (await import('../../Leaves/models/leaveReq.model')).default;
            const baseDate = remainingData.date || currentAttendance.date || new Date();
            const dayStart = getStartOfDayPakistan(new Date(baseDate));
            const dayEnd = getEndOfDayPakistan(new Date(baseDate));
            const approvedRequests = await prisma.leaveRequest.findMany({
              where: {
                employeeId: remainingData.employeeId || currentAttendance.employeeId,
                status: 'APPROVED',
                isDeleted: null,
                startDate: { lte: dayEnd },
                endDate: { gte: dayStart },
              },
              select: { id: true },
            });

            for (const request of approvedRequests) {
              // Undo the leave for THIS day via the dedicated cancel path — never the guarded reject
              // path (which throws "already approved and cannot be rejected again"). Single-day leaves
              // are cancelled + balance restored; multi-day leaves are left intact with a note.
              const outcome = await leaveReqModel.leaveRequest.gpCancelApprovedLeaveForDay(
                request.id,
                new Date(baseDate),
                'Attendance changed off leave',
              );
              console.info(`[attendance update] leave ${request.id} on ${new Date(baseDate).toISOString().slice(0, 10)}: ${outcome.action} — ${outcome.reason}`);
            }
          } catch (error) {
            // Never let leave-sync break the attendance update itself; log and continue.
            console.error('Error adjusting leave request after attendance update:', error);
          }
        }

        // If status is ON_LEAVE and createLeaveRequest is true, create a leave request
        if (remainingData.status === 'ON_LEAVE' && createLeaveRequest) {
          try {
            const leaveReqModel = (await import('../../Leaves/models/leaveReq.model')).default;
            const baseDate = remainingData.date || currentAttendance.date || new Date();
            const normalizedDate = getStartOfDayPakistan(new Date(baseDate));
            const leaveRequestData: any = {
              employeeId: remainingData.employeeId || currentAttendance.employeeId,
              startDate: normalizedDate,
              endDate: normalizedDate,
              status: 'APPROVED',
              reason: leaveReason || remainingData.comment || 'Leave marked during attendance update',
              leaveType: leaveType || 'CASUAL',
            };

            // Idempotent: links to an existing leave for this date instead of duplicating.
            await leaveReqModel.leaveRequest.gpEnsureForDate(leaveRequestData);
          } catch (error) {
            console.warn('Leave link skipped during attendance update:', (error as any)?.message || error);
          }
        }

        return updatedData;
      },

      async getHistoryById(this: any, attendanceId: string, filter?: boolean, date?: string) {
        const attendance = await prisma.attendance.findUnique({
          where: { id: attendanceId },
        }) as any;

        if (!attendance) {
          throw new Error(`Attendance with ID ${attendanceId} not found.`);
        }

        const previousUpdates = (attendance.previousUpdates as any[]) || [];

        // Add updatedByName to each update record
        const previousUpdatesWithNames = await Promise.all(
          previousUpdates.map(async (update: any) => {
            const updatedByName = await getUpdatedByName(update.updatedBy || null);
            return {
              ...update,
              updatedByName: updatedByName,
            };
          })
        );

        // If filter is not true, return complete previousUpdates array with names
        if (!filter) {
          return previousUpdatesWithNames;
        }

        // If filter is true and date is provided, return record for that specific date
        if (filter && date) {
          const targetDate = new Date(date);
          // Normalize dates to compare only date part (ignore time)
          const targetDateStr = targetDate.toISOString().split('T')[0];
          
          const record = previousUpdatesWithNames.find((update: any) => {
            if (!update.updatedAt) return false;
            const updateDate = new Date(update.updatedAt);
            const updateDateStr = updateDate.toISOString().split('T')[0];
            return updateDateStr === targetDateStr;
          });

          return record || null;
        }

        // If filter is true but no date provided, return array of dates
        const dates = previousUpdatesWithNames
          .map((update: any) => update.updatedAt)
          .filter((date: any) => date !== null && date !== undefined);

        return dates;
      },
      
      
    },
  },
});

export default attendanceModel;
