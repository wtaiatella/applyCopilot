import { prisma } from "./prisma";
import { EMBEDDING_DIMENSION } from "@/lib/ai/vector-service";
import type { JobFacts } from "@/lib/validation/jobFactsSchema";

export interface JobSimilarityResult {
  id: string;
  portalId: string;
  externalJobId: string;
  title: string;
  company: string;
  location: string[];
  url: string;
  postedAt: Date | null;
  createdAt: Date;
  classificationStatus: string;
  isFullDescriptionFetched: boolean;
  fullDescription: string | null;
  jobFacts: JobFacts | null;
  mustHaveSimilarity: number | null;
}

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
 */
export async function getJobsWithSimilarity(
  profileEmbedding: number[] | null,
  daysLimit: number | null = 15,
  poolSize: number = STAGE1_POOL_SIZE,
): Promise<JobSimilarityResult[]> {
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

  if (profileEmbedding && profileEmbedding.length === EMBEDDING_DIMENSION) {
    const vectorStr = `[${profileEmbedding.join(",")}]`;

    // Similarity as a percentage: (1 - cosine_distance) * 100 — aliased "mustHaveSimilarity"
    // (not "matchScore") because this is only the Stage-1 SQL prefilter score; the final,
    // client-facing matchScore is Stage 2's composite (spectech.md Technical Decisions).
    return prisma.$queryRawUnsafe<JobSimilarityResult[]>(
      `
      SELECT
        id,
        "portalId",
        "externalJobId",
        title,
        company,
        location,
        url,
        "postedAt",
        "createdAt",
        "classificationStatus",
        "isFullDescriptionFetched",
        "fullDescription",
        "jobFacts",
        ((1 - (embedding <=> $1::vector)) * 100) as "mustHaveSimilarity"
      FROM "JobListing"
      WHERE "classificationStatus" = 'COMPLETED'
        AND ($2::int IS NULL OR COALESCE("postedAt", "createdAt") >= NOW() - $2::int * INTERVAL '1 day')
      ORDER BY COALESCE("postedAt", "createdAt") DESC, id ASC
      LIMIT $3::int;
      `,
      vectorStr,
      days,
      maxPoolSize,
    );
  } else {
    // Fallback: Return sorted by postedAt/createdAt descending, mustHaveSimilarity is null
    return prisma.$queryRawUnsafe<JobSimilarityResult[]>(
      `
      SELECT
        id,
        "portalId",
        "externalJobId",
        title,
        company,
        location,
        url,
        "postedAt",
        "createdAt",
        "classificationStatus",
        "isFullDescriptionFetched",
        "fullDescription",
        "jobFacts",
        NULL as "mustHaveSimilarity"
      FROM "JobListing"
      WHERE "classificationStatus" = 'COMPLETED'
        AND ($1::int IS NULL OR COALESCE("postedAt", "createdAt") >= NOW() - $1::int * INTERVAL '1 day')
      ORDER BY COALESCE("postedAt", "createdAt") DESC, id ASC
      LIMIT $2::int;
      `,
      days,
      maxPoolSize,
    );
  }
}
