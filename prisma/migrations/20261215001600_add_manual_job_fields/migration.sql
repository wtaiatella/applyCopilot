-- AlterTable
ALTER TABLE "JobListing" ADD COLUMN     "createdByProfileId" TEXT,
ALTER COLUMN "url" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "JobListing_portalId_createdByProfileId_idx" ON "JobListing"("portalId", "createdByProfileId");

-- AddForeignKey
ALTER TABLE "JobListing" ADD CONSTRAINT "JobListing_createdByProfileId_fkey" FOREIGN KEY ("createdByProfileId") REFERENCES "UserProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;
