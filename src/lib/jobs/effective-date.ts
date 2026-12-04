/**
 * Shared "effective date" rules for job listings (APC-53).
 * effectiveDate = postedAt ?? createdAt. Pure helpers, no I/O.
 */

export const RETENTION_MIN_DAYS = 1;
export const RETENTION_MAX_DAYS = 365;

const DAY_MS = 24 * 60 * 60 * 1000;
const FUTURE_TOLERANCE_MS = 24 * 60 * 60 * 1000;

/**
 * Normalizes an untrusted portal publication date.
 * Returns null for missing/invalid dates and for dates more than 24h in the future.
 */
export function normalizePostedAt(
  d: Date | string | number | null | undefined,
  now: Date = new Date(),
): Date | null {
  if (d === null || d === undefined || d === "") return null;
  const date = d instanceof Date ? d : new Date(d);
  const time = date.getTime();
  if (Number.isNaN(time)) return null;
  if (time > now.getTime() + FUTURE_TOLERANCE_MS) return null;
  return date;
}

/** Cutoff instant: listings published strictly before it are expired. */
export function retentionCutoff(days: number, now: Date = new Date()): Date {
  return new Date(now.getTime() - days * DAY_MS);
}

/** Strict `<` comparison, shared by intake and cleanup. */
export function isExpiredByPublication(postedAt: Date, cutoff: Date): boolean {
  return postedAt.getTime() < cutoff.getTime();
}

export function effectiveDateOf(job: {
  postedAt?: Date | null;
  createdAt: Date;
}): Date {
  return job.postedAt ?? job.createdAt;
}

/** Comparator: newest effective date first. */
export function compareByEffectiveDateDesc(
  a: { postedAt?: Date | null; createdAt: Date },
  b: { postedAt?: Date | null; createdAt: Date },
): number {
  return effectiveDateOf(b).getTime() - effectiveDateOf(a).getTime();
}
