/**
 * READ-ONLY diagnostic for employee <-> login linkage. Writes NOTHING.
 *
 * Background: "has a login" was defined two different ways.
 *   - The New-User "Linked employee" picker (POST /user/unlinkedEmployees) used `{ user: { is: null } }`
 *     — i.e. an employee was "linked" if ANY User row pointed at it, INCLUDING a soft-deleted one.
 *   - The employee detail / CRM-agent check (employee.model.gpGetLinkedUser, getOverview) uses a User row
 *     with isDeleted IS NULL — a soft-deleted login does not count.
 * Because User.employeeId is UNIQUE, a soft-deleted login keeps occupying the employee's slot, so such an
 * employee is BOTH "hidden from the picker" AND "shows No login" on their detail page / in CRM. That is
 * the disagreement this script reports (Section A). The fix aligns the picker to the detail/CRM rule.
 *
 * Section A (task 1): every employee where the two checks disagree — the picker treats them as linked, but
 *   the detail/CRM check sees no usable login. Plus, for information, employees whose only login is
 *   SUSPENDED (usable once reactivated — do NOT create a second login; the unique slot is taken).
 *
 * Section B (task 3): every non-deleted User whose employee link is empty but whose username looks like an
 *   employee (e.g. ayesha@phw vs employee Ayesha Ali whose canonical login is ayesha_ali@phw), so you can
 *   decide merges. Each candidate employee is flagged [has login] / [NO login].
 *
 *   npx ts-node diagnoseEmployeeLogins.ts                 # local DB
 *   npx ts-node diagnoseEmployeeLogins.ts --allow-remote  # against a non-local DATABASE_URL (prod)
 *   npx ts-node diagnoseEmployeeLogins.ts --id <employeeId>   # also dump one employee's exact state
 */
import prisma from "./src/core/models/base.model";

const DB = process.env.DATABASE_URL || "";
const host = (() => { try { return DB.split("://")[1].split("@").pop()!.split("/")[0].split(":")[0]; } catch { return ""; } })();
if (!["localhost", "127.0.0.1", "[::1]"].includes(host) && !process.argv.includes("--allow-remote")) {
  console.error(`[diagnoseEmployeeLogins] REFUSING — DATABASE_URL host "${host}" is not local (pass --allow-remote).`);
  process.exit(2);
}
const FOCUS_ID = (() => { const i = process.argv.indexOf("--id"); return i >= 0 ? (process.argv[i + 1] || null) : null; })();

const ts = (d: Date | null | undefined) => (d ? new Date(d).toISOString().slice(0, 19).replace("T", " ") : "—");
const pad = (s: any, n: number) => String(s ?? "").padEnd(n).slice(0, n);

/** Canonical login username the auto-create / Create-login flow would mint (mirrors employee.model.generateUsername). */
function canonicalUsername(name: string, surname: string): string {
  const f = (name || "").toLowerCase().trim().replace(/\s+/g, "_");
  const l = (surname || "").toLowerCase().trim().replace(/\s+/g, "_");
  return `${f}_${l}@phw`;
}
const localPart = (u: string) => String(u || "").split("@")[0].toLowerCase();
const tokens = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const compact = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

async function main() {
  console.log(`\n=== employee/login linkage diagnostic — DB host "${host || "?"}" — ${new Date().toISOString()} ===`);

  // ---- Load the data we need once. User.employeeId is unique, so at most one user row per employee. ----
  const employees = await prisma.employee.findMany({
    where: { isDeleted: null },
    select: { id: true, name: true, surname: true, code: true, status: true },
    orderBy: [{ name: "asc" }, { surname: "asc" }],
  });
  const empById = new Map(employees.map((e) => [e.id, e]));

  // Every user that points at an employee (any state), so we can classify each employee's login.
  const linkedUsers = await prisma.user.findMany({
    where: { employeeId: { not: null } },
    select: { id: true, username: true, employeeId: true, isDeleted: true, suspendedAt: true },
  });
  const userByEmp = new Map<string, typeof linkedUsers[number]>();
  for (const u of linkedUsers) if (u.employeeId) userByEmp.set(u.employeeId, u);

  // ---------------- SECTION A: the two checks disagree ----------------
  // Disagreement = employee the OLD picker hid (a user row exists) but the detail/CRM check sees as having
  // NO usable login (that user row is soft-deleted). One row per employee (employeeId is unique on User).
  const disagree: { emp: typeof employees[number]; user: typeof linkedUsers[number] }[] = [];
  const suspendedOnly: { emp: typeof employees[number]; user: typeof linkedUsers[number] }[] = [];
  for (const e of employees) {
    const u = userByEmp.get(e.id);
    if (!u) continue;                    // no user row → both checks agree "needs login"
    if (u.isDeleted) disagree.push({ emp: e, user: u });        // old: linked · new: No login  → DISAGREE
    else if (u.suspendedAt) suspendedOnly.push({ emp: e, user: u }); // both: has login, but it's blocked
  }

  console.log(`\n--- SECTION A — employees where the picker and the detail/CRM "has a login" checks DISAGREE ---`);
  console.log(`(the picker hides them, yet their detail page / CRM shows "No login": their only login is SOFT-DELETED)\n`);
  if (!disagree.length) {
    console.log("  none — the two checks agree for every employee.");
  } else {
    console.log(`  ${pad("EMP CODE", 10)} ${pad("EMPLOYEE", 28)} ${pad("STATUS", 10)} ${pad("DEAD LOGIN", 26)} DELETED AT`);
    for (const { emp, user } of disagree) {
      console.log(`  ${pad(emp.code, 10)} ${pad(`${emp.name} ${emp.surname}`, 28)} ${pad(emp.status, 10)} ${pad(user.username, 26)} ${ts(user.isDeleted)}   (emp ${emp.id})`);
    }
    console.log(`\n  total disagreements: ${disagree.length}`);
  }

  console.log(`\n--- SECTION A (info) — employees whose ONLY login is SUSPENDED ---`);
  console.log(`(both checks agree "has a login"; it just can't sign in. REACTIVATE it — do NOT create a second login, the slot is taken)\n`);
  if (!suspendedOnly.length) {
    console.log("  none.");
  } else {
    for (const { emp, user } of suspendedOnly) {
      console.log(`  ${pad(emp.code, 10)} ${pad(`${emp.name} ${emp.surname}`, 28)} login ${pad(user.username, 26)} suspended ${ts(user.suspendedAt)}`);
    }
    console.log(`\n  total suspended-only: ${suspendedOnly.length}`);
  }

  // ---------------- SECTION B: unlinked users that look like an employee ----------------
  const unlinked = await prisma.user.findMany({
    where: { isDeleted: null, employeeId: null },
    select: {
      id: true, username: true,
      userRoles: { where: { isDeleted: null }, select: { role: { select: { name: true } } } },
      userGroups: { where: { isDeleted: null }, select: { group: { select: { name: true } } } },
    },
    orderBy: { username: "asc" },
  });
  // Roles/groups a login already holds. An account with real access (e.g. Admin) is almost certainly a
  // working login for a DIFFERENT person, NOT an employee missing a login — shown so you can skip it.
  const accessLabel = (u: any): string => {
    const roles = (u.userRoles || []).map((r: any) => r.role?.name).filter(Boolean);
    const groups = (u.userGroups || []).map((g: any) => g.group?.name).filter(Boolean);
    const parts = [...roles, ...groups.map((g: string) => `${g} group`)];
    return parts.length ? parts.join(", ") : "no roles/groups";
  };
  // Precompute per-employee match keys.
  const empKeys = employees.map((e) => ({
    e,
    canonLocal: localPart(canonicalUsername(e.name, e.surname)),   // "ayesha_ali"
    firstTok: tokens(e.name)[0] || "",                              // "ayesha"
    nameToks: new Set([...tokens(e.name), ...tokens(e.surname)]),
    comp: compact(`${e.name}${e.surname}`),                         // "ayeshaali"
    hasLogin: !!(userByEmp.get(e.id) && !userByEmp.get(e.id)!.isDeleted), // usable (non-deleted) login?
  }));

  type Cand = { e: typeof employees[number]; score: number; why: string; hasLogin: boolean };
  const rows: { user: typeof unlinked[number]; cands: Cand[] }[] = [];
  for (const u of unlinked) {
    const lp = localPart(u.username);
    const ut = tokens(lp);
    const uc = compact(lp);
    if (!uc) continue;
    const cands: Cand[] = [];
    for (const k of empKeys) {
      let score = 0; let why = "";
      if (lp === k.canonLocal) { score = 100; why = "exact canonical username"; }
      else if (uc && uc === k.comp) { score = 90; why = "name match (no separators)"; }
      else if (k.firstTok && ut[0] === k.firstTok && ut.every((t) => k.nameToks.has(t))) { score = 80; why = "all username tokens are name parts"; }
      else if (k.firstTok && ut[0] === k.firstTok) { score = 60; why = "first name matches"; }
      else if (k.comp && uc.length >= 4 && (k.comp.startsWith(uc) || uc.startsWith(k.comp))) { score = 55; why = "name is a prefix"; }
      if (score) cands.push({ e: k.e, score, why, hasLogin: k.hasLogin });
    }
    cands.sort((a, b) => b.score - a.score);
    if (cands.length) rows.push({ user: u, cands: cands.slice(0, 3) });
  }

  console.log(`\n--- SECTION B — unlinked logins whose username looks like an employee (candidates for merge/link) ---`);
  console.log(`(user has no employee link; best-matching employees shown, each flagged whether it ALREADY has a usable login)\n`);
  if (!rows.length) {
    console.log("  none — no unlinked user resembles an employee name.");
  } else {
    for (const { user, cands } of rows) {
      console.log(`  ${pad(user.username, 26)} — access: ${accessLabel(user)}  (user ${user.id})`);
      for (const c of cands) {
        const flag = c.hasLogin ? "[has login]" : "[NO login] ";
        console.log(`      -> ${flag} ${pad(c.e.code, 10)} ${pad(`${c.e.name} ${c.e.surname}`, 28)} canonical ${pad(canonicalUsername(c.e.name, c.e.surname), 24)} · ${c.why} (score ${c.score}) · emp ${c.e.id}`);
      }
    }
    console.log(`\n  total unlinked logins resembling an employee: ${rows.length}`);
  }
  console.log(`  (unlinked logins with no employee-like match are not listed; total unlinked logins = ${unlinked.length})`);

  // ---------------- optional: focus on one employee ----------------
  if (FOCUS_ID) {
    console.log(`\n--- FOCUS — employee ${FOCUS_ID} ---`);
    const e = empById.get(FOCUS_ID) || (await prisma.employee.findUnique({ where: { id: FOCUS_ID }, select: { id: true, name: true, surname: true, code: true, status: true, isDeleted: true } }));
    if (!e) { console.log("  employee not found."); }
    else {
      console.log(`  ${e.code} — ${e.name} ${e.surname} — status ${ (e as any).status } — isDeleted ${ts((e as any).isDeleted)}`);
      const all = await prisma.user.findMany({ where: { employeeId: FOCUS_ID }, select: { id: true, username: true, isDeleted: true, suspendedAt: true } });
      if (!all.length) console.log("  no User row points at this employee (would appear in the picker; Create login would mint a fresh one).");
      for (const u of all) {
        const state = u.isDeleted ? `SOFT-DELETED ${ts(u.isDeleted)}` : u.suspendedAt ? `SUSPENDED ${ts(u.suspendedAt)}` : "ACTIVE";
        console.log(`  user ${u.username} — ${state} (id ${u.id})`);
      }
      console.log(`  canonical login would be: ${canonicalUsername(e.name, e.surname)}`);
    }
  }

  console.log("");
}

main()
  .catch((e) => { console.error("[diagnoseEmployeeLogins] ERROR:", e?.message || e); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); });
