import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db/prisma";
import { canonicalizeJobUrl } from "@/lib/jobs/urlNormalizer";
import { logger } from "@/lib/logging/logger";
import { ExternalJobItemSchema } from "@/lib/validation/externalJobSchemas";
import type {
  ExternalImportBatchResult,
  ImportItemOutcome,
} from "@/types/import";

function formatValidationErrors(
  issues: Array<{ path: PropertyKey[]; message: string }>,
): string {
  return issues
    .map((issue) => {
      const path = issue.path.map(String).join(".");
      return path ? `${path}: ${issue.message}` : issue.message;
    })
    .join("; ");
}

/**
 * Validates and imports a batch of externally discovered job postings for a
 * specific candidate profile. Invalid items are reported as `rejected` without
 * aborting valid items. Valid items are persisted privately (`origin: "EXTERNAL"`,
 * `createdByProfileId: profileId`) and enqueued for asynchronous classification
 * (`classificationStatus: "PENDING"`, `isFullDescriptionFetched: true`).
 */
export async function importExternalJobs(
  rawItems: unknown[],
  profileId: string,
  authMethod: "session" | "api_token",
): Promise<ExternalImportBatchResult> {
  const startedAt = Date.now();
  const results: ImportItemOutcome[] = [];

  let imported = 0;
  const duplicate = 0;
  let rejected = 0;

  for (let index = 0; index < rawItems.length; index += 1) {
    const parsed = ExternalJobItemSchema.safeParse(rawItems[index]);
    if (!parsed.success) {
      rejected += 1;
      results.push({
        index,
        status: "rejected",
        reason: formatValidationErrors(parsed.error.issues),
      });
      continue;
    }

    const item = parsed.data;
    const canonicalUrl = canonicalizeJobUrl(item.url);

    const created = await prisma.jobListing.create({
      data: {
        origin: "EXTERNAL",
        portalId: "external",
        externalJobId: `ext-${randomUUID()}`,
        sourcePortalName: item.sourcePortal,
        sourceExternalId: item.externalJobId,
        url: item.url,
        canonicalUrl,
        title: item.title,
        company: item.company,
        fullDescription: item.description,
        isFullDescriptionFetched: true,
        classificationStatus: "PENDING",
        createdByProfileId: profileId,
        location: item.location,
        locationType: item.locationType,
        jobType: item.jobType,
        experienceLevel: item.experienceLevel,
        postedAt: item.postedAt,
        salaryMin: item.salaryMin,
        salaryMax: item.salaryMax,
        currency: item.currency,
        salaryPeriod: item.salaryPeriod,
      },
      select: { id: true },
    });

    imported += 1;
    results.push({
      index,
      status: "imported",
      jobId: created.id,
    });
  }

  logger.info("external_job_import_completed", {
    profileId,
    authMethod,
    total: rawItems.length,
    imported,
    duplicate,
    rejected,
    durationMs: Date.now() - startedAt,
  });

  return {
    summary: {
      total: rawItems.length,
      imported,
      duplicate,
      rejected,
    },
    results,
  };
}
