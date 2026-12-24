import { Request, Response } from "express";
import BaseController from "../../../../core/controllers/base.controller";
import PartnerService from "../services/partner.service";

class PartnerController extends BaseController<PartnerService> {
  protected service = new PartnerService();

  async list(_req: Request, res: Response) {
    await this.handleRequest(() => this.service.list(), res, { successMessage: "Partners retrieved successfully!" });
  }
  async getById(req: Request, res: Response) {
    await this.handleRequest(() => this.service.getById(req.body.id), res, { successMessage: "Partner retrieved successfully!" });
  }
  async create(req: Request, res: Response) {
    const { name, webhookUrl, allowedIps } = req.body;
    await this.handleRequest(() => this.service.create({ name, webhookUrl, allowedIps }), res, {
      successMessage: "Partner created successfully!", statusCode: 201,
      logActivity: { action: "CREATE", entityType: "Partner", entityId: (r: any) => r?.[0]?.id ?? r?.id, description: `Partner created: ${name}` }, req,
    });
  }
  async update(req: Request, res: Response) {
    const { id, ...rest } = req.body;
    await this.handleRequest(() => this.service.update(id, rest), res, {
      successMessage: "Partner updated successfully!",
      logActivity: { action: "UPDATE", entityType: "Partner", entityId: id, description: "Partner updated" }, req,
    });
  }
  async remove(req: Request, res: Response) {
    await this.handleRequest(() => this.service.remove(req.body.id), res, {
      successMessage: "Partner deleted successfully!",
      logActivity: { action: "DELETE", entityType: "Partner", entityId: req.body.id, description: "Partner deleted" }, req,
    });
  }
  async rotateSecret(req: Request, res: Response) {
    await this.handleRequest(() => this.service.rotateWebhookSecret(req.body.id), res, {
      successMessage: "Webhook secret rotated. Copy it now — it is shown only once.",
      logActivity: { action: "UPDATE", entityType: "Partner", entityId: req.body.id, description: "Webhook secret rotated" }, req,
    });
  }
  async revealSecret(req: Request, res: Response) {
    await this.handleRequest(() => this.service.revealWebhookSecret(req.body.id), res, { successMessage: "Webhook secret retrieved." });
  }
  async createKey(req: Request, res: Response) {
    const { partnerId, label } = req.body;
    await this.handleRequest(() => this.service.createKey(partnerId, label), res, {
      successMessage: "API key created. Copy it now — it is shown only once.", statusCode: 201,
      logActivity: { action: "CREATE", entityType: "Partner", entityId: partnerId, description: "API key created" }, req,
    });
  }
  async revokeKey(req: Request, res: Response) {
    await this.handleRequest(() => this.service.revokeKey(req.body.id), res, {
      successMessage: "API key revoked.",
      logActivity: { action: "UPDATE", entityType: "Partner", entityId: req.body.id, description: "API key revoked" }, req,
    });
  }
  async rotateKey(req: Request, res: Response) {
    await this.handleRequest(() => this.service.rotateKey(req.body.id), res, {
      successMessage: "API key rotated. Copy the new key now — it is shown only once.", statusCode: 201,
      logActivity: { action: "UPDATE", entityType: "Partner", entityId: req.body.id, description: "API key rotated" }, req,
    });
  }
  async deliveries(req: Request, res: Response) {
    const { partnerId, page, pageSize } = req.body;
    await this.handleRequest(() => this.service.deliveries(partnerId, page, pageSize), res, { successMessage: "Deliveries retrieved successfully!" });
  }
  async resend(req: Request, res: Response) {
    await this.handleRequest(() => this.service.resend(req.body.id), res, {
      successMessage: "Delivery queued for resend.",
      logActivity: { action: "UPDATE", entityType: "Partner", description: "Webhook delivery resent" }, req,
    });
  }
  async requestLogs(req: Request, res: Response) {
    const { partnerId, page, pageSize } = req.body;
    await this.handleRequest(() => this.service.requestLogs(partnerId, page, pageSize), res, { successMessage: "Request logs retrieved successfully!" });
  }
}

export default PartnerController;
