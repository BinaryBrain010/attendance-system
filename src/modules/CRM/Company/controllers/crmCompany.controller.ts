import { Request, Response } from "express";
import BaseController from "../../../../core/controllers/base.controller";
import CrmCompanyService from "../services/crmCompany.service";

class CrmCompanyController extends BaseController<CrmCompanyService> {
  protected service = new CrmCompanyService();

  /** The companies this user may act in (drives the CRM company switcher). */
  async allowed(req: Request, res: Response) {
    const userId = (req as Request & { userId?: string }).userId || "";
    await this.handleRequest(() => this.service.allowed(userId), res, { successMessage: "Companies retrieved successfully!" });
  }
}

export default CrmCompanyController;
