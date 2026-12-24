/**
 * Partner Catalogue API feature seed (UPSERT-ONLY). Registers the explicit-only feature that gates
 * partner management and grants it to Admin. Nothing is removed. Also rewrites qa/_livefeatures.json so
 * the featuremap generator sees the new feature.
 *   npx ts-node seedPartnerFeatures.ts                 (local)
 *   npx ts-node seedPartnerFeatures.ts --allow-remote  (prod)
 */
import fs from "fs";
import path from "path";
import prisma from "./src/core/models/base.model";
import { runAsSystem } from "./src/core/context/requestContext";

const DB = process.env.DATABASE_URL || "";
const host = (() => { try { return DB.split("://")[1].split("@").pop()!.split("/")[0].split(":")[0]; } catch { return ""; } })();
if (!["localhost", "127.0.0.1", "[::1]"].includes(host) && !process.argv.includes("--allow-remote")) {
  console.error(`[seedPartnerFeatures] REFUSING — DATABASE_URL host "${host}" is not local. Re-run with --allow-remote for prod.`); process.exit(2);
}

type F = [name: string, parent: string | null, label: string];
const FEATURES: F[] = [
  ["crm.partner.*", null, "Partner Catalogue API"],
  ["crm.partner.manage.*", "crm.partner.*", "Manage Partners & API Keys"],
];
const MANAGE = "crm.partner.manage.*";
const GRANTS: Record<string, string[]> = { Admin: [MANAGE] };

async function main() {
  for (const [name, parentFeatureId, label] of FEATURES) {
    await prisma.appFeature.upsert({
      where: { name },
      update: { parentFeatureId: parentFeatureId ?? null, label, isDeleted: null },
      create: { name, parentFeatureId: parentFeatureId ?? null, label, createdAt: new Date() },
    });
  }
  console.log(`[seedPartnerFeatures] features upserted: ${FEATURES.length}`);

  for (const [roleName, keys] of Object.entries(GRANTS)) {
    const role = await prisma.role.findFirst({ where: { name: roleName, isDeleted: null } as any, select: { id: true } });
    if (!role) { console.log(`[seedPartnerFeatures] role "${roleName}" not found — skipped`); continue; }
    const fp: any = await prisma.featurePermission.findFirst({ where: { parentType: "Role", parentId: role.id, isDeleted: null } as any });
    const current: string[] = Array.isArray(fp?.permissions?.allowedFeatures) ? fp.permissions.allowedFeatures : [];
    const add = keys.filter((k) => !current.includes(k));
    if (!add.length) { console.log(`[seedPartnerFeatures] ${roleName}: already has ${keys.join(", ")}`); continue; }
    const permissions = { ...(fp?.permissions || {}), allowedFeatures: [...current, ...add] };
    if (fp) await prisma.featurePermission.update({ where: { id: fp.id }, data: { permissions } as any });
    else await prisma.featurePermission.create({ data: { parentType: "Role", parentId: role.id, permissions, createdAt: new Date() } as any });
    console.log(`[seedPartnerFeatures] ${roleName}: granted ${add.join(", ")}`);
  }

  const all = await prisma.appFeature.findMany({ where: { isDeleted: null }, select: { name: true } });
  fs.writeFileSync(path.join(__dirname, "qa", "_livefeatures.json"), JSON.stringify(all.map((f) => f.name).sort(), null, 2));
  console.log(`[seedPartnerFeatures] qa/_livefeatures.json rewritten (${all.length} features)`);
  await prisma.$disconnect();
}
runAsSystem(() => main()).catch((e) => { console.error("[seedPartnerFeatures] error", e); process.exit(1); });
