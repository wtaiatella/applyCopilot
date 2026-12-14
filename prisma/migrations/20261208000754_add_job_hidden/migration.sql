-- CreateTable
CREATE TABLE "JobHidden" (
    "id" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "jobListingId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JobHidden_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "JobHidden_profileId_idx" ON "JobHidden"("profileId");

-- CreateIndex
CREATE UNIQUE INDEX "JobHidden_profileId_jobListingId_key" ON "JobHidden"("profileId", "jobListingId");

-- AddForeignKey
ALTER TABLE "JobHidden" ADD CONSTRAINT "JobHidden_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "UserProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobHidden" ADD CONSTRAINT "JobHidden_jobListingId_fkey" FOREIGN KEY ("jobListingId") REFERENCES "JobListing"("id") ON DELETE CASCADE ON UPDATE CASCADE;
