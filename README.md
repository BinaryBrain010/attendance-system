# SolarMax / Power Highway backend

Express, Prisma and Postgres. The TypeScript is compiled in place (`npx tsc -p .`); the `.js` files are not in git.

## Working in this repo

- **One worktree per branch.** Nobody works in a shared folder. Every session or person uses their own git worktree under `codes\worktrees\<branch>` (a `/` in the branch name becomes `-`). Do not edit, switch branches or start servers in `codes\Backend` or `codes\admin`, and never in someone else's worktree.

  ```
  cd codes\Backend
  git worktree add ..\worktrees\fix-my-branch -b fix/my-branch main
  mklink /J ..\worktrees\fix-my-branch\node_modules node_modules
  ```

  Before removing a worktree, delete the `node_modules` link first (`rmdir node_modules`), so the shared packages are not deleted with it.
- **`main` matches what is live on production.** Merge to `main` when it is deployed, not before.
- **Production queries, also read-only ones, run with `SET statement_timeout = '15s'`.**
- On production: back up first, `prisma db push` (never `migrate deploy`), restart only the pm2 process `server`.
- Do not touch `codes\backend-demo`.
