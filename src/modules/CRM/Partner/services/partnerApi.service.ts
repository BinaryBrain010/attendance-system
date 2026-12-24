/**
 * Read-only data for the public Partner API. Every method is scoped to the PARTNER'S company (resolved
 * from the API key, never from a header or body) and returns only active, published products. SolarMax /
 * PowerHighway data is unreachable here because the company is fixed to the partner's own.
 */
import prisma from "../../../../core/models/base.model";
import { toPartnerProduct, partnerProductInclude, PartnerProductDTO } from "../shared/partnerDto";

const MAX_LIMIT = 200;

function clampLimit(limit: any): number {
  const n = Number(limit);
  if (!Number.isFinite(n) || n <= 0) return 50;
  return Math.min(Math.floor(n), MAX_LIMIT);
}

class PartnerApiService {
  async listProducts(company: string, opts: { page?: any; limit?: any; updatedSince?: any }): Promise<{ products: PartnerProductDTO[]; page: number; limit: number; total: number }> {
    const limit = clampLimit(opts.limit);
    const page = Math.max(1, Math.floor(Number(opts.page) || 1));
    const where: any = { company: company as any, status: "ACTIVE", isDeleted: null };
    if (opts.updatedSince) {
      const since = new Date(opts.updatedSince);
      if (!isNaN(since.getTime())) where.updatedAt = { gte: since };
    }
    const [rows, total] = await Promise.all([
      prisma.product.findMany({ where, include: partnerProductInclude as any, orderBy: { sku: "asc" }, skip: (page - 1) * limit, take: limit }),
      prisma.product.count({ where }),
    ]);
    return { products: rows.map((p) => toPartnerProduct(p, { images: "thumb" })), page, limit, total };
  }

  async getProduct(company: string, sku: string): Promise<PartnerProductDTO | null> {
    const p = await prisma.product.findFirst({ where: { company: company as any, sku, status: "ACTIVE", isDeleted: null }, include: partnerProductInclude as any });
    return p ? toPartnerProduct(p, { images: "full" }) : null;
  }

  /** Delta feed. Returns events with id > since (the cursor), oldest first, plus the new cursor. */
  async changes(company: string, since: any, limit: any): Promise<{ changes: any[]; nextCursor: number; hasMore: boolean }> {
    const take = clampLimit(limit);
    let cursor = 0;
    try { cursor = since != null && since !== "" ? Number(BigInt(String(since))) : 0; } catch { cursor = 0; }
    const events = await prisma.productChangeEvent.findMany({
      where: { company: company as any, id: { gt: BigInt(cursor) } },
      orderBy: { id: "asc" },
      take: take + 1, // fetch one extra to detect hasMore
    });
    const hasMore = events.length > take;
    const page = hasMore ? events.slice(0, take) : events;

    // Batch-load the current product for the non-deleted events in this page.
    const productIds = Array.from(new Set(page.filter((e) => e.type !== "DELETED").map((e) => e.productId)));
    const products = productIds.length
      ? await prisma.product.findMany({ where: { id: { in: productIds } }, include: partnerProductInclude as any })
      : [];
    const byId = new Map(products.map((p: any) => [p.id, p]));

    const changes = page.map((e) => {
      const base = { cursor: Number(e.id), type: e.type.toLowerCase(), sku: e.sku, occurredAt: new Date(e.createdAt).toISOString() };
      if (e.type === "DELETED") return { ...base, product: { sku: e.sku, deleted: true } };
      const prod = byId.get(e.productId);
      return { ...base, product: prod ? toPartnerProduct(prod, { images: "thumb" }) : { sku: e.sku } };
    });
    const nextCursor = page.length ? Number(page[page.length - 1].id) : cursor;
    return { changes, nextCursor, hasMore };
  }
}

export default PartnerApiService;
