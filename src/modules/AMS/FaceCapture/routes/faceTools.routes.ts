import express, { NextFunction, Request, Response, Router } from "express";
import multer from "multer";
import FaceToolsController from "../controllers/faceTools.controller";

/**
 * Face-tools screens, signed in (mounted at /faceTools behind authentication + requirePermission).
 * Every route is gated on the explicit feature face.tools.* and proxies the face service via
 * faceApi.client (the API key stays server-side). Mirrors the reference utility's test / upload /
 * dashboard calls.
 */
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 1_500_000, files: 72, fields: 6, fieldSize: 200_000 },
});

function receiveOne(req: Request, res: Response, next: NextFunction) {
  upload.single("file")(req, res, (err: any) => handleUploadErr(err, res, next));
}
function receiveMany(req: Request, res: Response, next: NextFunction) {
  upload.array("files", 72)(req, res, (err: any) => handleUploadErr(err, res, next));
}
function handleUploadErr(err: any, res: Response, next: NextFunction) {
  if (!err) return next();
  const tooBig = err?.code === "LIMIT_FILE_SIZE";
  res.status(tooBig ? 413 : 400).json({ message: tooBig ? "An image is too large." : "The upload could not be read." });
}

class FaceToolsRoutes {
  private router: Router;
  private controller: FaceToolsController;

  constructor() {
    this.router = express.Router();
    this.controller = new FaceToolsController();
    this.initializeRoutes();
  }

  private initializeRoutes(): void {
    const c = this.controller;
    this.router.get("/health", c.health.bind(c));
    this.router.get("/employees", c.employees.bind(c));
    // Fixed path, id in the body: the permission map matches exact paths only.
    this.router.post("/employees/delete", c.deleteEmployee.bind(c));
    this.router.post("/recognize", receiveOne, c.recognize.bind(c));
    this.router.post("/enroll", receiveMany, c.enroll.bind(c));
  }

  public getRouter(): Router {
    return this.router;
  }
}

export default FaceToolsRoutes;
