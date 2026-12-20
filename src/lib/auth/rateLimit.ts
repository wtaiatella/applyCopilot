export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAt: number;
}

interface RateLimitEntry {
  timestamps: number[];
  windowMs: number;
}

export const MAX_TRACKED_KEYS = 10_000;
const requestWindows = new Map<string, RateLimitEntry>();

function pruneStaleKeys(nowMs: number): void {
  for (const [key, entry] of requestWindows.entries()) {
    const cutoffMs = nowMs - entry.windowMs;
    const active = entry.timestamps.filter((ts) => ts > cutoffMs);
    if (active.length === 0) {
      requestWindows.delete(key);
    } else if (active.length !== entry.timestamps.length) {
      requestWindows.set(key, { timestamps: active, windowMs: entry.windowMs });
    }
  }
}

/**
 * In-memory sliding-window rate limiter for single-instance Next.js routes.
 */
export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  nowMs: number = Date.now(),
): RateLimitResult {
  if (!Number.isFinite(limit) || limit <= 0) {
    return {
      allowed: false,
      remaining: 0,
      resetAt: nowMs + Math.max(0, windowMs),
    };
  }

  const windowStart = nowMs - windowMs;
  const existingEntry = requestWindows.get(key);
  const existing = existingEntry?.timestamps ?? [];
  const active = existing.filter((ts) => ts > windowStart);

  if (active.length >= limit) {
    requestWindows.set(key, { timestamps: active, windowMs });
    return {
      allowed: false,
      remaining: 0,
      resetAt: active[0] + windowMs,
    };
  }

  if (!existingEntry && requestWindows.size >= MAX_TRACKED_KEYS) {
    pruneStaleKeys(nowMs);
    while (requestWindows.size >= MAX_TRACKED_KEYS) {
      const oldestKey = requestWindows.keys().next().value;
      if (oldestKey === undefined) break;
      requestWindows.delete(oldestKey);
    }
  }

  active.push(nowMs);
  requestWindows.set(key, { timestamps: active, windowMs });

  return {
    allowed: true,
    remaining: Math.max(0, limit - active.length),
    resetAt: nowMs + windowMs,
  };
}

/**
 * Clears all tracked rate-limit windows (for deterministic tests).
 */
export function resetRateLimiter(): void {
  requestWindows.clear();
}
