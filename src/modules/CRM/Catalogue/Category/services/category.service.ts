import prisma from "../../../../../core/models/base.model";
import { requireCompany } from "../../../shared/company";
import { ForbiddenError } from "../../../../../core/errors/app.error";

// Categories are per-company (separate catalogue). Every query is scoped to the selected company.
class CategoryService {
  private co() { return { company: requireCompany() as any }; }
  private async assertCompany(id: string) {
    const c = await prisma.category.findFirst({ where: { id, ...this.co() }, select: { id: true } });
    if (!c) throw new ForbiddenError("Category is outside the selected company");
  }
  getAll() {
    return prisma.category.gpFindMany(this.co());
  }
  get(page = 1, pageSize = 10) {
    return prisma.category.gpPgFindMany(page, pageSize, this.co());
  }
  getDeleted(page = 1, pageSize = 10) {
    return prisma.category.gpPgFindDeletedMany(page, pageSize);
  }
  getById(id: string) {
    return prisma.category.gpFindById(id, this.co());
  }
  total() {
    return prisma.category.gpCount(this.co());
  }
  create(data: any) {
    return prisma.category.gpCreate({ ...data, company: requireCompany() });
  }
  async update(id: string, data: any) {
    await this.assertCompany(id);
    if (Object.prototype.hasOwnProperty.call(data, "company")) delete data.company;
    return prisma.category.gpUpdate(id, data);
  }
  async remove(id: string) {
    await this.assertCompany(id);
    return prisma.category.gpSoftDelete(id);
  }
  restore(id: string) {
    return prisma.category.gpRestore(id);
  }
  search(term: string, page = 1, pageSize = 10) {
    return prisma.category.gpSearch(term, ["name", "description"], page, pageSize, this.co());
  }
}

export default CategoryService;
