import { Request, Response } from "express";
import * as faceApi from "../helper/faceApi.client";
import { sniffImage } from "../helper/faceCaptureFiles";
import { logEvent } from "../../../../core/audit/event";
import AuthHelper from "../../../../Auth/helper/auth.helper";

/**
 * Face-tools screens (camera recognition test, upload-and-recognize, API dashboard). Every call is
 * proxied to the face service through faceApi.client so FACE_API_KEY never reaches the browser and
 * each call passes our RBAC gate (face.tools.*) and audit. The response shape is the face service's
 * own JSON, passed straight through so the screens read it exactly like the reference utility.
 */
class FaceToolsController {
  private caller(req: Request): string | undefined {
    return (req as any).userId || AuthHelper.getUserIdFromHeader(req) || undefined;
  }

  async health(_req: Request, res: Response) {
    const r = await faceApi.health();
    res.status(r.status).json(r.data);
  }

  async employees(_req: Request, res: Response) {
    const r = await faceApi.listEmployees();
    res.status(r.status).json(r.data);
  }

  async deleteEmployee(req: Request, res: Response) {
    const id = String(req.params.id || "");
    if (!id) { res.status(400).json({ message: "Employee id is required." }); return; }
    const r = await faceApi.deleteEmployee(id);
    if (r.status >= 200 && r.status < 300) {
      await logEvent({ module: "AMS", entity: "FaceGallery", entityId: id, action: "DELETE", changes: { employeeId: id }, userId: this.caller(req) ?? null });
    }
    res.status(r.status).json(r.data);
  }

  async recognize(req: Request, res: Response) {
    const file = (req as any).file as Express.Multer.File | undefined;
    if (!file?.buffer) { res.status(400).json({ message: "An image file is required." }); return; }
    if (!sniffImage(file.buffer)) { res.status(415).json({ message: "The file is not a JPEG or PNG image." }); return; }
    const r = await faceApi.recognize(file.buffer, file.originalname || "upload.jpg");
    res.status(r.status).json(r.data);
  }

  async enroll(req: Request, res: Response) {
    const files = ((req as any).files as Express.Multer.File[] | undefined) || [];
    const employee_id = String(req.body?.employee_id || "").trim();
    const name = String(req.body?.name || "").trim();
    const overwrite = String(req.body?.overwrite) === "true";
    if (!employee_id || !name) { res.status(400).json({ message: "employee_id and name are required." }); return; }
    if (!files.length) { res.status(400).json({ message: "Select at least one image." }); return; }
    for (const f of files) {
      if (!sniffImage(f.buffer)) { res.status(415).json({ message: `${f.originalname} is not a JPEG or PNG image.` }); return; }
    }
    const r = await faceApi.enrollImages({ employee_id, name, overwrite }, files.map((f) => ({ name: f.originalname || "image.jpg", data: f.buffer })));
    if (r.status >= 200 && r.status < 300) {
      await logEvent({ module: "AMS", entity: "FaceGallery", entityId: employee_id, action: "CREATE", changes: { employeeId: employee_id, name, overwrite, files: files.length }, userId: this.caller(req) ?? null });
    }
    res.status(r.status).json(r.data);
  }
}

export default FaceToolsController;
