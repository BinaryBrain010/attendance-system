import prisma from "../../../../core/models/base.model";
import { allowedCompanies } from "../../shared/company";

/** The companies the caller may act in (for the CRM company switcher). */
class CrmCompanyService {
  async allowed(userId: string) {
    const keys = await allowedCompanies(userId);
    const configs = await prisma.companyConfig.findMany({ where: { key: { in: keys } } });
    const byKey = new Map(configs.map((c: any) => [c.key, c]));
    // Preserve allowed() order (already sorted by CompanyConfig.sortOrder).
    return keys.map((k) => {
      const c: any = byKey.get(k);
      return { key: k, name: c?.name || k, code: c?.code || k, partnerApiEnabled: !!c?.partnerApiEnabled, shopifyEnabled: !!c?.shopifyEnabled };
    });
  }
}

export default CrmCompanyService;
