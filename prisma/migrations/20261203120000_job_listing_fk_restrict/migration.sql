-- APC-53: engaged JobListing rows must never be hard-deleted. Switch the four child FKs
-- from ON DELETE CASCADE to ON DELETE RESTRICT (metadata-only; no row changes).
-- Rollback: re-create the same four constraints with ON DELETE CASCADE.

-- DropForeignKey
ALTER TABLE "CV" DROP CONSTRAINT "CV_jobListingId_fkey";
ALTER TABLE "JobAnalysis" DROP CONSTRAINT "JobAnalysis_jobId_fkey";
ALTER TABLE "Application" DROP CONSTRAINT "Application_jobListingId_fkey";
ALTER TABLE "JobFavorite" DROP CONSTRAINT "JobFavorite_jobListingId_fkey";

-- AddForeignKey
ALTER TABLE "CV" ADD CONSTRAINT "CV_jobListingId_fkey" FOREIGN KEY ("jobListingId") REFERENCES "JobListing"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "JobAnalysis" ADD CONSTRAINT "JobAnalysis_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "JobListing"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Application" ADD CONSTRAINT "Application_jobListingId_fkey" FOREIGN KEY ("jobListingId") REFERENCES "JobListing"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "JobFavorite" ADD CONSTRAINT "JobFavorite_jobListingId_fkey" FOREIGN KEY ("jobListingId") REFERENCES "JobListing"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
