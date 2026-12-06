import { prisma } from "@/lib/db/prisma";
import { Prisma } from "@prisma/client";
import { logger } from "@/lib/logging/logger";
import {
  RETENTION_MAX_DAYS,
  RETENTION_MIN_DAYS,
  retentionCutoff,
} from "@/lib/jobs/effective-date";

export const DEFAULT_RETENTION_DAYS = 15;
export const RETENTION_CONFIG_KEY = "SCRAPER_JOB_RETENTION_DAYS";

const DELETE_CHUNK_SIZE = 500;

export interface CleanupResult {
  purgedCount: number;
  purgedTaskCount: number;
  skippedProtectedRace: number;
  retentionDays: number;
  cutoffDate: Date;
  durationMs: number;
}

function isValidRetentionDays(value: number): boolean {
  return (
    Number.isInteger(value) &&
    value >= RETENTION_MIN_DAYS &&
    value <= RETENTION_MAX_DAYS
  );
}

/**
 * Reads retention days from SystemConfig or falls back to DEFAULT_RETENTION_DAYS.
 * A stored value that is not an integer within 1-365 is ignored (default + warning)
 * so a legacy bad value can never disable cleanup.
 */
export async function getRetentionDays(): Promise<number> {
  try {
    const config = await prisma.systemConfig.findUnique({
      where: { key: RETENTION_CONFIG_KEY },
    });
    if (config?.value === undefined || config?.value === null) {
      return DEFAULT_RETENTION_DAYS;
    }
    const raw = config.value.trim();
    const parsed = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!isValidRetentionDays(parsed)) {
      logger.warn("[JobCleanup] Invalid stored retention days; using default", {
        storedValue: config.value.slice(0, 64),
        defaultDays: DEFAULT_RETENTION_DAYS,
      });
      return DEFAULT_RETENTION_DAYS;
    }
    return parsed;
  } catch (error) {
    logger.warn("[JobCleanup] Failed to read stored retention days; using default", {
      error: error instanceof Error ? error.message : String(error),
      defaultDays: DEFAULT_RETENTION_DAYS,
    });
    return DEFAULT_RETENTION_DAYS;
  }
}

/** Relational guards: engaged listings are never deleted (RF-3 / APC-24 / FR-11). */
const NOT_ENGAGED_GUARDS = {
  favorites: { none: {} },
  analyses: { none: {} },
  applications: { none: {} },
  cvs: { none: {} },
} as const;

/**
 * Purges expired orphan job listings and aged task history.
 *
 * Expiry uses the effective date (postedAt, falling back to createdAt when postedAt is null)
 * with the same strict `<` cutoff as scraper intake.
 *
 * Strict Protection Rule (RF-3 / APC-24 / FR-11): a job is NEVER deleted if it is favorited,
 * analyzed, tracked in the Application Tracker or associated with a CV. Layers: (1) relational
 * guards in every delete `where`; (2) database `ON DELETE RESTRICT` backstop for engagement that
 * arrives mid-run, handled by a per-id fallback on Prisma `P2003`.
 *
 * `daysOverride` is internal only; it must be an integer 1-365 or it is ignored.
 */
export async function purgeExpiredOrphanJobs(daysOverride?: number): Promise<CleanupResult> {
  const startTime = Date.now();
  const retentionDays =
    daysOverride !== undefined && isValidRetentionDays(daysOverride)
      ? daysOverride
      : await getRetentionDays();

  const cutoffDate = retentionCutoff(retentionDays);

  logger.info("[JobCleanup] Starting orphan job retention sweep...", {
    retentionDays,
    cutoffDate: cutoffDate.toISOString(),
  });

  try {
    const candidates = await prisma.jobListing.findMany({
      where: {
        OR: [
          { postedAt: { lt: cutoffDate } },
          { postedAt: null, createdAt: { lt: cutoffDate } },
        ],
        ...NOT_ENGAGED_GUARDS,
      },
      select: { id: true },
    });
    const candidateIds = candidates.map((c) => c.id);

    let purgedCount = 0;
    let skippedProtectedRace = 0;

    for (let i = 0; i < candidateIds.length; i += DELETE_CHUNK_SIZE) {
      const chunk = candidateIds.slice(i, i + DELETE_CHUNK_SIZE);
      try {
        const result = await prisma.jobListing.deleteMany({
          where: { id: { in: chunk }, ...NOT_ENGAGED_GUARDS },
        });
        purgedCount += result.count;
      } catch (error: unknown) {
        if (!isForeignKeyViolation(error)) throw error;
        // Engagement arrived mid-run: retry one by one so only protected rows are skipped.
        for (const id of chunk) {
          try {
            const result = await prisma.jobListing.deleteMany({
              where: { id, ...NOT_ENGAGED_GUARDS },
            });
            if (result.count === 0) skippedProtectedRace++;
            purgedCount += result.count;
          } catch (innerError: unknown) {
            if (!isForeignKeyViolation(innerError)) throw innerError;
            skippedProtectedRace++;
          }
        }
      }
    }

    const taskResult = await prisma.scrapeTask.deleteMany({
      where: {
        status: { in: ["COMPLETED", "FAILED"] },
        updatedAt: { lt: cutoffDate },
      },
    });

    const durationMs = Date.now() - startTime;
    logger.info("[JobCleanup] Successfully purged orphan jobs", {
      purgedCount,
      purgedTaskCount: taskResult.count,
      skippedProtectedRace,
      retentionDays,
      cutoffDate: cutoffDate.toISOString(),
      durationMs,
    });

    return {
      purgedCount,
      purgedTaskCount: taskResult.count,
      skippedProtectedRace,
      retentionDays,
      cutoffDate,
      durationMs,
    };
  } catch (error: unknown) {
    const errMsg = error instanceof Error ? error.message : String(error);
    logger.error("[JobCleanup] Failed to execute orphan job retention sweep", {
      error: errMsg,
      retentionDays,
      cutoffDate: cutoffDate.toISOString(),
    });
    throw error;
  }
}

/**
 * True for an FK/RESTRICT violation. With the `@prisma/adapter-pg` driver adapter the database
 * error surfaces as a `DriverAdapterError` carrying the Postgres SQLSTATE in `cause.originalCode`
 * (23001 restrict_violation / 23503 foreign_key_violation), not as Prisma `P2003`; both are handled.
 */
function isForeignKeyViolation(error: unknown): boolean {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2003"
  ) {
    return true;
  }
  const cause = (error as { cause?: { originalCode?: unknown } } | null)?.cause;
  return cause?.originalCode === "23001" || cause?.originalCode === "23503";
}
