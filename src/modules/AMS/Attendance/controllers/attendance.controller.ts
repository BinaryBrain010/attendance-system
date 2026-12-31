import { Request, Response } from "express";
import BaseController from "../../../../core/controllers/base.controller";
import { Attendance } from "../types/Attendance";
import path from "path";
import AttendanceService from "../services/attendnace.service";
import { logActivityFromRequest } from "../../../ActivityLog/helper/activityLog.helper";
import { AttendanceExcelUtility } from "../../../../excel/attendance";
import { AttendancePDF } from "../../../../pdf/attendance";
import { sendTableExport, EXPORT_CAP, type ExportCol } from "../../../../core/export/tableExport";

const ATTENDANCE_EXPORT_COLS: ExportCol[] = [
  { key: "code", header: "Code" }, { key: "employeeName", header: "Employee" },
  { key: "department", header: "Department" }, { key: "date", header: "Date" }, { key: "status", header: "Status" },
  { key: "checkIn", header: "Check in" }, { key: "checkOut", header: "Check out" }, { key: "location", header: "Location" },
];
import { pdfContentDisposition } from "../../../../core/http/pdfHeaders";

class AttendanceController extends BaseController<AttendanceService> {
  protected service = new AttendanceService();
  private excelUtility = new AttendanceExcelUtility();
  private pdfUtility = new AttendancePDF();

  async getAllAttendances(req: Request, res: Response) {
    const userId = (req as Request & { userId?: string }).userId;
    const operation = () => this.service.getAllattendances(userId);
    await this.handleRequest(operation, res, { successMessage: "Attendances retrieved successfully!" });
  }

  async getAttendances(req: Request, res: Response) {
    const { page, pageSize } = req.body;
    const r = req as Request & { userId?: string; unitIds?: string[] };
    const operation = () => this.service.getAttendances(page, pageSize, r.userId, r.unitIds);
    await this.handleRequest(operation, res, { successMessage: "Attendances retrieved successfully!" });
  }

  async export(req: Request, res: Response) {
    const { from, to, employeeId } = req.body || {};
    const rows = await this.service.exportRows((req as Request & { userId?: string }).userId, EXPORT_CAP, { from, to, employeeId });
    const capped = rows.length > EXPORT_CAP;
    await sendTableExport(res, { rows: capped ? rows.slice(0, EXPORT_CAP) : rows, columns: ATTENDANCE_EXPORT_COLS, format: req.body?.format === "csv" ? "csv" : "excel", filename: "attendance", capped });
  }

  async getEmployeeAttendance(req: Request, res: Response) {
    const { employeeId, from, to } = req.body;
    const userId = (req as Request & { userId?: string }).userId;
    const operation = () =>
      this.service.getEmployeeAttendance(employeeId, from, to, userId);
    await this.handleRequest(operation, res, { successMessage: "Attendances retrieved successfully!" });
  }

  async getDated(req: Request, res: Response) {
    const { from, to } = req.body;
    const userId = (req as Request & { userId?: string }).userId;
    const operation = () => this.service.getDatedAttendance(from, to, userId);
    await this.handleRequest(operation, res, { successMessage: "Attendances retrieved successfully!" });
  }

  async getDeletedAttendances(req: Request, res: Response) {
    const { page, pageSize } = req.body;
    const operation = () => this.service.getDeletedAttendances(page, pageSize);
    await this.handleRequest(operation, res, { successMessage: "Deleted Attendances retrieved successfully!" });
  }

  async searchAttendances(req: Request, res: Response) {
    const { searchTerm, page, pageSize } = req.body;
    const operation = () =>
      this.service.searchAttendance(searchTerm, page, pageSize);
    await this.handleRequest(operation, res, { successMessage: "Attendances retrieved successfully!" });
  }

  async faceAttendance(req: Request, res: Response) {
    const { image } = req.body;
    const operation = () => this.service.faceAttendance(image);
    await this.handleRequest(operation, res, { successMessage: "Attendances retrieved successfully!" });
  }

  // Scanner posts a face-match attempt that did not cleanly succeed (FAILED / LOW_CONFIDENCE).
  async logFaceMatch(req: Request, res: Response) {
    const userId = (req as Request & { userId?: string }).userId;
    const { outcome, employeeId, employeeName, confidence, mode, message } = req.body || {};
    const operation = () => this.service.logFaceMatch({ outcome, employeeId, employeeName, confidence, mode, message }, userId);
    await this.handleRequest(operation, res, { successMessage: "Face-match attempt logged", statusCode: 201 });
  }

  // HR diagnostic list of missed / low-confidence face scans.
  async listFaceMatchLogs(req: Request, res: Response) {
    const { page, pageSize, outcome, from, to } = req.body || {};
    const operation = () => this.service.listFaceMatchLogs({ page, pageSize, outcome, from, to });
    await this.handleRequest(operation, res, { successMessage: "Face-match log retrieved" });
  }

  async getSpecificTypeAttendances(req: Request, res: Response) {
    const { type, employeeId } = req.body;
    const operation = () =>
      this.service.getSpecifcAttendances(type, employeeId);
    await this.handleRequest(operation, res, { successMessage: `Total Attendances count retrieved successfully for type: ${type}!` });
  }

  async downloadExcelAttendance(req: Request, res: Response) {
    const { from, to, employeeId } = req.body;
    const userId = (req as Request & { userId?: string }).userId;
    let data: any = [];

    if (employeeId) {
        data = await this.service.getEmployeeAttendance(employeeId, from, to, userId);
    } else {
      // HOTFIX: scope the export to the caller's units (getDatedAttendance filters by userId). A
      // no-date export uses a wide window so viewAll gets all and others get only their units.
      const f = from || new Date("2000-01-01");
      const t = to || new Date();
      data = await this.service.getDatedAttendance(f, t, userId);
    }
 
    const result = await this.excelUtility.create(data);

    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${result.fileName}"`
    );
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.send(result.wbout);
  }

  async attendancePdf(req: Request, res: Response) {
    const { from, to, employeeId } = req.body;
    const userId = (req as Request & { userId?: string }).userId;
    try {
      let data: any = [];

      if (employeeId) {
          data = await this.service.getEmployeeAttendance(employeeId, from, to, userId);
      } else {
        // HOTFIX: scope the PDF export to the caller's units (wide window when no dates given).
        const f = from || new Date("2000-01-01");
        const t = to || new Date();
        data = await this.service.getDatedAttendance(f, t, userId);
      }
  

        const pdfDoc = this.pdfUtility.generateAttendancePDF(data);
  
        // Format current date as YYYY-MM-DD
        const currentDate = new Date()
          .toLocaleDateString("en-CA", {
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
          })
          .split("-")
          .join("-");
  
        pdfDoc.getBuffer((buffer: Buffer) => {
          if (buffer) {
            res.writeHead(200, {
              "Content-Type": "application/pdf",
              "Content-Disposition": pdfContentDisposition(req, `Attendance-Report-${currentDate}.pdf`),
              "Content-Length": buffer.length,
            });
            res.end(buffer);
          } else {
            res.status(500).json({ error: "Error generating PDF buffer" });
          }
        });
      
    } catch (error) {
      console.error("Error generating PDF:", error);
      res.status(500).json({ error: "Internal Server Error" });
    }
  }

  async getTotalAttendances(req: Request, res: Response) {
    const operation = () => this.service.getTotalAttendances();
    await this.handleRequest(operation, res, { successMessage: "Total Attendances count retrieved successfully!" });
  }

  async createAttendance(req: Request, res: Response) {
    const AttendanceData: Attendance = req.body;
    const userId = (req as Request & { userId?: string }).userId;

    const operation = () => this.service.createAttendance({ ...AttendanceData, createdByUserId: userId } as any);
    await this.handleRequest(operation, res, { 
      successMessage: "Attendance created successfully!",
      logActivity: {
        action: "CREATE",
        entityType: "Attendance",
        entityId: (result: any) => result?.id || result?.data?.id,
        description: `Attendance created for employee ${AttendanceData.employeeId}`,
        metadata: {
          employeeId: AttendanceData.employeeId,
          status: AttendanceData.status,
          date: AttendanceData.date
        }
      },
      req
    });
  }

  async checkAttendance(req: Request, res: Response) {
    const { employeeId, status, date } = req.body;
    const userId = (req as Request & { userId?: string }).userId;
    
    const operation = () => this.service.checkAttendance(employeeId, status, date, userId);
    await this.handleRequest(operation, res, { successMessage: "Attendance check completed successfully!" });
  }

  async markAttendance(req: Request, res: Response) {
    const attendanceData: Attendance & { createLeaveRequest?: boolean; leaveType?: string; leaveReason?: string } = req.body;
    const userId = (req as Request & { userId?: string }).userId;

    const operation = () => this.service.markAttendance({
      ...attendanceData,
      createdByUserId: userId,
      updatedByUserId: userId
    } as any, userId);
    await this.handleRequest(operation, res, { 
      successMessage: (result: any) => (result?.repeated ? result.message : "Attendance marked successfully!"),
      statusCode: 201,
      logActivity: {
        action: (result: any) => {
          if (result?.repeated) return "READ";
          // Determine actual action from result message
          const message = result?.message || "";
          if (message.includes("Check-out marked")) {
            return "UPDATE"; // Checkout is an update
          } else if (message.includes("updated successfully")) {
            return "UPDATE";
          } else if (message.includes("already marked") && !message.includes("Check-out")) {
            return "READ"; // Just viewing existing
          }
          return "CREATE"; // New attendance marked
        },
        entityType: "Attendance",
        entityId: (result: any) => {
          // Extract attendance ID from result
          if (result?.data?.id) return result.data.id;
          if (result?.id) return result.id;
          return attendanceData.id;
        },
        description: (result: any) => result?.message || `Attendance marked for employee ${attendanceData.employeeId}`,
        metadata: (result: any) => ({
          employeeId: attendanceData.employeeId,
          status: attendanceData.status,
          date: attendanceData.date,
          checkIn: attendanceData.checkIn,
          checkOut: attendanceData.checkOut,
          attendanceId: result?.data?.id || result?.id,
          originalMessage: result?.message
        })
      },
      req
    });
  }

  async bulkMarkAttendance(req: Request, res: Response) {
    const { employeeIds, status, date, checkIn, checkOut, location, comment, createLeaveRequest, leaveType, leaveReason } = req.body;
    const userId = (req as Request & { userId?: string }).userId;

    if (!employeeIds || !Array.isArray(employeeIds) || employeeIds.length === 0) {
      return res.status(400).json({ message: "employeeIds array is required and must not be empty" });
    }

    if (!date) {
      return res.status(400).json({ message: "date is required" });
    }

    if (!status) {
      return res.status(400).json({ message: "status is required" });
    }

    const operation = () => this.service.bulkMarkAttendance(
      employeeIds,
      status,
      new Date(date),
      {
        checkIn: checkIn ? new Date(checkIn) : undefined,
        checkOut: checkOut ? new Date(checkOut) : undefined,
        location,
        comment,
        createLeaveRequest,
        leaveType,
        leaveReason
      },
      userId
    );
    await this.handleRequest(operation, res, { 
      successMessage: "Bulk attendance completed successfully!",
      logActivity: {
        action: "BULK_UPDATE",
        entityType: "Attendance",
        description: `Bulk attendance marked for ${employeeIds.length} employee(s)`,
        metadata: {
          employeeIds,
          status,
          date,
          count: employeeIds.length
        }
      },
      req
    });
  }

  async bulkMarkAttendanceByEmployee(req: Request, res: Response) {
    const { items } = req.body;
    const userId = (req as Request & { userId?: string }).userId;

    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ message: "items array is required and must not be empty" });
    }

    const operation = () => this.service.bulkMarkAttendanceByEmployee(items, userId);
    await this.handleRequest(operation, res, { 
      successMessage: "Bulk attendance completed successfully!",
      logActivity: {
        action: "BULK_UPDATE",
        entityType: "Attendance",
        description: `Bulk attendance marked for ${items.length} employee(s)`,
        metadata: {
          count: items.length
        }
      },
      req
    });
  }

  async bulkMarkLeave(req: Request, res: Response) {
    const { employeeIds, date, leaveType, reason, createLeaveRequest } = req.body;
    const userId = (req as Request & { userId?: string }).userId;

    if (!employeeIds || !Array.isArray(employeeIds) || employeeIds.length === 0) {
      return res.status(400).json({ message: "employeeIds array is required and must not be empty" });
    }

    if (!date) {
      return res.status(400).json({ message: "date is required" });
    }

    const operation = () => this.service.bulkMarkLeave(
      employeeIds,
      new Date(date),
      leaveType,
      reason,
      createLeaveRequest,
      userId
    );
    await this.handleRequest(operation, res, { 
      successMessage: "Bulk leave marking completed successfully!",
      logActivity: {
        action: "BULK_UPDATE",
        entityType: "Attendance",
        description: `Bulk leave marked for ${employeeIds.length} employee(s)`,
        metadata: {
          employeeIds,
          date,
          leaveType,
          reason,
          count: employeeIds.length
        }
      },
      req
    });
  }

  async updateAttendance(req: Request, res: Response) {
    const { id, data } = req.body;
    const userId = (req as Request & { userId?: string }).userId;

    try {
      const result = await this.service.updateAttendance(id, { ...data, updatedByUserId: userId }, userId);
      
      // Log activity for update
      try {

        await logActivityFromRequest(
          req,
          result && result.requiresApproval ? "REQUEST" : "UPDATE",
          "Attendance",
          id,
          result && result.requiresApproval 
            ? "Attendance update request created" 
            : "Attendance updated directly",
          {
            changes: data,
            requiresApproval: result?.requiresApproval || false,
            requestId: result?.requestId || null
          }
        );
      } catch (logError) {
        console.error("Error logging activity:", logError);
      }
      
      // If result indicates request was created, return appropriate response
      if (result && result.requiresApproval) {
        return res.status(202).json({
          success: true,
          message: result.message,
          requiresApproval: true,
          requestId: result.requestId,
          data: result.data,
        });
      }
      
      // Direct update was successful
      return res.status(200).json({
        success: true,
        message: "Attendance updated successfully!",
        data: result,
      });
    } catch (error: any) {
      console.error("Error updating attendance:", error);
      return res.status(500).json({ 
        success: false,
        message: error.message || "Error updating attendance." 
      });
    }
  }

  async deleteAttendance(req: Request, res: Response) {
    const { id } = req.body;
    const operation = () => this.service.deleteAttendance(id);
    await this.handleRequest(operation, res, { 
      successMessage: "Attendance deleted successfully!",
      logActivity: {
        action: "DELETE",
        entityType: "Attendance",
        entityId: id,
        description: "Attendance deleted"
      },
      req
    });
  }

  async getAttendanceById(req: Request, res: Response) {
    const { id } = req.body;
    const operation = () => this.service.getAttendanceById(id);
    await this.handleRequest(operation, res, { successMessage: "Attendance retrieved successfully!" });
  }

  async restoreAttendance(req: Request, res: Response) {
    const { id } = req.body;
    const operation = () => this.service.restoreAttendance(id);
    await this.handleRequest(operation, res, { successMessage: "Attendance restored successfully!" });
  }

  async importAttendance(req: Request, res: Response) {
    const { employeeId, month } = req.body;
    const file = req.file?.buffer;

    if (!file) {
      return res.status(400).json({ message: "No file uploaded." });
    }

    if (!employeeId || !month) {
      return res
        .status(400)
        .json({ message: "employeeId and month are required." });
    }

    const operation = () =>
      this.service.importAttendance(employeeId, month, file);
    await this.handleRequest(operation, res, { successMessage: "Attendance imported successfully!" });
  }

  async getHistoryById(req: Request, res: Response) {
    const { id, filter, date } = req.body;
    
    if (!id) {
      return res.status(400).json({ message: "Attendance ID is required" });
    }

    // Convert filter to boolean if it's a string
    const filterBool = filter === true || filter === "true";
    
    const operation = () => this.service.getHistoryById(id, filterBool, date);
    await this.handleRequest(operation, res, { successMessage: "Attendance history retrieved successfully!" });
  }

  async getAttendanceRequestSummary(req: Request, res: Response) {
    const operation = () => this.service.getAttendanceRequestSummary();
    await this.handleRequest(operation, res, { successMessage: "Attendance request summary retrieved successfully!" });
  }

  async getAttendanceSummary(req: Request, res: Response) {
    const { from, to } = req.body || {};
    const userId = (req as Request & { userId?: string }).userId;
    const operation = () => this.service.getAttendanceSummary(from, to, userId);
    await this.handleRequest(operation, res, { successMessage: "Attendance summary retrieved successfully!" });
  }

  /** Part 3/4: active in-scope employees + today's mark status (for the picker + "Not marked yet"). */
  async getMarkableEmployees(req: Request, res: Response) {
    const b = req.body || {};
    const userId = (req as Request & { userId?: string }).userId;
    await this.handleRequest(() => this.service.getMarkableEmployees(userId, { search: b.search, department: b.department, unitId: b.unitId }), res, { successMessage: "Employees retrieved!" });
  }
}

export default AttendanceController;
