# CLAUDE.md — Backend (gate-pass / SolarMax)

## ⚠️ Never commit on the production server

`~/server` on the prod box (`ssh -p 6543 solarmaxcompk@174.136.29.206`) is **deploy-only**.
Never run `git commit` or `git merge` there — a `pre-commit` hook refuses it. All changes flow:

> **edit locally → commit → push to GitHub → `git pull` on the server.**

If the server ever has local commits or uncommitted changes, push/reconcile them to GitHub first; do not pile more commits on the server.

## Deploying the backend (over SSH)

The backend compiles TypeScript **in place** (`npm run build` = `tsc`; there is no `dist/`). To deploy:

1. **Back up the DB first** — `pg_dump` the prod database to `~/pre-<change>-<timestamp>.sql` and confirm the file size is non-zero.
2. **Pull** — on `~/server`: `git pull --ff-only origin main`.
3. **Build** — `npm run build`. Needed whenever `src/**/*.ts` changed; a featureMap/JSON-only or `qa/`-only change does **not** need a build.
4. **Restart** — `pm2 restart server` (pm2 id 2 "server", port 3000). pm2 id 0 "admin" is a stale/errored process — ignore it.
5. **Verify** — `curl -s localhost:3000/` returns 200; if RBAC changed, check `src/middleware/rbac/featureMap.json` counts.

The admin front-end is a **separate repo** that Vercel auto-deploys on push to `main` — it is not on this server.

## RBAC feature map

`requirePermission` reads `src/middleware/rbac/featureMap.json`. Regenerate **locally only**:
`npm run qa:routes && npm run qa:featuremap`. The walker uses `qa/routerList.ts` — keep it in sync with the routers `server.ts` mounts, or those routes are silently dropped from the map and 403 under `RBAC_ENFORCE=on`. Regeneration is deterministic and should reproduce the committed map; review the diff before committing. Never commit a regenerated map from the server.
