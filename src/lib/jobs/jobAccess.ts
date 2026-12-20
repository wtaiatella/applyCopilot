import type { JobOrigin } from "@prisma/client";

export interface JobAccessTarget {
  origin: JobOrigin | string;
  createdByProfileId: string | null;
}

/**
 * Enforces private ownership boundaries for job listings:
 * - SCRAPED jobs are shared across all authenticated candidate profiles.
 * - MANUAL and EXTERNAL jobs are strictly private to their creating profile.
 */
export function isJobAccessibleToProfile(
  job: JobAccessTarget,
  profileId: string | null | undefined,
): boolean {
  if (!profileId) {
    return false;
  }

  if (job.origin === "SCRAPED") {
    return true;
  }

  if (job.origin === "MANUAL" || job.origin === "EXTERNAL") {
    if (!job.createdByProfileId) {
      return false;
    }
    return job.createdByProfileId === profileId;
  }

  return false;
}
