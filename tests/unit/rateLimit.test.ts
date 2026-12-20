/**
 * @jest-environment node
 */
import {
  checkRateLimit,
  MAX_TRACKED_KEYS,
  resetRateLimiter,
} from "@/lib/auth/rateLimit";

describe("rateLimit", () => {
  beforeEach(() => {
    resetRateLimiter();
  });

  it("enforces sliding-window limits and resets after windowMs", () => {
    const t0 = 1_000_000;
    const r1 = checkRateLimit("user:1", 2, 1_000, t0);
    const r2 = checkRateLimit("user:1", 2, 1_000, t0 + 200);
    const r3 = checkRateLimit("user:1", 2, 1_000, t0 + 400);

    expect(r1).toEqual({ allowed: true, remaining: 1, resetAt: t0 + 1_000 });
    expect(r2).toEqual({ allowed: true, remaining: 0, resetAt: t0 + 1_200 });
    expect(r3).toEqual({ allowed: false, remaining: 0, resetAt: t0 + 1_000 });

    // Once t0 expires, another request is allowed
    const r4 = checkRateLimit("user:1", 2, 1_000, t0 + 1_001);
    expect(r4.allowed).toBe(true);
    expect(r4.remaining).toBe(0);
  });

  it("denies immediately when limit <= 0", () => {
    const now = 5_000;
    expect(checkRateLimit("user:zero", 0, 1_000, now)).toEqual({
      allowed: false,
      remaining: 0,
      resetAt: 6_000,
    });
    expect(checkRateLimit("user:neg", -5, 1_000, now)).toEqual({
      allowed: false,
      remaining: 0,
      resetAt: 6_000,
    });
  });

  it("tracks per-key windowMs so short-window pruning does not evict active long-window keys", () => {
    const t0 = 10_000;
    // Long-window key (60s) with limit 1
    expect(checkRateLimit("long:key", 1, 60_000, t0).allowed).toBe(true);

    // Fill map up to MAX_TRACKED_KEYS - 1 with short-window (1s) keys at t0 + 5_000
    for (let i = 0; i < MAX_TRACKED_KEYS - 1; i++) {
      checkRateLimit(`short:${i}`, 5, 1_000, t0 + 5_000);
    }

    // At t0 + 10_000, short keys are stale (1s window), but long:key is still within 60s!
    // Inserting a new key triggers pruneStaleKeys(t0 + 10_000).
    expect(checkRateLimit("new:key", 5, 1_000, t0 + 10_000).allowed).toBe(true);

    // long:key must still be tracked and rate-limited
    expect(checkRateLimit("long:key", 1, 60_000, t0 + 10_000).allowed).toBe(
      false,
    );
  });

  it("evicts oldest key when MAX_TRACKED_KEYS active keys are exceeded", () => {
    const t0 = 100_000;
    for (let i = 0; i < MAX_TRACKED_KEYS; i++) {
      const res = checkRateLimit(`active:${i}`, 1, 60_000, t0);
      expect(res.allowed).toBe(true);
    }

    // Adding one more active key within the same window must evict active:0
    expect(checkRateLimit("active:overflow", 1, 60_000, t0 + 10).allowed).toBe(
      true,
    );

    // active:0 was evicted, so its window is fresh again
    expect(checkRateLimit("active:0", 1, 60_000, t0 + 20).allowed).toBe(true);
    // active:1 was NOT evicted, wait—when active:0 was re-inserted, active:1 was evicted!
    // active:2 is still tracked and blocked
    expect(checkRateLimit("active:2", 1, 60_000, t0 + 20).allowed).toBe(false);
  });
});
