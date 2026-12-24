# Partner Catalogue API + Shopify sync — implementation plan

Feature for **Okasha Smart** only (`CompanyConfig.partnerApiEnabled = true`). SolarMax / PowerHighway data must never be reachable through any partner path. Branch `feature/partner-catalogue-api`, no co-author lines.

## What already exists (verified)
- `CompanyConfig` already carries `partnerApiEnabled` and `shopifyEnabled` flags (per-company, `key` = Company enum value).
- `Product` is already **unique per `(company, sku)`** (`@@unique([company, sku])`) — so "SKU unique per company" is already enforced at the DB level; no change needed there.
- `Product` has `company` (enum: SOLARMAX / POWERHIGHWAY / OKASHASMART), `sku`, `name`, `status` (ACTIVE / DISCONTINUED), `description`, `specs` (JsonB, holds `colour`), `images` (ProductImage: url + thumbUrl + isPrimary), `prices` (PriceList: `price Int?`, `cost Int?`, `pricePending`, tier RETAIL/DEALER/OUTLET).
- **No stock fields** on Product today (only a deferred loose `stockItemId`). Stock must be added.
- **No Partner / ApiKey / Webhook / change-feed models** — all new.
- Reuse: RBAC explicit-feature pattern + `featureMap.json`, AuditLog (same-tx stamping), cron infra for retries, `importCatalogue.ts` catalogue shape, admin CRM Setup page pattern, `qa/*.ts` harness.

## Data model (one migration)
New enums: `PartnerStatus` (ACTIVE/SUSPENDED), `PartnerApiKeyStatus` (ACTIVE/REVOKED), `ProductChangeType` (CREATED/UPDATED/STOCK_CHANGED/DELETED), `WebhookDeliveryStatus` (PENDING/SUCCESS/FAILED), `StockStatus` (IN_STOCK/OUT_OF_STOCK).

New models:
- **Partner** — id, company (enum), name, status, allowedIps (String[]), webhookUrl (String?), webhookSecret (String, used to sign — stored so the server can HMAC; rotatable), timestamps + audit stamps.
- **PartnerApiKey** — id, partnerId, label, `keyPrefix` (shown in UI to identify), `keyHash` (SHA-256 of the full key — **full key shown once on creation, never stored in clear**), lastFour, status, createdAt, revokedAt, lastUsedAt. Rotate = create new + revoke old.
- **PartnerRequestLog** — id, partnerId?, apiKeyId?, ip, method, path, query (sanitised), statusCode, ms, createdAt. (Indexed; documented retention.)
- **ProductChangeEvent** — `id BigInt @default(autoincrement())` (this id **is the delta cursor**), company, productId, sku, type, createdAt. Append-only.
- **WebhookDelivery** — id, partnerId, eventId→ProductChangeEvent, url, status, attempts, nextAttemptAt, lastAttemptAt, responseStatus, responseBody (truncated), createdAt. Powers retry/backoff + delivery log + resend.

Product additions:
- Stock: `trackStock Boolean @default(false)`, `stockStatus StockStatus @default(IN_STOCK)`, `stockQuantity Int?`.
- Shopify (unused until the gated phase): `shopifySync Boolean @default(false)`, `shopifyProductId String?`, `shopifyLastStatus String?`, `shopifyLastError String?`, `shopifyLastSyncedAt DateTime?`.

## RBAC
- New explicit feature **`crm.partner.manage.*`** (Admin only; **not** implied by `crm.*`) — partner CRUD, key generate/revoke/rotate, webhook config, delivery-log view + resend, Shopify partner settings.
- Stock toggle on the product screen gated by existing `crm.catalogue.update.*` (+ company must be Okasha for the Shopify switch).

## Phases (each independently committable)
0. **Catalogue cleanup (first).** CSV delivered. SKU-uniqueness already enforced. Okasha fills prices + fixes the sheet's duplicate/no-SKU rows before the full re-import.
1. **Schema + migration** (all models/enums + Product stock + Shopify fields).
2. **Partner admin** — service/controller/routes under `crm.partner.manage.*`; admin page **CRM › Setup › Partners** (list, create, detail: keys with one-time reveal, webhook URL, status, allowed IPs).
3. **Read-only partner API** — separate router `/partner/v1/*`, its **own** `X-API-Key` auth middleware (resolve key→partner→company, check status + allowed IPs, rate-limit, log every call). **Not** the portal JWT/RBAC. Hard scope: `company = partner.company AND status = ACTIVE AND isDeleted IS NULL`; cost/internal fields never selected. Endpoints: `GET /products` (page, limit, updatedSince), `GET /products/:sku`, `GET /changes?since=<cursor>`.
4. **Change feed + webhooks** — write a `ProductChangeEvent` on create/update/stock/delete; fan out a `WebhookDelivery` per active partner with a webhook URL; POST a body signed `HMAC-SHA256(body, partner.webhookSecret)` in `X-Signature`; retry with exponential backoff via the existing cron; delivery log + **resend** in admin.
5. **Admin product stock** — quick In-stock/Out-of-stock toggle + quantity; writing it emits the change feed + webhooks.
6. **Shopify sync — GATED (build only after your go on this plan).** Per-product "Sync to Shopify" switch (Okasha + `shopifyEnabled` only); create/update/stock push to the Shopify Admin API with **env credentials (never in code)**; store last status/error per product with a retry button; **a Shopify failure never blocks the portal save** (wrapped, logged, save proceeds).
7. **Docs** — partner API doc page (endpoints, auth, sample responses, webhook signature check) to send PTCL + a Postman collection file.
8. **QA** — `qa/partnerApi.ts`: auth (missing / revoked / wrong key), SolarMax never returned, delta cursor resume, webhook signature + retry, stock toggle, Shopify failure-does-not-block-save.

## Deploy
Feature branch → SSH deploy: backup (pg_dump) → `prisma migrate deploy` → build → `pm2 restart server`. Admin → Vercel.

## Open mapping decisions (defaults I'll use unless you say otherwise)
- **`price`** = RETAIL `PriceList.price`. **`compareAtPrice`**: the schema has no list/compare price → I'll return `null` for now (can add a `specs.compareAtPrice` or a tier mapping later).
- **`stock status`** from `stockStatus`; **`quantity`** returned only when `trackStock = true`.
- Stock stored as fields on `Product` (not a separate table).
