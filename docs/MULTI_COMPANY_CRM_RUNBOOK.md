# Multi-company CRM — Production Runbook

Adds **SolarMax** as a second CRM company whose data never mixes with **Okasha Smart**.
Branch: `hotfix/session-stability` (backend `a260b30` + `e3c42b8`, admin `4cbcbb0`). **Not merged — review first.**

Everything is additive and backward-compatible: existing single-company (Okasha) users keep working
with no change (they default to Okasha). Only SolarMax access is newly gated.

> **Order matters.** The backend must be on the new code *and* `CompanyConfig` must be seeded before
> users rely on it. The code now falls back to Okasha if `CompanyConfig` is empty, so there is no hard
> outage window, but run the steps in order.

---

## 0. Pre-flight
- [ ] **Back up the database** (full dump). The migration swaps some unique indexes — a backup is the rollback.
- [ ] Confirm `RBAC_ENFORCE=on` is the running mode (prod already runs enforce).
- [ ] Pull the branch on the server and `npm ci` if dependencies changed (they did not).

## 1. Migrate (additive; swaps catalogue/agent unique keys to per-company)
```bash
cd codes/Backend
npx prisma migrate deploy      # applies 20261129120000_crm_multicompany
npx prisma generate            # regenerate the client for the new schema
```
What it does: adds `CompanyConfig`; adds `company` to Category/Brand/Product/Bundle (default
`OKASHASMART`); makes catalogue natural keys and SalesAgent agentCode/employeeId/userId **per-company**
unique; adds company indexes. Existing rows all default to Okasha, so every current unique still holds.

## 2. Build
```bash
npm run build                  # tsc -> compiled JS in place (prod runs the compiled JS)
```

## 3. Seed companies + features + grants (UPSERT-ONLY)
```bash
npx ts-node seedCrmCompanies.ts --dry-run --allow-remote   # preview
npx ts-node seedCrmCompanies.ts --allow-remote             # apply
```
Creates the `CompanyConfig` rows (Okasha Smart = `OK`, SolarMax = `SM`, PowerHighway = `PH` inactive),
the `crm.company.*` features, and grants: **Admin + Executives → both companies**, **Sales Manager /
Sales Agent / Order Ops → Okasha**. Nothing is removed. (`Executives` role is skipped if it doesn't exist.)

## 4. Backfill — claim existing rows for Okasha (auditable; dry-run first)
```bash
npx ts-node backfillCrmCompany.ts --allow-remote           # dry run: per-table counts
npx ts-node backfillCrmCompany.ts --apply --allow-remote   # write
```
The migration default already set `OKASHASMART`, so this normally reports `would set = 0` per table —
it is the explicit, logged confirmation step. It **aborts** if any table already has non-Okasha rows
(so a stray re-run can never clobber SolarMax data).

## 5. Restart the backend
```bash
pm2 restart server --update-env    # pm2 app is "server"; keep RBAC_ENFORCE=on
pm2 logs server --lines 50         # confirm clean startup + [paths]
```

## 6. Deploy the admin
Deploy the admin build as usual. The company switcher appears next to **CRM** in the navbar for anyone
with access to 2+ companies; single-company users just see the company name (no switcher).

---

## 7. Create the first SolarMax agents
A SalesAgent belongs to **one** company, and a user can have an agent record in **each** company.

1. Sign in as **Admin** (Admin holds both companies).
2. In the CRM navbar, switch the company to **SolarMax** (the switcher dropdown).
3. Go to **CRM → Agents → New agent**:
   - **Company**: SolarMax (defaults to the selected company).
   - **Agent code**: e.g. `SM-AG-001`.
   - **Employee**: pick the employee. **They must already have a login** (user account) to use the CRM —
     the form warns if they don't; create the login first (Employees → link/create login) if needed.
   - **Scope**: OWN / TEAM / ALL as appropriate.
4. Repeat for each SolarMax agent. These agents now see **only** SolarMax and create SolarMax documents
   (`SM-LD-0001`, `SM-Q-0001`, `SM-SO-0001`, `SM-RET-0001`). Okasha codes continue their own sequence
   (`OK-LD-####`; existing `LD-####` stay valid).

### Giving a manager cross-company access (no agent record)
Grant the company feature to their role/group instead of creating an agent:
- `crm.company.solarmax.*` for SolarMax, `crm.company.okasha.*` for Okasha.
Add it the same way the seed does (upsert into the role's `FeaturePermission.allowedFeatures`), or via the
admin RBAC screens. Admin + Executives already have both.

### Building the SolarMax catalogue
SolarMax starts with an **empty** catalogue (separate from Okasha). While the SolarMax company is
selected, add categories/brands/products/prices under **CRM → Catalogue** — they are visible only to
SolarMax. (Partner API and Shopify sync remain Okasha-only.)

---

## 8. Smoke test (prod, read-only where possible)
- A SolarMax agent sees an empty/SolarMax-only lead list; an Okasha agent is unchanged.
- The switcher shows both companies for Admin; switching reloads the data.
- A new SolarMax lead gets an `SM-LD-####` code; a new Okasha lead gets `OK-LD-####`.
- Reports/exports while on SolarMax are SolarMax-only; export filenames include the company.

## Rollback
- Admin/backend: redeploy the previous build; the new columns/tables are additive and can stay.
- If the per-company unique swap must be reverted, restore the pre-migration DB backup (step 0). Do **not**
  simply drop the composite uniques without restoring the old single-column uniques, or duplicates could slip in.

## QA reference (local, RBAC_ENFORCE=on)
- `npm run qa:crmcompany` — 29/0 (cross-company isolation, forged X-Company-Id 403, per-company codes,
  dual-access-when-selected, sub-row isolation).
- `ts-node qa/crm.ts` — 220/0 (existing CRM harness; codes now `OK-*`).
