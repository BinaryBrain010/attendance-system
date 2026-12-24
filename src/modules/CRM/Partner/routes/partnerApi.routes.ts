import { Router } from "express";
import rateLimit from "express-rate-limit";
import PartnerApiController from "../controllers/partnerApi.controller";
import { partnerApiKeyAuth, partnerRequestLogger, PartnerReq } from "../middleware/partnerApiKey";

/**
 * PUBLIC Partner API. Mounts at /partner (in the app's openRoutes, so NO portal JWT/RBAC). Each call is
 * logged, rate-limited per API key, and authenticated by X-API-Key -> partner/company.
 *   GET /partner/v1/products        ?page&limit&updatedSince
 *   GET /partner/v1/products/:sku
 *   GET /partner/v1/changes         ?since=<cursor>&limit
 */
const apiLimiter = rateLimit({
  windowMs: Number(process.env.PARTNER_API_RATE_WINDOW_MS || 60_000),
  max: Number(process.env.PARTNER_API_RATE_MAX || 120),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => String(req.headers["x-api-key"] || req.ip || ""),
  message: { error: { status: 429, message: "Rate limit exceeded. Slow down and retry shortly." } },
});

class PartnerRoutes {
  private router: Router;
  private controller: PartnerApiController;

  constructor() {
    this.router = Router();
    this.controller = new PartnerApiController();
    this.initializeRoutes();
  }

  private initializeRoutes(): void {
    const c = this.controller;
    // Order matters: log every call first, then rate-limit, then authenticate.
    this.router.use(partnerRequestLogger);
    this.router.use(apiLimiter);
    this.router.use(partnerApiKeyAuth);
    this.router.get("/v1/products", (req, res) => c.products(req as PartnerReq, res));
    this.router.get("/v1/products/:sku", (req, res) => c.product(req as PartnerReq, res));
    this.router.get("/v1/changes", (req, res) => c.changes(req as PartnerReq, res));
  }

  public getRouter(): Router { return this.router; }
}

export default PartnerRoutes;
