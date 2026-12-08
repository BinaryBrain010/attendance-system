import userModel from "../models/user.model";
import { paginatedData } from "../../../../types/paginatedData";
import { User } from "../types/user";
import { UserData } from "../types/user";
import prisma from "../../../../core/models/base.model";
import { AppError, NotFoundError } from "../../../../core/errors/app.error";
import { createUserForEmployee } from "../../../AMS/Employee/models/employee.model";
import { canAccessEmployee } from "../../../AMS/Unit/helper/unitAccess.helper";
import bcrypt from "bcrypt";
import crypto from "crypto";
import { logEvent } from "../../../../core/audit/event";
import { SYSTEM_USER_ID } from "../../../../core/context/requestContext";

// Built-in accounts that are never a target of a bulk reset: the "god" superuser and the audit
// "system" actor (used for system-attributed writes). Both are system accounts.
const GOD_USER_ID = "58c55d6a-910c-46f8-a422-4604bea6cd15";
const SYSTEM_ACCOUNTS: ReadonlySet<string> = new Set([GOD_USER_ID, SYSTEM_USER_ID]);
const BULK_RESET_MAX = 200;
const COMPANY_VALUES = ["SOLARMAX", "POWERHIGHWAY", "OKASHASMART"];

/** A strong, human-typable random password (ambiguous chars removed), guaranteed to contain at
 *  least one upper, one lower, one digit and one symbol. Uses crypto, never Math.random. */
function generateStrongPassword(len = 14): string {
  const upper = "ABCDEFGHJKMNPQRSTUVWXYZ"; // no I, O
  const lower = "abcdefghijkmnpqrstuvwxyz"; // no l
  const digits = "23456789"; // no 0, 1
  const symbols = "!@#$%^&*?-_";
  const all = upper + lower + digits + symbols;
  const pick = (s: string) => s[crypto.randomInt(s.length)];
  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  while (chars.length < len) chars.push(pick(all));
  // Fisher–Yates shuffle so the guaranteed chars aren't always first.
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

class UserService {
  /**
   * Link (or unlink with employeeId=null) a login to an employee, AND keep SalesAgent.userId in sync in
   * the SAME transaction: the agent of the linked employee gets this login's userId (cleared on unlink).
   * User.employeeId and SalesAgent.userId are both unique, so a login backs at most one employee and an
   * agent is tied to at most one login; a friendly 409 is raised if the employee, or that employee's
   * agent, is already tied to another login.
   */
  async linkEmployee(userId: string, employeeId: string | null): Promise<UserData | null> {
    if (!userId) throw new AppError(400, "userId is required");
    return await prisma.$transaction(async (tx: any) => {
      let targetAgent: { id: string; agentCode: string; userId: string | null } | null = null;
      if (employeeId) {
        const emp = await tx.employee.findFirst({ where: { id: employeeId, isDeleted: null }, select: { id: true } });
        if (!emp) throw new NotFoundError("Employee");
        const taken = await tx.user.findFirst({ where: { employeeId, id: { not: userId }, isDeleted: null }, select: { username: true } });
        if (taken) throw new AppError(409, `That employee is already linked to the login "${taken.username}". Unlink it first.`);
        // The agent (if any) for this employee must not already be tied to a different login.
        targetAgent = await tx.salesAgent.findFirst({ where: { employeeId, isDeleted: null }, select: { id: true, agentCode: true, userId: true } });
        if (targetAgent && targetAgent.userId && targetAgent.userId !== userId) {
          throw new AppError(409, `That employee's agent (${targetAgent.agentCode}) is already tied to another login. Unlink that login first.`);
        }
        // A previously soft-deleted login may still occupy this employee's unique employeeId slot; detach
        // it so the link below doesn't fail on the unique constraint. (We already know no live user other
        // than this one holds it, from the `taken` check above.)
        await tx.user.updateMany({ where: { employeeId, id: { not: userId }, isDeleted: { not: null } }, data: { employeeId: null } });
      }
      // Set / clear the user's employee link.
      const updated = await tx.user.update({ where: { id: userId }, data: { employeeId } });
      // Keep SalesAgent.userId consistent: clear this login from any agent it was on (except the new
      // target, to respect the unique userId), then attach it to the target agent. On unlink there is no
      // target, so this just clears the login off its old agent.
      await tx.salesAgent.updateMany({ where: { userId, isDeleted: null, ...(targetAgent ? { id: { not: targetAgent.id } } : {}) }, data: { userId: null } });
      if (targetAgent) await tx.salesAgent.update({ where: { id: targetAgent.id }, data: { userId } });
      return updated as any;
    });
  }

  /** Employees with no USABLE login, for the "Linked employee" picker. "Has a login" is defined the SAME
   *  way as the employee-detail / CRM check (employee.model.gpGetLinkedUser and getOverview): a User row
   *  for this employee with isDeleted IS NULL. So an employee whose only login was soft-deleted counts as
   *  unlinked here and can be given a fresh login again — previously such an employee was hidden from the
   *  picker because a dead User row still satisfied `{ user: { is: null } } === false`. `includeId` keeps
   *  the one the login being edited is already linked to, so the current value stays selectable. */
  async unlinkedEmployees(includeId?: string | null) {
    // No non-deleted user: either no user row at all, or the linked user is soft-deleted. (User.employeeId
    // is unique, so an employee has at most one user row.)
    const or: any[] = [{ user: { is: null } }, { user: { is: { isDeleted: { not: null } } } }];
    if (includeId) or.push({ id: includeId });
    return await prisma.employee.findMany({
      where: { isDeleted: null, OR: or },
      select: { id: true, name: true, surname: true, code: true, designation: true, department: true },
      orderBy: [{ name: "asc" }, { surname: "asc" }],
    });
  }

  /** Create (or link) a login for an EXISTING employee — same rule as auto-create on employee create:
   *  firstname_lastname@phw username, random temp password, mustChangePassword, Employees group. Returns
   *  the temp password ONLY when a brand-new account was created (shown once to the creator). Gated on
   *  user.create.*; honours unit scoping. */
  async createEmployeeLogin(employeeId: string, callerUserId?: string) {
    if (!employeeId) throw new AppError(400, "employeeId is required");
    if (callerUserId && !(await canAccessEmployee(callerUserId, employeeId))) {
      throw new AppError(403, "This employee is outside your units");
    }
    const emp = await prisma.employee.findFirst({
      where: { id: employeeId, isDeleted: null },
      select: { id: true, name: true, surname: true, contactNo: true },
    });
    if (!emp) throw new NotFoundError("Employee");
    return await createUserForEmployee(emp.id, emp.name, emp.surname, emp.contactNo ?? undefined);
  }

  // ---- Bulk password reset (Access Control > Users) ----------------------------------------------
  // Gated on the EXPLICIT feature user.password.bulkReset.* (see explicitFeatures.ts) so a broad
  // user.* wildcard never implies it. Two steps: `bulkResolve` (read-only preview of who a selection /
  // filter resolves to, with per-user skip reasons) and `bulkResetPassword` (the mutation on an
  // explicit id list). Both reuse the same skip rules.

  /** Why a candidate user cannot be bulk-reset — null if eligible. */
  private bulkSkipReason(u: { id: string; isDeleted: Date | null; suspendedAt: Date | null } | null, callerId?: string | null): string | null {
    if (!u) return "not found";
    if (SYSTEM_ACCOUNTS.has(u.id)) return "system account";
    if (callerId && u.id === callerId) return "your own account";
    if (u.isDeleted) return "deleted";
    if (u.suspendedAt) return "suspended";
    return null;
  }

  /** Read-only preview for the bulk-reset dialog. Returns the available filter options plus the live
   *  users the request resolves to (each tagged with a skip reason, or null = eligible). Never mutates.
   *  Resolve either an explicit `userIds` list (manual checkbox selection, which may span pages) OR a
   *  `filter` (all keys optional, AND-combined: company, department, groupId, roleId). If both are
   *  given, `userIds` wins. With neither, only the options are returned. */
  async bulkResolve(
    filter: { company?: string; department?: string; groupId?: string; roleId?: string } | null | undefined,
    callerId?: string | null,
    userIds?: string[] | null,
  ) {
    const [departmentsRaw, groups, roles] = await Promise.all([
      prisma.employee.findMany({ where: { isDeleted: null, NOT: { department: "" } }, select: { department: true }, distinct: ["department"], orderBy: { department: "asc" } }),
      prisma.group.findMany({ where: { isDeleted: null }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
      prisma.role.findMany({ where: { isDeleted: null }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    ]);
    const options = {
      companies: COMPANY_VALUES,
      departments: departmentsRaw.map((d) => d.department).filter(Boolean),
      groups,
      roles,
    };

    const explicitIds = Array.isArray(userIds) ? [...new Set(userIds.map(String))] : [];
    const f = filter || {};
    const hasFilter = !!(f.company || f.department || f.groupId || f.roleId);

    const select = { id: true, username: true, isDeleted: true, suspendedAt: true, employee: { select: { name: true, surname: true } } };
    const shape = (u: any) => ({
      id: u.id,
      username: u.username,
      name: u.employee ? `${u.employee.name || ""} ${u.employee.surname || ""}`.trim() || null : null,
      status: u.suspendedAt ? "SUSPENDED" : "ACTIVE",
      skip: this.bulkSkipReason(u, callerId),
    });

    // Explicit id list wins (manual selection). Preserve "not found" for ids with no row.
    if (explicitIds.length) {
      if (explicitIds.length > BULK_RESET_MAX) throw new AppError(400, `You can select at most ${BULK_RESET_MAX} users at once (got ${explicitIds.length}).`);
      const rows = await prisma.user.findMany({ where: { id: { in: explicitIds } }, select });
      const byId = new Map(rows.map((r: any) => [r.id, r]));
      const users = explicitIds.map((id) => {
        const u = byId.get(id);
        return u ? shape(u) : { id, username: null, name: null, status: null, skip: "not found" };
      });
      return { options, users };
    }

    if (!hasFilter) return { options, users: [] as any[] };

    const where: any = { isDeleted: null, id: { notIn: [...SYSTEM_ACCOUNTS] } };
    const emp: any = {};
    if (f.company) emp.company = f.company;
    if (f.department) emp.department = f.department;
    if (Object.keys(emp).length) where.employee = { is: emp };
    if (f.groupId) where.userGroups = { some: { groupId: f.groupId, isDeleted: null } };
    if (f.roleId) where.userRoles = { some: { roleId: f.roleId, isDeleted: null } };

    const rows = await prisma.user.findMany({ where, select, orderBy: { username: "asc" }, take: 1000 });
    return { options, users: rows.map(shape) };
  }

  /** Reset the passwords of up to 200 users at once. `mode` is "same" (one password for all, must be
   *  >= 8 chars) or "random" (a strong per-user password, returned ONCE). Sets mustChangePassword
   *  (default true) and revokes every active session of each reset user (blacklist + delete). Skips
   *  (and reports) the system account, the caller's own account, and suspended / deleted users. Writes
   *  one PASSWORD_RESET audit entry per user; the plain password is NEVER logged. */
  async bulkResetPassword(
    input: { userIds: string[]; mode: "same" | "random"; password?: string; mustChange?: boolean },
    callerId?: string | null,
  ) {
    const { mode } = input;
    if (mode !== "same" && mode !== "random") throw new AppError(400, "mode must be 'same' or 'random'.");
    if (!Array.isArray(input.userIds) || input.userIds.length === 0) throw new AppError(400, "No users selected.");
    const ids = [...new Set(input.userIds.map((x) => String(x)))];
    if (ids.length > BULK_RESET_MAX) throw new AppError(400, `You can reset at most ${BULK_RESET_MAX} users at once (got ${ids.length}).`);
    if (mode === "same" && (!input.password || String(input.password).length < 8)) {
      throw new AppError(400, "Password must be at least 8 characters.");
    }
    const mustChange = input.mustChange !== false; // ON by default

    const rows = await prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, username: true, isDeleted: true, suspendedAt: true, employee: { select: { name: true, surname: true } } },
    });
    const byId = new Map(rows.map((r: any) => [r.id, r]));
    const nameOf = (u: any) => (u?.employee ? `${u.employee.name || ""} ${u.employee.surname || ""}`.trim() || null : null);

    const skipped: Array<{ id: string; username: string | null; name: string | null; reason: string }> = [];
    const eligible: any[] = [];
    for (const id of ids) {
      const u = byId.get(id) || null;
      const reason = this.bulkSkipReason(u, callerId);
      if (reason) { skipped.push({ id, username: u?.username ?? null, name: nameOf(u), reason }); continue; }
      eligible.push(u);
    }

    const reset: Array<{ id: string; username: string; name: string | null; tempPassword?: string }> = [];
    for (const u of eligible) {
      const plain = mode === "same" ? String(input.password) : generateStrongPassword();
      const hash = await bcrypt.hash(plain, 10);
      await prisma.$transaction(async (tx: any) => {
        await tx.user.update({ where: { id: u.id }, data: { password: hash, mustChangePassword: mustChange, updatedAt: new Date() } });
        const sessions = await tx.loggedInUsers.findMany({ where: { userId: u.id }, select: { token: true, rememberMe: true } });
        if (sessions.length) {
          await tx.blacklistToken.createMany({
            data: sessions.map((s: any) => ({ token: s.token, rememberMe: s.rememberMe, userId: u.id, createdAt: new Date() })),
            skipDuplicates: true,
          });
          await tx.loggedInUsers.deleteMany({ where: { userId: u.id } });
        }
      });
      // One audit row per user — records WHO/when/mode, never the password.
      await logEvent({ module: "RBAC", entity: "User", entityId: u.id, action: "PASSWORD_RESET", changes: { mode, mustChange, bulk: true }, userId: callerId ?? null });
      reset.push({ id: u.id, username: u.username, name: nameOf(u), ...(mode === "random" ? { tempPassword: plain } : {}) });
    }

    return { mode, mustChange, total: ids.length, resetCount: reset.length, reset, skipped };
  }

  async getUsers(): Promise<User[]> {
    return await userModel.user.gpFindMany();
  }

  
  async getNonAssociatedUsers(){
return await userModel.user.gpNonAssociatedUsers();
  }

  async getAllUsers(
    page: number,
    pageSize: number,
    userId: string
  ): Promise<paginatedData> {
    return await userModel.user.gpPgFindMany(page, pageSize, userId);
  }

  async getUsersWithPagination(
    page: number,
    pageSize: number,
    sortBy: string,
    sortOrder: 'asc' | 'desc',
    filter?: string,
    search?: string
  ): Promise<paginatedData> {
    return await userModel.user.gpPgFindManyWithSortAndFilter(
      page,
      pageSize,
      sortBy,
      sortOrder,
      filter,
      search
    );
  }

  async createUsers(userData: UserData): Promise<UserData | UserData[]> {
    return await userModel.user.gpCreate(userData);
  }

  async updateUsers(
    userId: string,
    updatedData: UserData
  ): Promise<UserData | null> {
    return await userModel.user.gpUpdate(userId, updatedData);
  }

  async deleteUser(userId: string): Promise<void> {
    return await userModel.user.gpSoftDelete(userId);
  }

  async suspendUser(userId: string, byId: string | null) {
    return await userModel.user.gpSuspend(userId, byId);
  }

  async reactivateUser(userId: string) {
    return await userModel.user.gpReactivate(userId);
  }

  async restoreUser(userId: string): Promise<void> {
    return await userModel.user.gpRestore(userId);
  }

//   async changeCompany(userId: string, companyId: string): Promise<void> {
//     return await userModel.user.changeDefaultCompany(userId, companyId);
//   }

  async getUserByUsername(username: string): Promise<User | null> {
    return await userModel.user.gpFindUnique(username);
  }

  async getById(userId: string): Promise<UserData> {
    return await userModel.user.gpFindById(userId);
  }

  async getDetailed(userId: string): Promise<UserData|null> {
    return await userModel.user.detailedUser(userId);
  }

  async getLoggedInUser(userId: string) {
    return await userModel.user.getLoggedInUser(userId);
  }

  // 8d/8e
  async getProfile(userId: string) {
    return await userModel.user.getProfile(userId);
  }
  async getPreferences(userId: string) {
    return await userModel.user.getPreferences(userId);
  }
  async setPreferences(userId: string, patch: Record<string, any>) {
    return await userModel.user.setPreferences(userId, patch);
  }

  async checkPreviousPassword(userId: string, password: string) {
    return await userModel.user.checkPreviousPassowrd(userId, password);
  }

  async removeLoggedInUser(userId: string, token: string) {
    return await userModel.user.gpRemoveLoggedInUser(userId, token);
  }

  async changePassword(userId: string, password: string) {
    const res = await userModel.user.changePassowrd(userId, password);
    // Part 3: clear the first-login flag once the user sets their own password (raw SQL — the column
    // may post-date the local Prisma client).
    try { await prisma.$executeRawUnsafe(`UPDATE "User" SET "mustChangePassword" = false WHERE id = $1`, userId); } catch { /* column absent pre-migration */ }
    return res;
  }

  async totalUsers(userId: string): Promise<number> {
    return await userModel.user.gpCount(userId);
  }

  async searchUsers(
    searchTerm: string | string[],
    page: number,
    pageSize: number,
  ): Promise<paginatedData> {
    const columns: string[] = ["username", "password"];
    return await userModel.user.gpSearch(
      searchTerm,
      columns,
      page,
      pageSize,
    );
  }
}

export default UserService;
