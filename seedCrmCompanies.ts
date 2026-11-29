/**
 * Multi-company CRM seed (UPSERT-ONLY). LOCAL by default; pass --allow-remote to run against another
 * database (production), on purpose.
 *
 * 1. CompanyConfig rows (table-driven names + doc-code prefixes + flags):
 *      Okasha Smart (OK) — partner API + Shopify enabled; SolarMax (SM); PowerHighway (PH, inactive).
 * 2. AppFeatures crm.company.* / crm.company.okasha.* / crm.company.solarmax.* / crm.company.powerhighway.*
 * 3. Grants (added to the role's existing list; nothing removed):
 *      Admin, Executives     -> both companies (okasha + solarmax)
 *      Sales Manager         -> okasha only (the Okasha sales team; a SolarMax manager is handled by a
 *                               SolarMax agent record or an explicit crm.company.solarmax.* grant)
 *      Order Ops             -> okasha (ops process Okasha orders and may have no agent row)
 *    NOTE: the Sales Agent role gets NO crm.company.* feature on purpose — an agent's company comes
 *    ONLY from their active SalesAgent record(s). These feature grants exist only for non-agent roles
 *    (managers / ops / admins / executives) that have no agent row to derive a company from.
 *
 *   npx ts-node seedCrmCompanies.ts [--dry-run] [--allow-remote]
 */
import prisma from "./src/core/models/base.model";
import { runAsSystem } from "./src/core/context/requestContext";

const DB = process.env.DATABASE_URL || "";
const host = (() => { try { return DB.split("://")[1].split("@").pop()!.split("/")[0].split(":")[0]; } catch { return ""; } })();
if (!["localhost", "127.0.0.1", "[::1]"].includes(host) && !process.argv.includes("--allow-remote")) {
  console.error(`[seedCrmCompanies] REFUSING — DATABASE_URL host "${host}" is not local. Pass --allow-remote to run it there on purpose.`);
  process.exit(2);
}
const DRY = process.argv.includes("--dry-run");

const COMPANIES = [
  { key: "OKASHASMART", name: "Okasha Smart", code: "OK", partnerApiEnabled: true, shopifyEnabled: true, isActive: true, sortOrder: 0 },
  { key: "SOLARMAX", name: "SolarMax", code: "SM", partnerApiEnabled: false, shopifyEnabled: false, isActive: true, sortOrder: 1 },
  { key: "POWERHIGHWAY", name: "PowerHighway", code: "PH", partnerApiEnabled: false, shopifyEnabled: false, isActive: false, sortOrder: 2 },
];

type F = [name: string, parent: string | null, label: string];
const FEATURES: F[] = [
  ["crm.company.*", "crm.*", "CRM company access"],
  ["crm.company.okasha.*", "crm.company.*", "Access Okasha Smart CRM"],
  ["crm.company.solarmax.*", "crm.company.*", "Access SolarMax CRM"],
  ["crm.company.powerhighway.*", "crm.company.*", "Access PowerHighway CRM"],
];

const OKASHA = "crm.company.okasha.*";
const SOLARMAX = "crm.company.solarmax.*";
const GRANTS: Record<string, string[]> = {
  Admin: [OKASHA, SOLARMAX],
  Executives: [OKASHA, SOLARMAX],
  "Sales Manager": [OKASHA],
  "Order Ops": [OKASHA],
  // "Sales Agent" is intentionally omitted — agents get their company from their SalesAgent record.
};

async function main() {
  for (const c of COMPANIES) {
    if (DRY) { console.log(`[dry-run] CompanyConfig ${c.key} (${c.code})`); continue; }
    await prisma.companyConfig.upsert({
      where: { key: c.key },
      update: { name: c.name, code: c.code, partnerApiEnabled: c.partnerApiEnabled, shopifyEnabled: c.shopifyEnabled, isActive: c.isActive, sortOrder: c.sortOrder },
      create: c,
    });
  }
  console.log(`[seedCrmCompanies] CompanyConfig ${DRY ? "to upsert" : "upserted"}: ${COMPANIES.length}`);

  for (const [name, parentFeatureId, label] of FEATURES) {
    if (DRY) { console.log(`[dry-run] feature ${name}`); continue; }
    await prisma.appFeature.upsert({
      where: { name },
      update: { parentFeatureId: parentFeatureId ?? null, label, isDeleted: null },
      create: { name, parentFeatureId: parentFeatureId ?? null, label, createdAt: new Date() },
    });
  }
  console.log(`[seedCrmCompanies] features ${DRY ? "to upsert" : "upserted"}: ${FEATURES.length}`);

  for (const [roleName, keys] of Object.entries(GRANTS)) {
    const role = await prisma.role.findFirst({ where: { name: roleName, isDeleted: null } as any, select: { id: true } });
    if (!role) { console.log(`[seedCrmCompanies] role "${roleName}" not found — skipped`); continue; }
    const fp: any = await prisma.featurePermission.findFirst({ where: { parentType: "Role", parentId: role.id, isDeleted: null } as any });
    const current: string[] = Array.isArray(fp?.permissions?.allowedFeatures) ? fp.permissions.allowedFeatures : [];
    const add = keys.filter((k) => !current.includes(k));
    if (!add.length) { console.log(`[seedCrmCompanies] ${roleName}: already has all ${keys.length}`); continue; }
    console.log(`[seedCrmCompanies] ${roleName}: ${DRY ? "would add" : "adding"} ${add.join(", ")}`);
    if (DRY) continue;
    const permissions = { ...(fp?.permissions || {}), allowedFeatures: [...current, ...add] };
    if (fp) await prisma.featurePermission.update({ where: { id: fp.id }, data: { permissions } as any });
    else await prisma.featurePermission.create({ data: { parentType: "Role", parentId: role.id, permissions, createdAt: new Date() } as any });
  }
  await prisma.$disconnect();
}
runAsSystem(() => main()).catch((e) => { console.error("[seedCrmCompanies] error", e); process.exit(1); });
