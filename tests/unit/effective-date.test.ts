import {
  RETENTION_MAX_DAYS,
  RETENTION_MIN_DAYS,
  compareByEffectiveDateDesc,
  effectiveDateOf,
  isExpiredByPublication,
  normalizePostedAt,
  retentionCutoff,
} from "@/lib/jobs/effective-date";

const NOW = new Date("2026-12-03T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe("effective-date helpers", () => {
  it("exposes retention bounds", () => {
    expect(RETENTION_MIN_DAYS).toBe(1);
    expect(RETENTION_MAX_DAYS).toBe(365);
  });

  describe("normalizePostedAt", () => {
    it("returns null for null/undefined/invalid dates", () => {
      expect(normalizePostedAt(null, NOW)).toBeNull();
      expect(normalizePostedAt(undefined, NOW)).toBeNull();
      expect(normalizePostedAt(new Date("garbage"), NOW)).toBeNull();
      expect(normalizePostedAt("not a date", NOW)).toBeNull();
    });

    it("keeps a date +23h in the future", () => {
      const d = new Date(NOW.getTime() + 23 * HOUR);
      expect(normalizePostedAt(d, NOW)).toEqual(d);
    });

    it("keeps a date exactly +24h in the future and nulls +24h+1ms", () => {
      const exact = new Date(NOW.getTime() + 24 * HOUR);
      expect(normalizePostedAt(exact, NOW)).toEqual(exact);
      expect(normalizePostedAt(new Date(NOW.getTime() + 24 * HOUR + 1), NOW)).toBeNull();
    });

    it("accepts ISO strings and rejects the empty string", () => {
      const iso = new Date(NOW.getTime() - 3 * DAY).toISOString();
      expect(normalizePostedAt(iso, NOW)).toEqual(new Date(iso));
      expect(normalizePostedAt("", NOW)).toBeNull();
      expect(
        normalizePostedAt(new Date(NOW.getTime() + 25 * HOUR).toISOString(), NOW),
      ).toBeNull();
    });

    it("returns null for a date +25h in the future", () => {
      expect(normalizePostedAt(new Date(NOW.getTime() + 25 * HOUR), NOW)).toBeNull();
    });

    it("keeps past dates", () => {
      const d = new Date(NOW.getTime() - 10 * DAY);
      expect(normalizePostedAt(d, NOW)).toEqual(d);
    });
  });

  describe("retention boundary", () => {
    const cutoff = retentionCutoff(45, NOW);

    it("computes the cutoff", () => {
      expect(cutoff.getTime()).toBe(NOW.getTime() - 45 * DAY);
    });

    it("45 days old is not expired (strict <), 46 days is", () => {
      expect(isExpiredByPublication(new Date(NOW.getTime() - 45 * DAY), cutoff)).toBe(false);
      expect(isExpiredByPublication(new Date(NOW.getTime() - 46 * DAY), cutoff)).toBe(true);
    });
  });

  describe("effective date and ordering", () => {
    const createdAt = new Date("2026-11-01T00:00:00Z");

    it("falls back to createdAt when postedAt is null", () => {
      expect(effectiveDateOf({ postedAt: null, createdAt })).toEqual(createdAt);
      expect(effectiveDateOf({ createdAt })).toEqual(createdAt);
    });

    it("prefers postedAt", () => {
      const postedAt = new Date("2026-10-01T00:00:00Z");
      expect(effectiveDateOf({ postedAt, createdAt })).toEqual(postedAt);
    });

    it("sorts newest effective date first, undated by createdAt", () => {
      const a = { postedAt: new Date("2026-10-01T00:00:00Z"), createdAt };
      const b = { postedAt: null, createdAt: new Date("2026-11-15T00:00:00Z") };
      const c = { postedAt: new Date("2026-11-20T00:00:00Z"), createdAt };
      expect([a, b, c].sort(compareByEffectiveDateDesc)).toEqual([c, b, a]);
    });
  });
});
