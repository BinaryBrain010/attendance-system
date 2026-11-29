import prisma from "../../../../../core/models/base.model";
import { requireCompany } from "../../../shared/company";
import { ForbiddenError } from "../../../../../core/errors/app.error";

// Brands are per-company. Every query is scoped to the selected company.
class BrandService {
  private co() { return { company: requireCompany() as any }; }
  private async assertCompany(id: string) {
    const b = await prisma.brand.findFirst({ where: { id, ...this.co() }, select: { id: true } });
    if (!b) throw new ForbiddenError("Brand is outside the selected company");
  }
  getAll() {
    return prisma.brand.gpFindMany(this.co());
  }
  get(page = 1, pageSize = 10) {
    return prisma.brand.gpPgFindMany(page, pageSize, this.co());
  }
  getDeleted(page = 1, pageSize = 10) {
    return prisma.brand.gpPgFindDeletedMany(page, pageSize);
  }
  getById(id: string) {
    return prisma.brand.gpFindById(id, this.co());
  }
  total() {
    return prisma.brand.gpCount(this.co());
  }
  create(data: any) {
    return prisma.brand.gpCreate({ ...data, company: requireCompany() });
  }
  async update(id: string, data: any) {
    await this.assertCompany(id);
    if (Object.prototype.hasOwnProperty.call(data, "company")) delete data.company;
    return prisma.brand.gpUpdate(id, data);
  }
  async remove(id: string) {
    await this.assertCompany(id);
    return prisma.brand.gpSoftDelete(id);
  }
  restore(id: string) {
    return prisma.brand.gpRestore(id);
  }
  search(term: string, page = 1, pageSize = 10) {
    return prisma.brand.gpSearch(term, ["name"], page, pageSize, this.co());
  }
}

export default BrandService;
