import schedule from "node-schedule";
import prisma from "../../../../core/models/base.model";
import AttendanceScheduleService from "../services/schedule.service";
import { Attendance } from "../types/Attendance";
import { AttendanceScheduler } from "../types/schedule";
import {
  AttendanceStatus,
  ScheduleParent,
  ScheduleStatus,
} from "@prisma/client";
import AttendanceService from "../services/attendnace.service";
import { runAsSystem } from "../../../../core/context/requestContext";
import logger from "../../../../core/logger/logger";
import { getStartOfDayPakistan, getPakistanHourMinute, isSundayPakistan as isSunday } from "./cronTime";

class AttendanceSchedulerHelper {
  private service: AttendanceScheduleService = new AttendanceScheduleService();
  private attendanceService: AttendanceService = new AttendanceService();
  private attendanceSchedulerService: AttendanceScheduleService =
    new AttendanceScheduleService();
  private attendanceSchedule: schedule.Job;
  constructor() {
    this.attendanceSchedule = schedule.scheduleJob(
      "*/1 * * * *", // Runs every minute
      () => { runAsSystem(() => this.cleanup()).catch((e) => console.error("Attendance cron error:", e?.message || e)); }
    );
  }

  // Re-entrancy guard: never let two ticks (or a slow run spilling past the next tick) overlap —
  // the job must run once per tick.
  private _running = false;
  private async cleanup() {
    if (this._running) { logger.debug("[attendance cron] previous run still in progress; skipping this tick"); return; }
    this._running = true;
    try { await this.absentMarking(); } finally { this._running = false; }
  }

  private async absentMarking() {
    // Use the REAL instant and derive the Pakistan day / wall-clock explicitly (Asia/Karachi), never
    // the server's local timezone. getCurrentTimeInPST() parsed a PKT string as server-local time,
    // which on the UTC-5 prod box pushed the computed PKT day across midnight near 23:55.
    const now = new Date();
    const todayDate = getStartOfDayPakistan(now); // Start of the Pakistan day (correct on any server TZ)

    try {
      const { default: SystemConfigService } = await import('../../SystemConfig/services/systemConfig.service');
      const { getShiftEndForAbsentCheck } = await import('../../SystemConfig/helper/attendanceStatus.helper');
      const { hour: configHour, minute: configMinute } = await SystemConfigService.getAbsentMarkingTime();
      const { hour, minute: minutes } = getPakistanHourMinute(now);
      const absentsMarked =
        await this.attendanceSchedulerService.isTodaysAttendanceMarked();

      if (!absentsMarked) {
        if (hour === configHour && minutes >= configMinute) {
          logger.debug(
            `Running absent marking at configured time (${configHour}:${String(configMinute).padStart(2, '0')}). Now: ${now}...`
          );

          const nonMarked = await this.service.getNonMarkedEmployees();
          const data: string[] = [];
          for (const employeeId of nonMarked) {
            const shiftEnd = await getShiftEndForAbsentCheck(prisma, employeeId, todayDate, now);
            if (shiftEnd === null) {
              data.push(employeeId);
            } else if (now.getTime() >= shiftEnd.getTime()) {
              data.push(employeeId);
            }
          }
          try {
            // Check if today is Sunday in Pakistan timezone
            const isTodaySunday = isSunday(now);
            const statusToMark = isTodaySunday ? AttendanceStatus.HOLIDAYS : AttendanceStatus.ABSENT;
            const logMessage = isTodaySunday 
              ? "Holidays (Sundays) marked successfully!" 
              : "Absents marked successfully!";
            const parentType = isTodaySunday ? ScheduleParent.LEAVE : ScheduleParent.ABSENT;

            // Mark sequentially and catch per employee. The previous forEach(async ...) fired every
            // markAttendance concurrently and did NOT await them, so a burst of interactive
            // transactions stampeded the connection pool and any rejection escaped this try/catch as
            // an unhandledRejection (which took the process down). Sequential + per-item catch keeps
            // the pool calm and contains failures.
            for (const employeeId of data) {
              if (!employeeId) continue;
              const attendance: Attendance = {
                employeeId,
                status: statusToMark,
                date: todayDate, // Use today's start of the day
                createdAt: now, // Keep creation time as now
              };
              try {
                await this.attendanceService.markAttendance(attendance);
              } catch (markErr) {
                console.error(`Absent marking failed for employee ${employeeId}:`, markErr);
              }
            }

            const scheduleReport: AttendanceScheduler = {
              log: logMessage,
              parent: parentType,
              status: ScheduleStatus.SUCCESS,
              employeeIds: data,
              runTime: now,
            };

            await this.attendanceSchedulerService.createAttendanceSchedule(
              scheduleReport
            );
          } catch (err: any) {
            const isTodaySunday = isSunday(now);
            const logMessage = isTodaySunday 
              ? "Holidays (Sundays) marking failed!" 
              : "Absents marking failed!";
            const parentType = isTodaySunday ? ScheduleParent.LEAVE : ScheduleParent.ABSENT;
            
            const scheduleReport: AttendanceScheduler = {
              log: logMessage,
              parent: parentType,
              status: ScheduleStatus.FAIL,
              employeeIds: [],
              runTime: now,
            };
            await this.attendanceSchedulerService.createAttendanceSchedule(
              scheduleReport
            );
          }
        } else {
          logger.debug(
            `Absent marking skipped. Current time is outside configured absent marking time (${configHour}:${String(configMinute).padStart(2, '0')}). Now: ${now}`
          );
        }
      } else {
        logger.debug(`Absent marking skipped: today's attendance already processed (${absentsMarked}).`);
      }
    } catch (error) {
      const isTodaySunday = isSunday(now);
      const logMessage = isTodaySunday 
        ? "Holidays (Sundays) marking failed!" 
        : "Absents marking failed!";
      const parentType = isTodaySunday ? ScheduleParent.LEAVE : ScheduleParent.ABSENT;
      
      const scheduleReport: AttendanceScheduler = {
        log: logMessage,
        parent: parentType,
        status: ScheduleStatus.SKIP,
        employeeIds: [],
        runTime: now,
      };
      await this.attendanceSchedulerService.createAttendanceSchedule(
        scheduleReport
      );
      console.error("Error during attendance cleanup:", error);
    }
  }
}

export default new AttendanceSchedulerHelper();
