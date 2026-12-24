import prisma from "../../../../../core/models/base.model";
import { requireCompany } from "../../../shared/company";
import { ForbiddenError } from "../../../../../core/errors/app.error";
import { emitProductChange } from "../../../Partner/services/partnerEvents.service";

const currentPrice = { where: { isDeleted: null, validTo: null } };
// Detail include: full image (base64 data URL in `url`) for a single product.
const include = {
  category: { select: { id: true, name: true } },
  brand: { select: { id: true, name: true } },
  variants: { where: { isDeleted: null } },
  images: { where: { isDeleted: null } },
  prices: currentPrice,
};
// List include: the small `thumbUrl` only, never the full base64 `url` — a list of products with
// embedded images (post-catalogue-import) would otherwise ship ~25KB/row (5MB for getAll). Lists/pickers
// don't need the full image; the detail view (getById) does.
const listInclude = {
  category: { select: { id: true, name: true } },
  brand: { select: { id: true, name: true } },
  variants: { where: { isDeleted: null } },
  images: { where: { isDeleted: null }, select: { id: true, isPrimary: true, sortOrder: true, thumbUrl: true } },
  prices: currentPrice,
};

// Catalogue is per-company (SolarMax sells different products). Every query is scoped to the
// selected company; sub-row sales aggregates are filtered through their parent order/quotation/return.
class ProductService {
  private co() { return requireCompany() as any; }
  private async assertProductCompany(id: string): Promise<void> {
    const p = await prisma.product.findFirst({ where: { id, company: this.co() }, select: { id: true } });
    if (!p) throw new ForbiddenError("Product is outside the selected company");
  }
  getAll() {
    return prisma.product.findMany({ where: { isDeleted: null, company: this.co() }, include: listInclude, orderBy: { name: "asc" } });
  }
  async get(page = 1, pageSize = 10) {
    const where = { isDeleted: null, company: this.co() };
    const skip = (page - 1) * pageSize;
    const [data, totalSize] = await Promise.all([
      prisma.product.findMany({ where, include: listInclude, skip, take: pageSize, orderBy: { name: "asc" } }),
      prisma.product.count({ where }),
    ]);
    return { data, totalSize };
  }
  getDeleted(page = 1, pageSize = 10) {
    return prisma.product.gpPgFindDeletedMany(page, pageSize);
  }
  getById(id: string) {
    return prisma.product.findFirst({ where: { id, isDeleted: null, company: this.co() }, include });
  }
  byCategory(categoryId: string) {
    return prisma.product.findMany({ where: { isDeleted: null, company: this.co(), categoryId }, include: listInclude, orderBy: { name: "asc" } });
  }
  /**
   * Sales of a product: sold qty + revenue from DELIVERED order lines, quoted qty, returned qty, and
   * recent orders/quotations containing it. cost/margin fields are emitted here and stripped by the
   * controller (stripCost) unless the caller holds crm.catalogue.cost.*. Line items carry a loose
   * productId (no relation), so we query the item tables directly.
   */
  async sales(productId: string) {
    await this.assertProductCompany(productId);
    const co = this.co();
    // Sub-row isolation: line items are filtered through their parent order/quotation/return company.
    const [orderItems, quoteItems, returnItems, recentOrders, recentQuotes] = await Promise.all([
      prisma.salesOrderItem.findMany({ where: { productId, isDeleted: null, order: { isDeleted: null, status: "DELIVERED", company: co } }, select: { quantity: true, lineTotal: true, unitCost: true } }),
      prisma.quotationItem.findMany({ where: { productId, isDeleted: null, quotation: { company: co } }, select: { quantity: true } }),
      prisma.returnItem.findMany({ where: { productId, isDeleted: null, return: { company: co } }, select: { quantity: true } }),
      prisma.salesOrderItem.findMany({ where: { productId, isDeleted: null, order: { company: co } }, select: { quantity: true, unitPrice: true, lineTotal: true, order: { select: { id: true, orderNo: true, customerName: true, status: true, createdAt: true } } }, orderBy: { id: "desc" }, take: 10 }),
      prisma.quotationItem.findMany({ where: { productId, isDeleted: null, quotation: { company: co } }, select: { quantity: true, unitPrice: true, quotation: { select: { id: true, quotationNo: true, version: true, customerName: true, status: true, createdAt: true } } }, orderBy: { id: "desc" }, take: 10 }),
    ]);
    const soldQty = orderItems.reduce((t, i) => t + (i.quantity || 0), 0);
    const revenue = orderItems.reduce((t, i) => t + (i.lineTotal || 0), 0);
    let cost = 0, costedLines = 0, pendingLines = 0;
    for (const i of orderItems) { if (i.unitCost != null) { cost += i.unitCost * (i.quantity || 0); costedLines++; } else pendingLines++; }
    const margin = costedLines ? revenue - cost : null;
    return {
      soldQty, revenue,
      cost, margin, marginPct: margin != null && revenue ? Math.round((margin / revenue) * 100) : null, costedLines, pendingLines,
      quotedQty: quoteItems.reduce((t, i) => t + (i.quantity || 0), 0),
      returnedQty: returnItems.reduce((t, i) => t + (i.quantity || 0), 0),
      recentOrders: recentOrders.map((i) => ({ ...(i.order as any), quantity: i.quantity, unitPrice: i.unitPrice, lineTotal: i.lineTotal })),
      recentQuotations: recentQuotes.map((i) => ({ ...(i.quotation as any), quantity: i.quantity, unitPrice: i.unitPrice })),
    };
  }
  total() {
    return prisma.product.count({ where: { isDeleted: null, company: this.co() } });
  }
  async create(data: any) {
    const created = await prisma.product.gpCreate({ ...data, company: requireCompany() });
    const p = Array.isArray(created) ? created[0] : created;
    if (p?.id) await emitProductChange(this.co(), p.id, p.sku, "CREATED");
    return created;
  }
  async update(id: string, data: any) {
    await this.assertProductCompany(id);
    if (Object.prototype.hasOwnProperty.call(data, "company")) delete data.company;
    const updated = await prisma.product.gpUpdate(id, data);
    await emitProductChange(this.co(), id, (updated as any)?.sku ?? "", "UPDATED");
    return updated;
  }
  /** Quick in/out stock toggle + optional tracked quantity from the product screen. Emits STOCK_CHANGED. */
  async setStock(id: string, data: { stockStatus?: string; trackStock?: boolean; stockQuantity?: number | null }) {
    await this.assertProductCompany(id);
    const patch: any = {};
    if (data.stockStatus !== undefined) patch.stockStatus = data.stockStatus;
    if (data.trackStock !== undefined) patch.trackStock = data.trackStock;
    if (data.stockQuantity !== undefined) patch.stockQuantity = data.stockQuantity;
    const updated = await prisma.product.gpUpdate(id, patch);
    await emitProductChange(this.co(), id, (updated as any)?.sku ?? "", "STOCK_CHANGED");
    return updated;
  }
  async addVariant(productId: string, v: any) {
    await this.assertProductCompany(productId);
    return prisma.productVariant.create({ data: { productId, name: v.name, attributes: v.attributes ?? undefined, skuSuffix: v.skuSuffix ?? null, isActive: v.isActive ?? true } });
  }
  async addImage(productId: string, img: any) {
    await this.assertProductCompany(productId);
    return prisma.productImage.create({ data: { productId, url: img.url, isPrimary: img.isPrimary ?? false, sortOrder: img.sortOrder ?? 0 } });
  }
  async remove(id: string) {
    await this.assertProductCompany(id);
    const p = await prisma.product.findUnique({ where: { id }, select: { sku: true } });
    const res = await prisma.product.gpSoftDelete(id);
    await emitProductChange(this.co(), id, p?.sku ?? "", "DELETED");
    return res;
  }
  async restore(id: string) {
    return prisma.product.gpRestore(id);
  }
  /** Typeahead for the quotation/order product picker: matches name or SKU, and returns each
   * product with its variants and current prices (cost stripped by the controller) so the picker
   * can show the tier price and block pending lines without extra round-trips. */
  async search(term: string, page = 1, pageSize = 10) {
    const t = String(term ?? "").trim();
    const where: any = { isDeleted: null, company: this.co() };
    if (t) where.OR = [
      { name: { contains: t, mode: "insensitive" } },
      { sku: { contains: t, mode: "insensitive" } },
    ];
    const skip = (page - 1) * pageSize;
    const [data, totalSize] = await Promise.all([
      prisma.product.findMany({ where, include: listInclude, skip, take: pageSize, orderBy: { name: "asc" } }),
      prisma.product.count({ where }),
    ]);
    return { data, totalSize };
  }
}

export default ProductService;
