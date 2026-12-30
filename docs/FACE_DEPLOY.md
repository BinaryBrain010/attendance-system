# Face capture: production deploy

Order: **face service, then backend schema, then backend restart, then admin.** Each step works with the one before it still old, so you can stop after any step. Nothing here has been run on production.

## What is on production today (read only check, 30 Dec 2026)

| Part | State |
|---|---|
| Backend | `9154227` on `main`, pm2 process **`server`** (id 2). It was called `gatepass` before; there is no process with that name now. `RBAC_ENFORCE=on`. |
| Tables | `FaceCaptureLink` and `FaceCapture` exist. 7 links, 3 captures, none registered. |
| Permissions | Seeded and granted (table at the end). |
| Backend settings | `FACE_API_URL` and `FACE_API_KEY` are **not set**, so Register calls `localhost:8000`, where nothing runs. Register and Test match fail until step 2. |
| Face service | `face-api.solarmaxcloud.com`, a separate server (16.192.117.194). Still the old build: `/health` answers 404, so there is no enrolment. |
| Admin | `main` has the capture page, employee card, tracking page and storage page (not opened on Vercel for this check). The face tools screens and the new capture page are only in the branch. |

**Fix this first, even if the rest waits:** the block on `/uploads/face-captures` can be passed by spelling the path another way (`/uploads//face-captures/...`), without a login. Someone would need the employee id and the capture id, both long random values, so it is hard to use, but the photos are not protected as intended. The fix is in branch `hotfix/face-capture-real-qa`. It needs only steps 0 and 3.

## 0. Before you start

- [ ] Branches reviewed and merged to `main`: Backend `hotfix/face-capture-real-qa`, admin `feature/face-registration-parity`. Both builds pass.
- [ ] `npm run qa:facecapture` passes against the real face service (how to run it is at the top of `qa/faceCapture.ts`).
- [ ] Fresh database backup, on the backend server, to a new file in `~/backups`. Check the size is close to the last one (about 500 MB as plain SQL).
- [ ] Note the current commit so you can go back: `9154227` (check again on the day).
- [ ] Make one long random key for `FACE_API_KEY` (for example `openssl rand -hex 32`). It goes on both servers. Do not put it in git, chat or Vercel.
- [ ] Pick a quiet time. The scanner stops for about a minute in step 1 while the models load.

## 1. Face service

On the face server, in the service folder:

1. Copy `api.py`, `requirements.txt`, `.env`, `face_recognition_model.pkl` and `employee_mapping.json` to a dated backup folder.
2. **Do not reinstall everything.** PyTorch 2.16 cannot load the face detector. In the venv, check first:
   `python -c "import multipart, sklearn, torch; print(torch.__version__)"`
   Install only what is missing (`pip install python-multipart`), and leave torch as it is.
3. Put the new `api.py` in place. Add to `.env`:
   - `FACE_API_KEY=<the key>`
   - `GALLERY_PATH=<folder outside the code>/gallery.json`. This file holds the registered faces. Back it up.
   - `GALLERY_THRESHOLD=0.8`
4. Restart only this service (the pm2 name in `ecosystem.config.js` is `attendance-api-beta`; check with `pm2 ls`).
5. Check:
   - `/health` answers `"status":"ok"`, `"model_loaded":true`, `"employees_enrolled":0`.
   - `/employees` without the key answers 401.
   - One employee who already works scans at the real scanner and is recognised as before.

**Rollback:** put the old `api.py` back and restart the service. The scanner is exactly as before. Keep `gallery.json`.

## 2. Backend settings and schema

1. Add to `~/server/.env`:
   - `FACE_API_URL=https://face-api.solarmaxcloud.com`
   - `FACE_API_KEY=<the same key>`
2. **Schema: this release needs no change.** Both tables are already there.
   Compare before any push: `npx prisma migrate diff --from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma --script`
   On 30 Dec this was not empty. A `prisma db push` would rewrite the id column (`TEXT` to `VARCHAR(36)`, primary key dropped and added again) on three HR tables that have nothing to do with face capture: `HrPolicyRule`, `MonthlyReportRemark`, `ProbationDecision`. **Recommendation: skip `db push` for this release** and settle those three separately.
   If a later release does need it: `prisma db push`, never `migrate deploy`, and never with `--accept-data-loss`.

**Rollback:** remove the two lines from `.env`. If a push was run and went wrong, stop the backend and restore the backup from step 0. Anything entered after the backup is lost, so decide quickly.

## 3. Backend

In `~/server`:

1. `git fetch`, then `git merge --ff-only origin/main`. The folder has local changes (renamed images, repair files). If git refuses, stop and look; do not force it.
2. `npx tsc -p .` must finish without errors. No new packages are needed.
3. `pm2 restart server --update-env`. Only this process. Do not run `pm2 update`, even though pm2 suggests it: it restarts everything.
4. Check:
   - `https://solarmax.com.pk/gatepass/` answers, and you can sign in.
   - `pm2 logs server --lines 50` has no new errors.
   - A face photo address under `/uploads//face-captures/` answers 404.

**Rollback:** `git checkout <commit from step 0>`, `npx tsc -p .`, `pm2 restart server`. The tables can stay. This also brings the photo path problem back.

## 4. Admin (Vercel)

1. Merge `feature/face-registration-parity` to `main` and push. Vercel builds and publishes it.
2. No new settings. The face key must **not** be on Vercel; the browser never needs it.
3. Check: Quick Mark > Face registration opens; Quick Mark > Face tools > API dashboard shows the service as healthy; a role's permission page has Face Capture, Face Tools and Storage sections.

**Rollback:** in Vercel, promote the previous deployment. The backend works with either version, except that "remove" on the API dashboard needs the new one.

## 5. First real registration

1. One volunteer who is already recognised at the scanner. Create a link, capture on their phone, Register, Test match.
2. They scan at the scanner, then **Mark verified**.
3. Do five people this way before sending links to everyone. If the scanner names the wrong person, lower `GALLERY_THRESHOLD` (0.75) and restart the face service.
4. The three captures already stored have photos but were never registered, so nothing deletes them. Register them or use **Delete photos**.

## Permissions per role

`seedFaceCaptureFeatures.ts` adds these and removes nothing. Production already has them, so it does not need to run again.

| Role | Create link, view, register, verify | Download ZIP, delete photos | Storage page | Face tools |
|---|---|---|---|---|
| Admin | yes | yes | yes | yes |
| Executives | yes | yes | yes | no |
| HR | yes | no | no | yes |
| Attendance Manager | yes, own units | no | no | no |
| Everyone else | no | no | no | no |

- Keys: `faceCapture.link.create.*`, `faceCapture.read.*`, `faceCapture.register.*`, `faceCapture.verify.*`, `faceCapture.download.*`, `faceCapture.delete.*`, `storage.read.*`, `face.tools.*`.
- Face tools can enrol or remove anyone on the live scanner without the test match. Keep it to people who understand that.
- The employee needs no account and no permission. The link is their only key.

## Known limits

- The old trained model always names someone, even for a stranger, usually with low confidence. The scanner does not check the confidence. A person who is not registered can be taken for someone else. Registering people one by one reduces this, because registered faces are checked first.
- The 0.8 match limit was chosen from three people (120 photos). Watch the first 20 registrations.
- Photos are deleted 7 days after registration. Captures that are never registered are kept until someone deletes them.
- Do not run `qa:featuremap` before a release without comparing the route count. It does not know the 13 Partners routes and drops them, and with enforcement on, dropped routes are refused for everyone.
