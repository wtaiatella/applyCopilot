import { RETENTION_MAX_DAYS, RETENTION_MIN_DAYS } from "./effective-date";

export const DEFAULT_LISTING_AGE_DAYS = 15;

/**
 * Parses the `days` query param of GET /api/jobs.
 * `all` (case-insensitive) -> null (no age cutoff); integer -> clamped to 1-365;
 * missing/garbage -> 15.
 */
export function parseDays(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return DEFAULT_LISTING_AGE_DAYS;
  const value = raw.trim().toLowerCase();
  if (value === "all") return null;
  if (!/^[+-]?\d+$/.test(value)) return DEFAULT_LISTING_AGE_DAYS;
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return DEFAULT_LISTING_AGE_DAYS;
  return Math.min(RETENTION_MAX_DAYS, Math.max(RETENTION_MIN_DAYS, n));
}
