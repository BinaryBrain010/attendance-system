import { Router } from "express";
import PartnerController from "../controllers/partner.controller";
import { validate, schemas } from "../../shared/validate";

/** Admin partner management. Mounts at /crmPartner (authenticated; RBAC crm.partner.manage.*). */
class CrmPartnerRoutes {
  private router: Router;
  private controller: PartnerController;

  constructor() {
    this.router = Router();
    this.controller = new PartnerController();
    this.initializeRoutes();
  }

  private initializeRoutes(): void {
    const c = this.controller;
    this.router.get("/get", c.list.bind(c));
    this.router.post("/getById", validate(schemas.idOnly), c.getById.bind(c));
    this.router.post("/create", validate(schemas.partner.create), c.create.bind(c));
    this.router.put("/update", validate(schemas.partner.update), c.update.bind(c));
    this.router.post("/delete", validate(schemas.idOnly), c.remove.bind(c));
    this.router.post("/rotateSecret", validate(schemas.idOnly), c.rotateSecret.bind(c));
    this.router.post("/revealSecret", validate(schemas.idOnly), c.revealSecret.bind(c));
    this.router.post("/key/create", validate(schemas.partner.createKey), c.createKey.bind(c));
    this.router.post("/key/revoke", validate(schemas.idOnly), c.revokeKey.bind(c));
    this.router.post("/key/rotate", validate(schemas.idOnly), c.rotateKey.bind(c));
    this.router.post("/deliveries", validate(schemas.partner.byPartner), c.deliveries.bind(c));
    this.router.post("/resend", validate(schemas.idOnly), c.resend.bind(c));
    this.router.post("/requestLogs", validate(schemas.partner.byPartner), c.requestLogs.bind(c));
  }

  public getRouter(): Router { return this.router; }
}

export default CrmPartnerRoutes;
