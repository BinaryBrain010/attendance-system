-- Partner Catalogue API (Okasha Smart). Adds stock + Shopify columns to Product and the
-- Partner / PartnerApiKey / PartnerRequestLog / ProductChangeEvent / WebhookDelivery tables.

-- CreateEnum
CREATE TYPE "StockStatus" AS ENUM ('IN_STOCK', 'OUT_OF_STOCK');

-- CreateEnum
CREATE TYPE "PartnerStatus" AS ENUM ('ACTIVE', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "PartnerApiKeyStatus" AS ENUM ('ACTIVE', 'REVOKED');

-- CreateEnum
CREATE TYPE "ProductChangeType" AS ENUM ('CREATED', 'UPDATED', 'STOCK_CHANGED', 'DELETED');

-- CreateEnum
CREATE TYPE "WebhookDeliveryStatus" AS ENUM ('PENDING', 'SUCCESS', 'FAILED');

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "shopifyLastError" TEXT,
ADD COLUMN     "shopifyLastStatus" TEXT,
ADD COLUMN     "shopifyLastSyncedAt" TIMESTAMP(3),
ADD COLUMN     "shopifyProductId" TEXT,
ADD COLUMN     "shopifySync" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "stockQuantity" INTEGER,
ADD COLUMN     "stockStatus" "StockStatus" NOT NULL DEFAULT 'IN_STOCK',
ADD COLUMN     "trackStock" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "Partner" (
    "id" VARCHAR(36) NOT NULL,
    "company" "Company" NOT NULL,
    "name" TEXT NOT NULL,
    "status" "PartnerStatus" NOT NULL DEFAULT 'ACTIVE',
    "allowedIps" TEXT[],
    "webhookUrl" TEXT,
    "webhookSecret" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "isDeleted" TIMESTAMP(3),
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdById" VARCHAR(36),
    "updatedById" VARCHAR(36),
    "deletedById" VARCHAR(36),

    CONSTRAINT "Partner_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerApiKey" (
    "id" VARCHAR(36) NOT NULL,
    "partnerId" VARCHAR(36) NOT NULL,
    "label" TEXT,
    "keyPrefix" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "lastFour" TEXT NOT NULL,
    "status" "PartnerApiKeyStatus" NOT NULL DEFAULT 'ACTIVE',
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" VARCHAR(36),

    CONSTRAINT "PartnerApiKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerRequestLog" (
    "id" VARCHAR(36) NOT NULL,
    "partnerId" VARCHAR(36),
    "apiKeyId" VARCHAR(36),
    "ip" TEXT,
    "method" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "query" TEXT,
    "statusCode" INTEGER NOT NULL,
    "ms" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnerRequestLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductChangeEvent" (
    "id" BIGSERIAL NOT NULL,
    "company" "Company" NOT NULL,
    "productId" VARCHAR(36) NOT NULL,
    "sku" TEXT NOT NULL,
    "type" "ProductChangeType" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductChangeEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookDelivery" (
    "id" VARCHAR(36) NOT NULL,
    "partnerId" VARCHAR(36) NOT NULL,
    "eventId" BIGINT NOT NULL,
    "url" TEXT NOT NULL,
    "status" "WebhookDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "responseStatus" INTEGER,
    "responseBody" TEXT,
    "lastAttemptAt" TIMESTAMP(3),
    "nextAttemptAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebhookDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Partner_company_idx" ON "Partner"("company");
CREATE INDEX "Partner_status_idx" ON "Partner"("status");
CREATE INDEX "PartnerApiKey_partnerId_idx" ON "PartnerApiKey"("partnerId");
CREATE INDEX "PartnerApiKey_keyPrefix_idx" ON "PartnerApiKey"("keyPrefix");
CREATE INDEX "PartnerApiKey_status_idx" ON "PartnerApiKey"("status");
CREATE INDEX "PartnerRequestLog_partnerId_createdAt_idx" ON "PartnerRequestLog"("partnerId", "createdAt");
CREATE INDEX "PartnerRequestLog_createdAt_idx" ON "PartnerRequestLog"("createdAt");
CREATE INDEX "ProductChangeEvent_company_id_idx" ON "ProductChangeEvent"("company", "id");
CREATE INDEX "ProductChangeEvent_productId_idx" ON "ProductChangeEvent"("productId");
CREATE INDEX "WebhookDelivery_status_nextAttemptAt_idx" ON "WebhookDelivery"("status", "nextAttemptAt");
CREATE INDEX "WebhookDelivery_partnerId_createdAt_idx" ON "WebhookDelivery"("partnerId", "createdAt");
CREATE INDEX "WebhookDelivery_eventId_idx" ON "WebhookDelivery"("eventId");

-- AddForeignKey
ALTER TABLE "PartnerApiKey" ADD CONSTRAINT "PartnerApiKey_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "Partner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "Partner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
