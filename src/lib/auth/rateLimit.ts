export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAt: number;
}

const MAX_TRACKED_KEYS = 10_000;
const requestWindows = new Map<string, number[]>();

function pruneStaleKeys(cutoffMs: number): void {
  for (const [key, timestamps] of requestWindows.entries()) {
    const active = timestamps.filter((ts) => ts > cutoffMs);
    if (active.length === 0) {
      requestWindows.delete(key);
    } else if (active.length !== timestamps.length) {
      requestWindows.set(key, active);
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
  const windowStart = nowMs - windowMs;

  if (requestWindows.size > MAX_TRACKED_KEYS) {
    pruneStaleKeys(windowStart);
  }

  const existing = requestWindows.get(key) ?? [];
  const active = existing.filter((ts) => ts > windowStart);

  if (active.length >= limit) {
    requestWindows.set(key, active);
    return {
      allowed: false,
      remaining: 0,
      resetAt: active[0] + windowMs,
    };
  }

  active.push(nowMs);
  requestWindows.set(key, active);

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
