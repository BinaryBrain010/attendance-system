/**
 * Admin-side partner management (gated by crm.partner.manage.*, Admin-only). Company-scoped via
 * requireCompany(); a company can only have partners when its CompanyConfig.partnerApiEnabled is true.
 * API keys are returned in full ONLY at creation; everything else exposes the prefix + last four only.
 */
import prisma from "../../../../core/models/base.model";
import { requireCompany } from "../../shared/company";
import { ForbiddenError, NotFoundError } from "../../../../core/errors/app.error";
import { generateApiKey, generateWebhookSecret } from "../helper/partnerKey";
import { resendDelivery as doResend } from "./partnerEvents.service";

const keyPublic = { id: true, label: true, keyPrefix: true, lastFour: true, status: true, lastUsedAt: true, revokedAt: true, createdAt: true };
// Never select webhookSecret for list/detail reads; it's only revealed on rotate.
const partnerPublic = { id: true, company: true, name: true, status: true, allowedIps: true, webhookUrl: true, createdAt: true, updatedAt: true };

class PartnerService {
  private co() { return requireCompany() as any; }

  private async assertPartnerApiEnabled(): Promise<void> {
    const cfg = await prisma.companyConfig.findUnique({ where: { key: this.co() }, select: { partnerApiEnabled: true } });
    if (!cfg?.partnerApiEnabled) throw new ForbiddenError("The Partner API is not enabled for this company.");
  }
  private async getOwned(id: string) {
    const p = await prisma.partner.findFirst({ where: { id, company: this.co(), isDeleted: null } });
    if (!p) throw new NotFoundError("Partner not found in this company.");
    return p;
  }

  list() {
    return prisma.partner.findMany({ where: { company: this.co(), isDeleted: null }, select: { ...partnerPublic, _count: { select: { apiKeys: true } } } as any, orderBy: { createdAt: "desc" } });
  }
  async getById(id: string) {
    await this.getOwned(id);
    const partner = await prisma.partner.findFirst({ where: { id }, select: partnerPublic });
    const apiKeys = await prisma.partnerApiKey.findMany({ where: { partnerId: id }, select: keyPublic, orderBy: { createdAt: "desc" } });
    return { ...partner, apiKeys };
  }

  async create(data: { name: string; webhookUrl?: string; allowedIps?: string[] }) {
    await this.assertPartnerApiEnabled();
    return prisma.partner.gpCreate({
      company: this.co(),
      name: data.name,
      webhookUrl: data.webhookUrl ?? null,
      allowedIps: data.allowedIps ?? [],
      webhookSecret: generateWebhookSecret(),
    });
  }

  async update(id: string, data: { name?: string; status?: string; webhookUrl?: string | null; allowedIps?: string[] }) {
    await this.getOwned(id);
    const patch: any = {};
    if (data.name !== undefined) patch.name = data.name;
    if (data.status !== undefined) patch.status = data.status;
    if (data.webhookUrl !== undefined) patch.webhookUrl = data.webhookUrl;
    if (data.allowedIps !== undefined) patch.allowedIps = data.allowedIps;
    return prisma.partner.gpUpdate(id, patch);
  }

  async remove(id: string) {
    await this.getOwned(id);
    return prisma.partner.gpSoftDelete(id);
  }

  /** Rotate the webhook signing secret. Returns the NEW secret once so the admin can hand it to the partner. */
  async rotateWebhookSecret(id: string) {
    await this.getOwned(id);
    const secret = generateWebhookSecret();
    await prisma.partner.gpUpdate(id, { webhookSecret: secret });
    return { webhookSecret: secret };
  }
  /** The signing secret, revealed on demand (admin needs it to configure the partner's receiver). */
  async revealWebhookSecret(id: string) {
    const p = await this.getOwned(id);
    return { webhookSecret: (p as any).webhookSecret };
  }

  /** Create an API key. The FULL key is returned ONCE here and never again (only its hash is stored). */
  async createKey(partnerId: string, label?: string) {
    await this.getOwned(partnerId);
    const gen = generateApiKey();
    const row = await prisma.partnerApiKey.create({
      data: { partnerId, label: label ?? null, keyPrefix: gen.keyPrefix, keyHash: gen.keyHash, lastFour: gen.lastFour },
      select: keyPublic,
    });
    return { ...row, key: gen.full }; // full key shown once
  }

  async revokeKey(keyId: string) {
    const key = await prisma.partnerApiKey.findUnique({ where: { id: keyId }, select: { id: true, partnerId: true, status: true } });
    if (!key) throw new NotFoundError("API key not found.");
    await this.getOwned(key.partnerId); // enforces company ownership
    if (key.status === "REVOKED") return { id: keyId, status: "REVOKED" };
    await prisma.partnerApiKey.update({ where: { id: keyId }, data: { status: "REVOKED", revokedAt: new Date() } });
    return { id: keyId, status: "REVOKED" };
  }

  /** Rotate a key = revoke the old one and issue a new one in one step. */
  async rotateKey(keyId: string) {
    const key = await prisma.partnerApiKey.findUnique({ where: { id: keyId }, select: { id: true, partnerId: true, label: true } });
    if (!key) throw new NotFoundError("API key not found.");
    await this.getOwned(key.partnerId);
    await prisma.partnerApiKey.update({ where: { id: keyId }, data: { status: "REVOKED", revokedAt: new Date() } });
    return this.createKey(key.partnerId, key.label ?? undefined);
  }

  async deliveries(partnerId: string, page = 1, pageSize = 50) {
    await this.getOwned(partnerId);
    const where = { partnerId };
    const take = Math.min(pageSize, 200);
    const [data, totalSize] = await Promise.all([
      prisma.webhookDelivery.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * take, take }),
      prisma.webhookDelivery.count({ where }),
    ]);
    return { data: data.map((d) => ({ ...d, eventId: Number(d.eventId) })), totalSize };
  }

  async resend(deliveryId: string) {
    const d = await prisma.webhookDelivery.findUnique({ where: { id: deliveryId }, select: { id: true, partnerId: true } });
    if (!d) throw new NotFoundError("Delivery not found.");
    await this.getOwned(d.partnerId);
    await doResend(deliveryId);
    return { id: deliveryId, status: "PENDING" };
  }

  async requestLogs(partnerId: string, page = 1, pageSize = 50) {
    await this.getOwned(partnerId);
    const where = { partnerId };
    const take = Math.min(pageSize, 200);
    const [data, totalSize] = await Promise.all([
      prisma.partnerRequestLog.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * take, take }),
      prisma.partnerRequestLog.count({ where }),
    ]);
    return { data, totalSize };
  }
}

export default PartnerService;
