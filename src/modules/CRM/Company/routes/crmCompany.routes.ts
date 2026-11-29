import { Router } from "express";
import CrmCompanyController from "../controllers/crmCompany.controller";

/** Mounts at /crmCompany. Exposes the caller's allowed companies for the switcher. */
class CrmCompanyRoutes {
  private router: Router;
  private controller: CrmCompanyController;

  constructor() {
    this.router = Router();
    this.controller = new CrmCompanyController();
    this.initializeRoutes();
  }

  private initializeRoutes(): void {
    this.router.get("/allowed", this.controller.allowed.bind(this.controller));
  }

  public getRouter(): Router {
    return this.router;
  }
}

export default CrmCompanyRoutes;
