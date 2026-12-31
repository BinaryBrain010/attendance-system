# Why `prisma db push` wants to change three HR tables

Checked on production and on a throwaway local database on 31 Dec 2026. **Option A below was chosen and is in the release branch `release/report-dates-and-password`.** The production database itself is not changed.

## What is different

The `id` column of `HrPolicyRule`, `MonthlyReportRemark` and `ProbationDecision`:

| | Type |
|---|---|
| `prisma/schema.prisma` | `VARCHAR(36)` (`@db.VarChar(36)`) |
| Production database | `TEXT` |
| Local database | `TEXT` |

This is the only difference between the schema file and production.

## Why

Both came in the same commit (`8e5fd12`, HR policy and reports). The model in `schema.prisma` got `@db.VarChar(36)` like most other tables, but the migration file `20261112230000_add_hr_policy_and_reports` was written with `"id" TEXT NOT NULL`. Production built the tables from the migration file, and it is recorded there as applied. So production has done exactly what it was told; the two files disagree.

## What `db push` does about it

It makes the database match `schema.prisma`: drop the primary key, change the column type, add the primary key again, on all three tables.

It does not do this silently. On a local copy with three rows in `HrPolicyRule`, like production, it **stopped with an error**, changed nothing, and asked for `--accept-data-loss`.

So the real cost is this: until it is settled, `db push` refuses to run on production, for any other schema change too. The way around it, `--accept-data-loss`, also switches off the warning for real data loss in the same push. Never use it on production.

## Is any data at risk

No, not from this difference. Production has 3 rows in `HrPolicyRule` (longest id 16 characters) and none in the other two. No other table points to them. The app works the same with either type.

## How to bring them in line

**Option A, recommended: change the schema file, not the database.** Remove `@db.VarChar(36)` from the `id` line of the three models:

```
id String @id @default(uuid())
```

- No change to production at all. No backup, no downtime.
- Compared with production in a dry run: the difference becomes empty. On the local copy, `db push` then answered "already in sync".
- The generated client treats both as a string, so no code changes.
- About 10 minutes, with `npx prisma generate` and a build. It can go out with any backend release.
- Small drawback: these three ids read differently from most others in the file. A one-line comment covers that.

**Option B: change the database.** Run the three `ALTER TABLE` statements by hand after a backup.

- Takes a short lock on three nearly empty tables, so well under a second of work, but it is a manual change to production for no benefit to users.
- If it fails half way, a table could be left without its primary key. Run it inside one transaction.

After either one, check that this prints an empty migration:

```
npx prisma migrate diff --from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma --script
```

## So it does not happen again

Run the same command before each release. If it is not empty and nobody meant to change the schema, a migration file and `schema.prisma` disagree again.
