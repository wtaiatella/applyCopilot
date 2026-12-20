import { prisma } from "./prisma";
import type { JobOrigin } from "@prisma/client";
import { EMBEDDING_DIMENSION } from "@/lib/ai/vector-service";
import type { JobFacts } from "@/lib/validation/jobFactsSchema";

export interface JobSimilarityResult {
  id: string;
  portalId: string;
  externalJobId: string;
  origin: JobOrigin;
  sourcePortalName: string | null;
  title: string;
  company: string;
  location: string[];
  url: string | null;
  postedAt: Date | null;
  createdAt: Date;
  classificationStatus: string;
  classificationError: string | null;
  isFullDescriptionFetched: boolean;
  fullDescription: string | null;
  jobFacts: JobFacts | null;
  mustHaveSimilarity: number | null;
}

/** Visibility mode for Stage-1 job retrieval (`active` excludes hidden, `hidden` includes only hidden). */
export type JobVisibilityMode = "active" | "hidden";

/** Single source of truth for the Stage-1 candidate pool size (default and upper bound). */
export const STAGE1_POOL_SIZE = 300;

/**
 * Stage 1 (pgvector prefilter) of the two-stage ranking pipeline (spectech.md Architecture):
 * retrieves the candidate pool: the NEWEST `poolSize` listings by effective date
 * (`COALESCE("postedAt","createdAt") DESC, id ASC`) inside the requested window — NOT the most
 * similar ones. Each row carries the cosine similarity between the user's profile embedding and
 * the job's `mustHave`-only embedding (`mustHaveSimilarity`), including each job's `jobFacts`
 * JSON so Stage 2 (`matchScorer.computeMatchScore`, in-memory, no I/O) can compute the final
 * composite score without a second DB round-trip per candidate.
 *
 * `poolSize` is intentionally decoupled from the client's requested page size — it always
 * bounds the Stage-1 SQL candidate pool (default 300), independent of how many jobs the caller
 * ultimately renders (FR-12). Pool selection is identical when no profile embedding is provided,
 * but `mustHaveSimilarity` is then null. Displayed order is decided later by Stage 2.
 *
 * @param profileEmbedding The EMBEDDING_DIMENSION-dimension vector embedding of the user's
 *   profile skills, or null.
 * @param daysLimit Max age of jobs in days, measured on the effective date
 *   (`COALESCE("postedAt","createdAt")`); `null` means no age cutoff ("Any time"). Undated
 *   listings are NOT exempt from the cutoff — they age by `createdAt`.
 * @param poolSize Max number of Stage-1 candidates to return (default and cap: STAGE1_POOL_SIZE =
 *   300; clamped to an integer in [1, 300], non-finite values fall back to the default).
 * @param profileId Optional UserProfile ID used to filter `"JobHidden"` rows before `LIMIT`.
 * @param visibility `"active"` (default, `NOT EXISTS`) or `"hidden"` (`EXISTS`). When
 *   `visibility === "hidden"` and `profileId` is null, returns `[]` without querying.
 */
export async function getJobsWithSimilarity(
  profileEmbedding: number[] | null,
  daysLimit: number | null = 15,
  poolSize: number = STAGE1_POOL_SIZE,
  profileId: string | null = null,
  visibility: JobVisibilityMode = "active",
): Promise<JobSimilarityResult[]> {
  if (visibility === "hidden" && !profileId) {
    return [];
  }

  // Guard against a non-finite/NaN caller-supplied value reaching Math.max/Math.min (which never
  // resolve NaN to a finite number) and, in turn, the raw SQL LIMIT/INTERVAL — fall back to this
  // function's own defaults, matching the defaults declared on its parameters.
  const days: number | null =
    daysLimit === null
      ? null
      : Math.max(1, Number.isFinite(daysLimit) ? Math.trunc(daysLimit) : 15);
  const maxPoolSize = Math.min(
    STAGE1_POOL_SIZE,
    Math.max(
      1,
      Number.isFinite(poolSize) ? Math.trunc(poolSize) : STAGE1_POOL_SIZE,
    ),
  );

  const hasEmbedding =
    profileEmbedding !== null &&
    profileEmbedding.length === EMBEDDING_DIMENSION;

  const params: unknown[] = [];
  let similaritySelect = `NULL as "mustHaveSimilarity"`;
  if (hasEmbedding) {
    params.push(`[${profileEmbedding.join(",")}]`);
    // Similarity as a percentage: (1 - cosine_distance) * 100 — aliased "mustHaveSimilarity"
    // (not "matchScore") because this is only the Stage-1 SQL prefilter score; the final,
    // client-facing matchScore is Stage 2's composite (spectech.md Technical Decisions).
    similaritySelect = `((1 - (embedding <=> $${params.length}::vector)) * 100) as "mustHaveSimilarity"`;
  }

  params.push(days);
  const daysParam = `$${params.length}::int`;

  let originClause = `("origin" = 'SCRAPED' AND "classificationStatus" = 'COMPLETED')`;
  let visibilityClause = "";
  if (profileId) {
    params.push(profileId);
    const profileParam = `$${params.length}`;
    originClause = `(("origin" = 'SCRAPED' AND "classificationStatus" = 'COMPLETED') OR ("origin" = 'EXTERNAL' AND "createdByProfileId" = ${profileParam}))`;
    const existsOp = visibility === "hidden" ? "EXISTS" : "NOT EXISTS";
    visibilityClause = `\n        AND ${existsOp} (SELECT 1 FROM "JobHidden" jh WHERE jh."jobListingId" = "JobListing".id AND jh."profileId" = ${profileParam})`;
  }

  params.push(maxPoolSize);
  const limitParam = `$${params.length}::int`;

  return prisma.$queryRawUnsafe<JobSimilarityResult[]>(
    `
      SELECT
        id,
        "portalId",
        "externalJobId",
        origin,
        "sourcePortalName",
        title,
        company,
        location,
        url,
        "postedAt",
        "createdAt",
        "classificationStatus",
        "classificationError",
        "isFullDescriptionFetched",
        "fullDescription",
        "jobFacts",
        ${similaritySelect}
      FROM "JobListing"
      WHERE ${originClause}
        AND (${daysParam} IS NULL OR COALESCE("postedAt", "createdAt") >= NOW() - ${daysParam} * INTERVAL '1 day')${visibilityClause}
      ORDER BY COALESCE("postedAt", "createdAt") DESC, id ASC
      LIMIT ${limitParam};
      `,
    ...params,
  );
}
