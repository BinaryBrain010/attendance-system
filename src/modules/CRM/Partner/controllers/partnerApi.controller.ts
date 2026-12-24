/**
 * Public Partner API handlers. These return a clean JSON contract (NOT the portal's ApiResponse
 * envelope) and read the company only from req.partner (set by partnerApiKeyAuth) — never from input.
 */
import { Response } from "express";
import PartnerApiService from "../services/partnerApi.service";
import { PartnerReq } from "../middleware/partnerApiKey";
import logger from "../../../../core/logger/logger";

const service = new PartnerApiService();

function company(req: PartnerReq): string {
  return req.partner!.company;
}
function serverError(res: Response, e: any) {
  logger.error(`[partnerApi] handler error: ${e?.message || e}`);
  res.status(500).json({ error: { status: 500, message: "Internal error." } });
}

class PartnerApiController {
  async products(req: PartnerReq, res: Response) {
    try {
      const { page, limit, updatedSince } = req.query as any;
      const result = await service.listProducts(company(req), { page, limit, updatedSince });
      res.json({ data: result.products, page: result.page, limit: result.limit, total: result.total });
    } catch (e) { serverError(res, e); }
  }

  async product(req: PartnerReq, res: Response) {
    try {
      const sku = String(req.params.sku || "");
      const product = await service.getProduct(company(req), sku);
      if (!product) { res.status(404).json({ error: { status: 404, message: "Product not found." } }); return; }
      res.json({ data: product });
    } catch (e) { serverError(res, e); }
  }

  async changes(req: PartnerReq, res: Response) {
    try {
      const { since, limit } = req.query as any;
      const result = await service.changes(company(req), since, limit);
      res.json({ data: result.changes, nextCursor: result.nextCursor, hasMore: result.hasMore });
    } catch (e) { serverError(res, e); }
  }
}

export default PartnerApiController;
