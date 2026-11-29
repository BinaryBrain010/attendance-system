import prisma from "../../../../../core/models/base.model";
import { requireCompany } from "../../../shared/company";
import { ForbiddenError } from "../../../../../core/errors/app.error";

// Bundles are per-company. Every query is scoped to the selected company.
class BundleService {
  private co() { return requireCompany() as any; }
  private async assertCompany(id: string) {
    const b = await prisma.bundle.findFirst({ where: { id, company: this.co() }, select: { id: true } });
    if (!b) throw new ForbiddenError("Bundle is outside the selected company");
  }
  getAll() {
    return prisma.bundle.findMany({ where: { isDeleted: null, company: this.co() }, include: { items: { where: { isDeleted: null } } } });
  }
  get(page = 1, pageSize = 10) {
    return prisma.bundle.gpPgFindMany(page, pageSize, { company: this.co() });
  }
  getDeleted(page = 1, pageSize = 10) {
    return prisma.bundle.gpPgFindDeletedMany(page, pageSize);
  }
  getById(id: string) {
    return prisma.bundle.findFirst({ where: { id, isDeleted: null, company: this.co() }, include: { items: { where: { isDeleted: null } } } });
  }
  total() {
    return prisma.bundle.gpCount({ company: this.co() });
  }
  create(data: any) {
    const { items, ...rest } = data;
    return prisma.bundle.create({
      data: {
        ...rest, company: requireCompany(),
        items: Array.isArray(items) && items.length ? { create: items.map((i: any) => ({ productId: i.productId, variantId: i.variantId ?? null, quantity: i.quantity ?? 1 })) } : undefined,
      },
      include: { items: true },
    });
  }
  async update(id: string, data: any) {
    await this.assertCompany(id);
    const { items, company, ...rest } = data;
    return prisma.bundle.gpUpdate(id, rest);
  }
  async addItem(bundleId: string, item: any) {
    await this.assertCompany(bundleId);
    return prisma.bundleItem.create({ data: { bundleId, productId: item.productId, variantId: item.variantId ?? null, quantity: item.quantity ?? 1 } });
  }
  async remove(id: string) {
    await this.assertCompany(id);
    return prisma.bundle.gpSoftDelete(id);
  }
  restore(id: string) {
    return prisma.bundle.gpRestore(id);
  }
  search(term: string, page = 1, pageSize = 10) {
    return prisma.bundle.gpSearch(term, ["name", "description"], page, pageSize, { company: this.co() });
  }
}

export default BundleService;
