/**
 * Listing date formatter (APC-53, D-11). Pure, fixed en-US style output
 * ("Dec 3, 2026") using UTC getters. Deliberately avoids Intl / toLocaleDateString
 * to prevent SSR/CSR hydration mismatches and timezone/locale differences.
 */
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** Returns `Mon D, YYYY` (UTC), or null for null/invalid input. */
export function formatListingDate(
  value: Date | string | null | undefined,
): string | null {
  if (value === null || value === undefined) return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}
