/**
 * Bulk password reset proof under RBAC_ENFORCE=on (Access Control > Users).
 *
 * Proves, against the running server with enforcement ON, that:
 *   - Admin (holds the EXPLICIT leaf user.password.bulkReset.*) can reset many users at once;
 *   - HR (holds the BROAD user.*) and a Sales Agent (no user perms) both get 403 — the explicit leaf
 *     is never implied by a wildcard (mirrors attendance.update.direct.*);
 *   - mustChangePassword is set, each reset user's existing sessions die (token blacklisted + the
 *     loggedInUsers row deleted, and the old token now 401s), and the password actually changes;
 *   - the caller's own account, the system account, suspended and deleted users are SKIPPED (reported);
 *   - mode "same" sets one password for all and returns NO temp passwords; mode "random" returns one
 *     strong temp password per user; the >200 cap and empty selection are rejected (400).
 *
 *   RBAC_ENFORCE=on  (server)   npx ts-node qa/bulkReset.ts   (results in qa/.bulkreset-last.txt)
 * Self-cleaning (QA_ fixtures only).
 */
import fs from "fs";
import bcrypt from "bcrypt";
import prisma from "../src/core/models/base.model";
import { http, mintTokenFor } from "./lib";

const TAG = `QA_BULKRESET_${Date.now()}`;
let pass = 0, fail = 0;
const lines: string[] = [];
function out(s: string) { console.log(s); lines.push(s); }
function check(label: string, ok: boolean, detail = "") { (ok ? pass++ : fail++); out(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  — ${detail}` : ""}`); }

async function mkPersona(suffix: string, feats: string[]): Promise<{ userId: string; token: string }> {
  const u = await prisma.user.create({ data: { username: `${TAG}.${suffix}@test.local`, password: "x", mustChangePassword: false } as any });
  await prisma.featurePermission.create({ data: { parentType: "User", parentId: u.id, permissions: { allowedFeatures: feats } as any, createdAt: new Date() } as any });
  return { userId: u.id, token: mintTokenFor(u.id, []) };
}

const INITIAL = "InitialPass!1";
async function mkTarget(suffix: string, extra: any = {}): Promise<{ id: string; username: string }> {
  const hash = await bcrypt.hash(INITIAL, 10);
  const u = await prisma.user.create({ data: { username: `${TAG}.${suffix}@test.local`, password: hash, mustChangePassword: false, ...extra } as any });
  return { id: u.id, username: u.username };
}

async function main() {
  try {
    // Personas
    const admin = await mkPersona("admin", ["login.admin.*", "user.read.*", "user.password.bulkReset.*"]);
    const hr = await mkPersona("hr", ["login.admin.*", "user.*"]);               // BROAD — must NOT imply the leaf
    const agent = await mkPersona("agent", ["login.admin.*", "crm.lead.read.own.*"]); // no user perms

    // Targets: two resettable, one suspended, one deleted.
    const t1 = await mkTarget("t1");
    const t2 = await mkTarget("t2");
    const suspended = await mkTarget("suspended", { suspendedAt: new Date() });
    const deleted = await mkTarget("deleted", { isDeleted: new Date() });

    // A live session for t1 (a minted token recorded in loggedInUsers) — bulk reset must kill it.
    const t1Token = mintTokenFor(t1.id, []);
    await prisma.loggedInUsers.create({ data: { token: t1Token, userId: t1.id, rememberMe: false, createdAt: new Date() } as any });

    // Canary: enforcement is ON — the agent (no perms) is refused.
    const canary = await http("POST", "/user/bulkResetPassword", { token: agent.token, body: { userIds: [t1.id], mode: "random" } });
    if (canary.status !== 403) { check("SERVER IS ENFORCING (agent bulkReset 403)", false, `got ${canary.status} — is RBAC_ENFORCE=on? Aborting.`); return; }
    check("server is enforcing (agent bulkReset -> 403)", true);

    out("\n-- explicit gating: broad user.* does NOT imply user.password.bulkReset.* --");
    const hrReset = await http("POST", "/user/bulkResetPassword", { token: hr.token, body: { userIds: [t1.id], mode: "random" } });
    check("HR (user.*) bulkReset -> 403", hrReset.status === 403, `status ${hrReset.status}`);
    const hrResolve = await http("POST", "/user/bulkResolve", { token: hr.token, body: {} });
    check("HR (user.*) bulkResolve -> 403", hrResolve.status === 403, `status ${hrResolve.status}`);

    out("\n-- resolve (read-only preview): options + filter match --");
    const resolve = await http("POST", "/user/bulkResolve", { token: admin.token, body: {} });
    const opts = resolve.json?.data?.options;
    check("admin resolve (no filter) -> 200 with options", resolve.status === 200 && !!opts && Array.isArray(opts.companies) && opts.companies.length === 3 && Array.isArray(opts.groups) && Array.isArray(opts.roles), `status ${resolve.status}`);
    check("admin resolve (no filter) returns no users until a filter is set", Array.isArray(resolve.json?.data?.users) && resolve.json.data.users.length === 0);

    // Filter match: put t1 in a QA group, resolve by that group.
    const grp = await prisma.group.create({ data: { name: `${TAG}_GRP`, createdAt: new Date() } as any });
    await prisma.userGroup.create({ data: { userId: t1.id, groupId: grp.id, active: true, createdAt: new Date() } as any });
    const byGroup = await http("POST", "/user/bulkResolve", { token: admin.token, body: { filter: { groupId: grp.id } } });
    const matched: any[] = byGroup.json?.data?.users || [];
    check("admin resolve by groupId returns the group's user", byGroup.status === 200 && matched.some((u) => u.id === t1.id), `got ${matched.length} users`);

    // Resolve an explicit id list (manual checkbox selection) — carries per-user skip reasons.
    const byIds = await http("POST", "/user/bulkResolve", { token: admin.token, body: { userIds: [t1.id, suspended.id, admin.userId] } });
    const idRows: any[] = byIds.json?.data?.users || [];
    const idReason = (id: string) => idRows.find((u) => u.id === id)?.skip;
    check("admin resolve by userIds marks eligible + skips", byIds.status === 200 && idReason(t1.id) === null && idReason(suspended.id) === "suspended" && idReason(admin.userId) === "your own account", `rows ${idRows.length}`);

    out("\n-- bulk reset (mode random), with skips --");
    const SYSTEM_ACCT = "00000000-0000-0000-0000-000000000000"; // audit "system" user
    const MISSING = "ffffffff-ffff-4fff-8fff-ffffffffffff";      // genuinely absent id
    const res = await http("POST", "/user/bulkResetPassword", {
      token: admin.token,
      body: { userIds: [t1.id, t2.id, suspended.id, admin.userId, deleted.id, SYSTEM_ACCT, MISSING], mode: "random" },
    });
    check("admin bulkReset (random) -> 200", res.status === 200, `status ${res.status}`);
    const data = res.json?.data || {};
    const resetRows: any[] = data.reset || [];
    const skipRows: any[] = data.skipped || [];
    check("reset exactly the 2 eligible targets", data.resetCount === 2 && resetRows.length === 2, `resetCount=${data.resetCount}`);
    const reasonOf = (id: string) => skipRows.find((s) => s.id === id)?.reason;
    check("suspended user skipped (reason suspended)", reasonOf(suspended.id) === "suspended", reasonOf(suspended.id));
    check("caller's own account skipped (your own account)", reasonOf(admin.userId) === "your own account", reasonOf(admin.userId));
    check("deleted user skipped (reason deleted)", reasonOf(deleted.id) === "deleted", reasonOf(deleted.id));
    check("system account skipped (system account)", reasonOf(SYSTEM_ACCT) === "system account", reasonOf(SYSTEM_ACCT));
    check("unknown id skipped (not found)", reasonOf(MISSING) === "not found", reasonOf(MISSING));
    check("random mode returns a temp password per reset user", resetRows.every((r) => typeof r.tempPassword === "string" && r.tempPassword.length >= 12));

    out("\n-- effects on t1: password changed, mustChange set, sessions killed --");
    const t1Row: any = await prisma.user.findUnique({ where: { id: t1.id }, select: { password: true, mustChangePassword: true } });
    const t1Temp = resetRows.find((r) => r.id === t1.id)?.tempPassword;
    check("t1 password now matches the returned temp password", !!t1Temp && (await bcrypt.compare(t1Temp, t1Row.password)), "bcrypt.compare");
    check("t1 password is no longer the initial password", !(await bcrypt.compare(INITIAL, t1Row.password)));
    check("t1 mustChangePassword = true (default)", t1Row.mustChangePassword === true);
    const t1Sessions = await prisma.loggedInUsers.count({ where: { userId: t1.id } });
    check("t1 loggedInUsers rows deleted", t1Sessions === 0, `count=${t1Sessions}`);
    const t1Blacklisted = await prisma.blacklistToken.count({ where: { userId: t1.id, token: t1Token } });
    check("t1 old session token blacklisted", t1Blacklisted === 1, `count=${t1Blacklisted}`);
    const oldTokenUse = await http("GET", "/user/me", { token: t1Token });
    check("t1 old token now rejected (401 TOKEN_REVOKED)", oldTokenUse.status === 401 && oldTokenUse.json?.code === "TOKEN_REVOKED", `status ${oldTokenUse.status} code ${oldTokenUse.json?.code}`);

    out("\n-- bulk reset (mode same): one password, no temp returned, mustChange off --");
    const SAME = "SharedReset!2026";
    const sameRes = await http("POST", "/user/bulkResetPassword", { token: admin.token, body: { userIds: [t2.id], mode: "same", password: SAME, mustChange: false } });
    check("admin bulkReset (same) -> 200", sameRes.status === 200, `status ${sameRes.status}`);
    const sameRows: any[] = sameRes.json?.data?.reset || [];
    check("same mode returns NO temp passwords", sameRows.length === 1 && sameRows.every((r) => r.tempPassword === undefined));
    const t2Row: any = await prisma.user.findUnique({ where: { id: t2.id }, select: { password: true, mustChangePassword: true } });
    check("t2 password set to the shared password", await bcrypt.compare(SAME, t2Row.password));
    check("t2 mustChangePassword = false (explicitly off)", t2Row.mustChangePassword === false);

    out("\n-- validation: short same-password, empty selection, >200 cap --");
    const short = await http("POST", "/user/bulkResetPassword", { token: admin.token, body: { userIds: [t2.id], mode: "same", password: "short" } });
    check("mode same with <8 char password -> 400", short.status === 400, `status ${short.status}`);
    const empty = await http("POST", "/user/bulkResetPassword", { token: admin.token, body: { userIds: [], mode: "random" } });
    check("empty selection -> 400", empty.status === 400, `status ${empty.status}`);
    const tooMany = await http("POST", "/user/bulkResetPassword", { token: admin.token, body: { userIds: Array.from({ length: 201 }, (_, i) => `id-${i}`), mode: "random" } });
    check(">200 users -> 400", tooMany.status === 400, `status ${tooMany.status}`);
  } finally {
    const users = await prisma.user.findMany({ where: { username: { startsWith: TAG } }, select: { id: true } }).catch(() => [] as any[]);
    const ids = users.map((u) => u.id);
    if (ids.length) {
      await prisma.userGroup.deleteMany({ where: { userId: { in: ids } } }).catch(() => {});
      await prisma.blacklistToken.deleteMany({ where: { userId: { in: ids } } }).catch(() => {});
      await prisma.loggedInUsers.deleteMany({ where: { userId: { in: ids } } }).catch(() => {});
      await prisma.featurePermission.deleteMany({ where: { parentType: "User", parentId: { in: ids } } }).catch(() => {});
      await prisma.auditLog.deleteMany({ where: { entity: "User", entityId: { in: ids } } }).catch(() => {});
      await prisma.user.deleteMany({ where: { id: { in: ids } } }).catch(() => {});
    }
    await prisma.group.deleteMany({ where: { name: { startsWith: TAG } } }).catch(() => {});
  }

  out(`\n[bulkReset] ${pass} passed, ${fail} failed`);
  try { fs.writeFileSync("qa/.bulkreset-last.txt", lines.join("\n") + "\n"); } catch { /* ignore */ }
  await prisma.$disconnect();
  process.exitCode = fail === 0 ? 0 : 1;
}
main().catch(async (e) => { out(`ERROR ${e?.stack || e?.message || e}`); try { fs.writeFileSync("qa/.bulkreset-last.txt", lines.join("\n") + "\nERROR\n"); } catch { /* ignore */ } await prisma.$disconnect(); process.exitCode = 1; });
