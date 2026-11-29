-- Multi-company CRM. Reuses the existing Company enum as the scope key; adds a table-driven
-- CompanyConfig (names / doc-code prefixes / flags). Adds `company` to the catalogue tables and makes
-- their natural keys unique PER company, and makes SalesAgent's agentCode/employeeId/userId unique per
-- company (so a user can be an agent in each company). Additive except the unique-key swaps; existing
-- rows all default to OKASHASMART, so every current unique still holds.

-- 1) Company config table (key = the Company enum value as text).
CREATE TABLE IF NOT EXISTS "CompanyConfig" (
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "partnerApiEnabled" BOOLEAN NOT NULL DEFAULT false,
    "shopifyEnabled" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3),
    CONSTRAINT "CompanyConfig_pkey" PRIMARY KEY ("key")
);
CREATE UNIQUE INDEX IF NOT EXISTS "CompanyConfig_code_key" ON "CompanyConfig"("code");

-- 2) Add company to the catalogue tables (default OKASHASMART so existing rows are Okasha).
ALTER TABLE "Category" ADD COLUMN IF NOT EXISTS "company" "Company" NOT NULL DEFAULT 'OKASHASMART';
ALTER TABLE "Brand"    ADD COLUMN IF NOT EXISTS "company" "Company" NOT NULL DEFAULT 'OKASHASMART';
ALTER TABLE "Product"  ADD COLUMN IF NOT EXISTS "company" "Company" NOT NULL DEFAULT 'OKASHASMART';
ALTER TABLE "Bundle"   ADD COLUMN IF NOT EXISTS "company" "Company" NOT NULL DEFAULT 'OKASHASMART';

-- 3) Swap global natural-key uniques for per-company composite uniques (catalogue).
DROP INDEX IF EXISTS "Category_name_key";
DROP INDEX IF EXISTS "Brand_name_key";
DROP INDEX IF EXISTS "Product_sku_key";
DROP INDEX IF EXISTS "Bundle_name_key";
CREATE UNIQUE INDEX IF NOT EXISTS "Category_company_name_key" ON "Category"("company", "name");
CREATE UNIQUE INDEX IF NOT EXISTS "Brand_company_name_key"    ON "Brand"("company", "name");
CREATE UNIQUE INDEX IF NOT EXISTS "Product_company_sku_key"   ON "Product"("company", "sku");
CREATE UNIQUE INDEX IF NOT EXISTS "Bundle_company_name_key"   ON "Bundle"("company", "name");

-- 4) SalesAgent: per-company uniques so a user/employee can be an agent in each company.
DROP INDEX IF EXISTS "SalesAgent_agentCode_key";
DROP INDEX IF EXISTS "SalesAgent_employeeId_key";
DROP INDEX IF EXISTS "SalesAgent_userId_key";
CREATE UNIQUE INDEX IF NOT EXISTS "SalesAgent_company_agentCode_key"  ON "SalesAgent"("company", "agentCode");
CREATE UNIQUE INDEX IF NOT EXISTS "SalesAgent_company_employeeId_key" ON "SalesAgent"("company", "employeeId");
CREATE UNIQUE INDEX IF NOT EXISTS "SalesAgent_company_userId_key"     ON "SalesAgent"("company", "userId");

-- 5) Company indexes for the per-company filters.
CREATE INDEX IF NOT EXISTS "Category_company_idx"    ON "Category"("company");
CREATE INDEX IF NOT EXISTS "Brand_company_idx"       ON "Brand"("company");
CREATE INDEX IF NOT EXISTS "Product_company_idx"     ON "Product"("company");
CREATE INDEX IF NOT EXISTS "Bundle_company_idx"      ON "Bundle"("company");
CREATE INDEX IF NOT EXISTS "SalesAgent_company_idx"  ON "SalesAgent"("company");
CREATE INDEX IF NOT EXISTS "SalesReturn_company_idx" ON "SalesReturn"("company");
