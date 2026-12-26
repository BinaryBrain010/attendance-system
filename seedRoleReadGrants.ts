/**
 * Upsert-only role grant seed (Dec 2026). Grants a few read-only features that two roles were missing:
 *   Sales Agent        -> crm.agent.read.*
 *   Attendance Manager -> leaveConfig.read.*, unit.read.*
 *
 * UPSERT-ONLY: never removes a grant; only adds a target if the role does not already hold it
 * (exact OR via an ancestor wildcard, matching the RBAC `holds` rule). Prints a BEFORE/AFTER report.
 * DRY-RUN by default — pass --apply to write. --allow-remote is required for a non-local DB.
 *
 *   npx ts-node seedRoleReadGrants.ts                       # dry run (local)
 *   npx ts-node seedRoleReadGrants.ts --allow-remote        # dry run (prod) — read-only
 *   npx ts-node seedRoleReadGrants.ts --apply --allow-remote # write (prod)
 */
import prisma from "./src/core/models/base.model";
import { runAsSystem } from "./src/core/context/requestContext";
import { requiresExplicitGrant } from "./src/middleware/rbac/explicitFeatures";

const DB = process.env.DATABASE_URL || "";
const host = (() => { try { return DB.split("://")[1].split("@").pop()!.split("/")[0].split(":")[0]; } catch { return ""; } })();
if (!["localhost", "127.0.0.1", "[::1]"].includes(host) && !process.argv.includes("--allow-remote")) {
  console.error(`[seedRoleReadGrants] REFUSING — DATABASE_URL host "${host}" is not local. Re-run with --allow-remote for prod.`); process.exit(2);
}
const APPLY = process.argv.includes("--apply");

// Roles -> features to grant. Keep this list exactly what was requested; nothing else is touched.
const GRANTS: Record<string, string[]> = {
  "Sales Agent": ["crm.agent.read.*"],
  "Attendance Manager": ["leaveConfig.read.*", "unit.read.*"],
};

// Mirror of src/middleware/rbac/requirePermission.ts so "already held" matches enforcement exactly.
function ancestorsOf(f: string): string[] {
  if (!f.endsWith(".*")) return [];
  const segs = f.slice(0, -2).split(".");
  const out: string[] = [];
  for (let i = 1; i < segs.length; i++) out.push(segs.slice(0, i).join(".") + ".*");
  return out;
}
function heldVia(set: Set<string>, f: string): string | null {
  if (set.has(f)) return f; // exact
  if (requiresExplicitGrant(f)) return null; // explicit-only: no ancestor implication
  for (const a of ancestorsOf(f)) if (set.has(a)) return a; // ancestor wildcard
  return null;
}

async function main() {
  console.log(`\n[seedRoleReadGrants] host=${host}  mode=${APPLY ? "APPLY (writing)" : "DRY RUN (read-only)"}\n`);

  for (const [roleName, keys] of Object.entries(GRANTS)) {
    const role = await prisma.role.findFirst({ where: { name: roleName, isDeleted: null } as any, select: { id: true } });
    if (!role) { console.log(`ROLE "${roleName}" NOT FOUND — skipped`); continue; }
    const fp: any = await prisma.featurePermission.findFirst({ where: { parentType: "Role", parentId: role.id, isDeleted: null } as any });
    const current: string[] = Array.isArray(fp?.permissions?.allowedFeatures) ? fp.permissions.allowedFeatures : [];
    const set = new Set(current);

    console.log(`Role: ${roleName}`);
    const toAdd: string[] = [];
    for (const k of keys) {
      const via = heldVia(set, k);
      console.log(`  BEFORE ${k.padEnd(22)} ${via ? `HELD (via ${via})` : "MISSING"}`);
      if (!via) toAdd.push(k);
    }

    if (!toAdd.length) { console.log(`  -> nothing to add\n`); continue; }
    if (!APPLY) { console.log(`  -> would add: ${toAdd.join(", ")}\n`); continue; }

    const permissions = { ...(fp?.permissions || {}), allowedFeatures: [...current, ...toAdd] };
    if (fp) await prisma.featurePermission.update({ where: { id: fp.id }, data: { permissions, updatedAt: new Date() } as any });
    else await prisma.featurePermission.create({ data: { parentType: "Role", parentId: role.id, permissions, createdAt: new Date() } as any });
    console.log(`  -> ADDED: ${toAdd.join(", ")}`);

    // AFTER
    const fp2: any = await prisma.featurePermission.findFirst({ where: { parentType: "Role", parentId: role.id, isDeleted: null } as any });
    const set2 = new Set<string>(Array.isArray(fp2?.permissions?.allowedFeatures) ? fp2.permissions.allowedFeatures : []);
    for (const k of keys) { const via = heldVia(set2, k); console.log(`  AFTER  ${k.padEnd(22)} ${via ? `HELD (via ${via})` : "STILL MISSING"}`); }
    console.log("");
  }
  await prisma.$disconnect();
}
runAsSystem(() => main()).catch((e) => { console.error("[seedRoleReadGrants] error", e); process.exit(1); });
