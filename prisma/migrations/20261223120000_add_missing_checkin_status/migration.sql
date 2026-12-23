-- AlterEnum
-- New attendance status for an exit/departure scan that recorded a check-out with no check-in.
ALTER TYPE "AttendanceStatus" ADD VALUE 'MISSING_CHECKIN';
