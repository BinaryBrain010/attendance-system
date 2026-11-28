/**
 * Attendance approval-flow grants (UPSERT-ONLY). LOCAL by default; pass --allow-remote to run against
 * another database (production), on purpose.
 *
 * Context: attendance.update.direct.*, attendance.excelImport.* and attendance.request.approve.* are
 * now EXPLICIT-ONLY (see src/middleware/rbac/explicitFeatures.ts) — a broad "attendance.*" wildcard no
 * longer implies them. This seed grants them to the roles that should keep those capabilities so the
 * change does not silently strip anyone who needs them:
 *   Admin, Executives, HR  -> attendance.update.direct.* , attendance.excelImport.*
 *   Admin, HR              -> attendance.request.approve.*   (so requests have approvers)
 * Head Office Reception + the one user that already hold excelImport / approve EXPLICITLY keep them
 * (nothing removed). Attendance Manager and field roles intentionally get NONE of these — they now
 * submit change requests and cannot import.
 *
 * A role that does not exist is reported and skipped. Nothing is ever removed.
 *   npx ts-node seedAttendanceApprovalGrants.ts [--dry-run] [--allow-remote]
 */
import prisma from "./src/core/models/base.model";
import { runAsSystem } from "./src/core/context/requestContext";

const DB = process.env.DATABASE_URL || "";
const host = (() => { try { return DB.split("://")[1].split("@").pop()!.split("/")[0].split(":")[0]; } catch { return ""; } })();
if (!["localhost", "127.0.0.1", "[::1]"].includes(host) && !process.argv.includes("--allow-remote")) {
  console.error(`[seedAttendanceApprovalGrants] REFUSING — DATABASE_URL host "${host}" is not local. Pass --allow-remote to run it there on purpose.`);
  process.exit(2);
}
const DRY = process.argv.includes("--dry-run");

type F = [name: string, parent: string | null, label: string];
const FEATURES: F[] = [
  ["attendance.update.direct.*", "attendance.update.*", "Update Attendance Directly (No Approval Required)"],
  ["attendance.excelImport.*", "attendance.*", "Excel Import"],
  ["attendance.request.approve.*", "attendance.*", "Approve/Reject Attendance Change Requests"],
];

const DIRECT = "attendance.update.direct.*";
const IMPORT = "attendance.excelImport.*";
const APPROVE = "attendance.request.approve.*";
const GRANTS: Record<string, string[]> = {
  Admin: [DIRECT, IMPORT, APPROVE],
  Executives: [DIRECT, IMPORT, APPROVE],
  HR: [DIRECT, IMPORT, APPROVE],
};

async function main() {
  for (const [name, parentFeatureId, label] of FEATURES) {
    if (DRY) { console.log(`[dry-run] feature ${name}`); continue; }
    await prisma.appFeature.upsert({
      where: { name },
      update: { parentFeatureId: parentFeatureId ?? null, label, isDeleted: null },
      create: { name, parentFeatureId: parentFeatureId ?? null, label, createdAt: new Date() },
    });
  }
  console.log(`[seedAttendanceApprovalGrants] features ${DRY ? "to upsert" : "upserted"}: ${FEATURES.length}`);

  for (const [roleName, keys] of Object.entries(GRANTS)) {
    const role = await prisma.role.findFirst({ where: { name: roleName, isDeleted: null } as any, select: { id: true } });
    if (!role) { console.log(`[seedAttendanceApprovalGrants] role "${roleName}" not found — skipped`); continue; }
    const fp: any = await prisma.featurePermission.findFirst({ where: { parentType: "Role", parentId: role.id, isDeleted: null } as any });
    const current: string[] = Array.isArray(fp?.permissions?.allowedFeatures) ? fp.permissions.allowedFeatures : [];
    const add = keys.filter((k) => !current.includes(k));
    if (!add.length) { console.log(`[seedAttendanceApprovalGrants] ${roleName}: already has all ${keys.length}`); continue; }
    console.log(`[seedAttendanceApprovalGrants] ${roleName}: ${DRY ? "would add" : "adding"} ${add.join(", ")}`);
    if (DRY) continue;
    const permissions = { ...(fp?.permissions || {}), allowedFeatures: [...current, ...add] };
    if (fp) await prisma.featurePermission.update({ where: { id: fp.id }, data: { permissions } as any });
    else await prisma.featurePermission.create({ data: { parentType: "Role", parentId: role.id, permissions, createdAt: new Date() } as any });
  }
  await prisma.$disconnect();
}
runAsSystem(() => main()).catch((e) => { console.error("[seedAttendanceApprovalGrants] error", e); process.exit(1); });
