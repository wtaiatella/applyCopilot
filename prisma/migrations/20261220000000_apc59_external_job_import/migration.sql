-- CreateEnum
CREATE TYPE "JobOrigin" AS ENUM ('SCRAPED', 'MANUAL', 'EXTERNAL');

-- CreateTable
CREATE TABLE "ApiToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "tokenPrefix" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApiToken_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "JobListing"
ADD COLUMN     "origin" "JobOrigin" NOT NULL DEFAULT 'SCRAPED',
ADD COLUMN     "sourcePortalName" TEXT,
ADD COLUMN     "sourceExternalId" TEXT,
ADD COLUMN     "canonicalUrl" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "ApiToken_tokenHash_key" ON "ApiToken"("tokenHash");

-- CreateIndex
CREATE INDEX "ApiToken_userId_createdAt_idx" ON "ApiToken"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "JobListing_origin_createdByProfileId_idx" ON "JobListing"("origin", "createdByProfileId");

-- CreateIndex
CREATE INDEX "JobListing_canonicalUrl_idx" ON "JobListing"("canonicalUrl");

-- CreateIndex
CREATE INDEX "JobListing_sourcePortalName_sourceExternalId_idx" ON "JobListing"("sourcePortalName", "sourceExternalId");

-- AddForeignKey
ALTER TABLE "ApiToken" ADD CONSTRAINT "ApiToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill origin for existing manual job listings
UPDATE "JobListing"
SET "origin" = 'MANUAL'
WHERE "portalId" = 'manual';

-- Backfill canonicalUrl for existing HTTP(S) job URLs (lowercase scheme/host, strip fragment & trailing slash)
UPDATE "JobListing"
SET "canonicalUrl" = regexp_replace(
  lower(substring(split_part(btrim("url"), '#', 1) FROM '^(https?://[^/?#]+)'))
  || COALESCE(substring(split_part(btrim("url"), '#', 1) FROM '^https?://[^/?#]+(.*)$'), ''),
  '/+$',
  ''
)
WHERE "url" IS NOT NULL
  AND btrim("url") ~* '^https?://[^/?#]+';
