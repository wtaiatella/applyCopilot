const TRACKING_QUERY_PARAMS = new Set(["ref", "fbclid", "gclid"]);

/**
 * Validates and canonicalizes an HTTP(S) job posting URL for deduplication.
 * Returns null if the input is empty, malformed, or uses a non-HTTP(S) scheme.
 */
export function canonicalizeJobUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }

  if (!parsed.hostname) {
    return null;
  }

  const filteredParams: Array<[string, string]> = [];
  for (const [key, value] of parsed.searchParams.entries()) {
    const lowerKey = key.toLowerCase();
    if (lowerKey.startsWith("utm_") || TRACKING_QUERY_PARAMS.has(lowerKey)) {
      continue;
    }
    filteredParams.push([key, value]);
  }

  filteredParams.sort((a, b) => {
    if (a[0] !== b[0]) {
      return a[0] < b[0] ? -1 : 1;
    }
    if (a[1] !== b[1]) {
      return a[1] < b[1] ? -1 : 1;
    }
    return 0;
  });

  const sortedSearch = new URLSearchParams(filteredParams).toString();
  const normalizedPath = parsed.pathname.replace(/\/+$/, "");

  return `${parsed.protocol}//${parsed.host}${normalizedPath}${sortedSearch ? `?${sortedSearch}` : ""}`;
}
