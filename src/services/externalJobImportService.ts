import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { canonicalizeJobUrl } from "@/lib/jobs/urlNormalizer";
import { logger } from "@/lib/logging/logger";
import {
  ExternalJobItemSchema,
  type ExternalJobItemInput,
} from "@/lib/validation/externalJobSchemas";
import type {
  ExternalImportBatchResult,
  ImportItemOutcome,
  JobOriginDTO,
} from "@/types/import";

interface DedupMatch {
  id: string;
  origin: JobOriginDTO;
}

interface ParsedBatchItem {
  index: number;
  item: ExternalJobItemInput;
  canonicalUrl: string | null;
  sourcePortalLower: string | null;
  sourceExternalId: string | null;
  sourceKey: string | null;
}

const REASON_CANONICAL_URL = "Matches existing listing by canonical URL";
const REASON_SOURCE_KEY =
  "Matches existing listing by source portal and external ID";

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

function buildSourceKey(portalLower: string, externalJobId: string): string {
  return `${portalLower}\0${externalJobId}`;
}

async function prefetchDedupMatches(
  profileId: string,
  validItems: ParsedBatchItem[],
): Promise<{
  byCanonicalUrl: Map<string, DedupMatch>;
  bySourceKey: Map<string, DedupMatch>;
}> {
  const byCanonicalUrl = new Map<string, DedupMatch>();
  const bySourceKey = new Map<string, DedupMatch>();

  const uniqueUrls = Array.from(
    new Set(
      validItems
        .map((entry) => entry.canonicalUrl)
        .filter((url): url is string => url !== null),
    ),
  );

  const uniqueSourcePairMap = new Map<string, [string, string]>();
  for (const entry of validItems) {
    if (
      entry.sourceKey &&
      entry.sourcePortalLower &&
      entry.sourceExternalId &&
      !uniqueSourcePairMap.has(entry.sourceKey)
    ) {
      uniqueSourcePairMap.set(entry.sourceKey, [
        entry.sourcePortalLower,
        entry.sourceExternalId,
      ]);
    }
  }
  const uniqueSourcePairs = Array.from(uniqueSourcePairMap.values());

  const [urlMatches, sourceMatches] = await Promise.all([
    uniqueUrls.length > 0
      ? prisma.jobListing.findMany({
          where: {
            canonicalUrl: { in: uniqueUrls },
            OR: [
              { origin: "SCRAPED" },
              {
                createdByProfileId: profileId,
                origin: { in: ["MANUAL", "EXTERNAL"] },
              },
            ],
          },
          select: {
            id: true,
            origin: true,
            canonicalUrl: true,
          },
          orderBy: { createdAt: "asc" },
        })
      : Promise.resolve([]),
    uniqueSourcePairs.length > 0
      ? prisma.$queryRaw<
          Array<{
            id: string;
            origin: JobOriginDTO;
            normPortal: string;
            normExtId: string;
          }>
        >`
          SELECT
            id,
            origin,
            LOWER(COALESCE("sourcePortalName", "portalId")) AS "normPortal",
            COALESCE("sourceExternalId", "externalJobId") AS "normExtId"
          FROM "JobListing"
          WHERE (
            "origin" = 'SCRAPED'
            OR ("createdByProfileId" = ${profileId} AND "origin" IN ('MANUAL', 'EXTERNAL'))
          )
          AND (
            LOWER(COALESCE("sourcePortalName", "portalId")),
            COALESCE("sourceExternalId", "externalJobId")
          ) IN (${Prisma.join(
            uniqueSourcePairs.map(
              ([portalLower, extId]) => Prisma.sql`(${portalLower}, ${extId})`,
            ),
          )})
          ORDER BY "createdAt" ASC
        `
      : Promise.resolve([]),
  ]);

  for (const row of urlMatches) {
    if (row.canonicalUrl && !byCanonicalUrl.has(row.canonicalUrl)) {
      byCanonicalUrl.set(row.canonicalUrl, {
        id: row.id,
        origin: row.origin,
      });
    }
  }

  for (const row of sourceMatches) {
    const key = buildSourceKey(row.normPortal, row.normExtId);
    if (!bySourceKey.has(key)) {
      bySourceKey.set(key, {
        id: row.id,
        origin: row.origin,
      });
    }
  }

  return { byCanonicalUrl, bySourceKey };
}

async function findSingleDuplicateInDb(
  profileId: string,
  entry: ParsedBatchItem,
): Promise<{ match: DedupMatch; reason: string } | null> {
  if (entry.canonicalUrl) {
    const byUrl = await prisma.jobListing.findFirst({
      where: {
        canonicalUrl: entry.canonicalUrl,
        OR: [
          { origin: "SCRAPED" },
          {
            createdByProfileId: profileId,
            origin: { in: ["MANUAL", "EXTERNAL"] },
          },
        ],
      },
      select: { id: true, origin: true },
      orderBy: { createdAt: "asc" },
    });
    if (byUrl) {
      return {
        match: { id: byUrl.id, origin: byUrl.origin },
        reason: REASON_CANONICAL_URL,
      };
    }
  }

  if (entry.sourcePortalLower && entry.sourceExternalId) {
    const bySource = await prisma.$queryRaw<
      Array<{ id: string; origin: JobOriginDTO }>
    >`
      SELECT id, origin
      FROM "JobListing"
      WHERE (
        "origin" = 'SCRAPED'
        OR ("createdByProfileId" = ${profileId} AND "origin" IN ('MANUAL', 'EXTERNAL'))
      )
      AND LOWER(COALESCE("sourcePortalName", "portalId")) = ${entry.sourcePortalLower}
      AND COALESCE("sourceExternalId", "externalJobId") = ${entry.sourceExternalId}
      ORDER BY "createdAt" ASC
      LIMIT 1
    `;
    if (bySource[0]) {
      return {
        match: { id: bySource[0].id, origin: bySource[0].origin },
        reason: REASON_SOURCE_KEY,
      };
    }
  }

  return null;
}

/**
 * Validates and imports a batch of externally discovered job postings for a
 * specific candidate profile. Invalid items are reported as `rejected` without
 * aborting valid items. Valid items are deduplicated within the batch and
 * across SCRAPED + user-scoped MANUAL/EXTERNAL origins without overwriting
 * existing listings or user history, and newly imported items enter the
 * standard classification queue (`PENDING`, `isFullDescriptionFetched: true`).
 */
export async function importExternalJobs(
  rawItems: unknown[],
  profileId: string,
  authMethod: "session" | "api_token",
): Promise<ExternalImportBatchResult> {
  const startedAt = Date.now();
  const results: ImportItemOutcome[] = new Array(rawItems.length);
  const validItems: ParsedBatchItem[] = [];

  let imported = 0;
  let duplicate = 0;
  let rejected = 0;

  for (let index = 0; index < rawItems.length; index += 1) {
    const parsed = ExternalJobItemSchema.safeParse(rawItems[index]);
    if (!parsed.success) {
      rejected += 1;
      results[index] = {
        index,
        status: "rejected",
        reason: formatValidationErrors(parsed.error.issues),
      };
      continue;
    }

    const item = parsed.data;
    const canonicalUrl = canonicalizeJobUrl(item.url);
    const sourcePortalLower = item.sourcePortal
      ? item.sourcePortal.toLowerCase()
      : null;
    const sourceExternalId = item.externalJobId ?? null;
    const sourceKey =
      sourcePortalLower && sourceExternalId
        ? buildSourceKey(sourcePortalLower, sourceExternalId)
        : null;

    validItems.push({
      index,
      item,
      canonicalUrl,
      sourcePortalLower,
      sourceExternalId,
      sourceKey,
    });
  }

  const { byCanonicalUrl, bySourceKey } =
    validItems.length > 0
      ? await prefetchDedupMatches(profileId, validItems)
      : {
          byCanonicalUrl: new Map<string, DedupMatch>(),
          bySourceKey: new Map<string, DedupMatch>(),
        };

  for (const entry of validItems) {
    const urlMatch = entry.canonicalUrl
      ? byCanonicalUrl.get(entry.canonicalUrl)
      : undefined;
    if (urlMatch) {
      duplicate += 1;
      results[entry.index] = {
        index: entry.index,
        status: "duplicate",
        existingJobId: urlMatch.id,
        existingOrigin: urlMatch.origin,
        reason: REASON_CANONICAL_URL,
      };
      continue;
    }

    const sourceMatch = entry.sourceKey
      ? bySourceKey.get(entry.sourceKey)
      : undefined;
    if (sourceMatch) {
      duplicate += 1;
      results[entry.index] = {
        index: entry.index,
        status: "duplicate",
        existingJobId: sourceMatch.id,
        existingOrigin: sourceMatch.origin,
        reason: REASON_SOURCE_KEY,
      };
      continue;
    }

    const { item } = entry;
    try {
      const created = await prisma.jobListing.create({
        data: {
          origin: "EXTERNAL",
          portalId: "external",
          externalJobId: `ext-${randomUUID()}`,
          sourcePortalName: item.sourcePortal,
          sourceExternalId: item.externalJobId,
          url: item.url,
          canonicalUrl: entry.canonicalUrl,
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

      const createdMatch: DedupMatch = { id: created.id, origin: "EXTERNAL" };
      if (entry.canonicalUrl && !byCanonicalUrl.has(entry.canonicalUrl)) {
        byCanonicalUrl.set(entry.canonicalUrl, createdMatch);
      }
      if (entry.sourceKey && !bySourceKey.has(entry.sourceKey)) {
        bySourceKey.set(entry.sourceKey, createdMatch);
      }

      imported += 1;
      results[entry.index] = {
        index: entry.index,
        status: "imported",
        jobId: created.id,
      };
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        const raceMatch = await findSingleDuplicateInDb(profileId, entry);
        if (raceMatch) {
          if (entry.canonicalUrl && !byCanonicalUrl.has(entry.canonicalUrl)) {
            byCanonicalUrl.set(entry.canonicalUrl, raceMatch.match);
          }
          if (entry.sourceKey && !bySourceKey.has(entry.sourceKey)) {
            bySourceKey.set(entry.sourceKey, raceMatch.match);
          }
          duplicate += 1;
          results[entry.index] = {
            index: entry.index,
            status: "duplicate",
            existingJobId: raceMatch.match.id,
            existingOrigin: raceMatch.match.origin,
            reason: raceMatch.reason,
          };
          continue;
        }
      }
      throw err;
    }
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
