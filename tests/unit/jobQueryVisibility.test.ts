/**
 * Unit tests for Stage-1 visibility filtering in getJobsWithSimilarity (APC-55 T009/T011).
 * Mocks prisma.$queryRawUnsafe to assert SQL clauses, positional parameters, and null-profileId short-circuit.
 */
import { EMBEDDING_DIMENSION } from "@/lib/ai/vector-service";

const mockQueryRawUnsafe = jest.fn();
jest.mock("@/lib/db/prisma", () => ({
  prisma: {
    $queryRawUnsafe: (...args: unknown[]) => mockQueryRawUnsafe(...args),
  },
}));

import { getJobsWithSimilarity } from "@/lib/db/job-query";

const embedding = new Array(EMBEDDING_DIMENSION).fill(0.1);
const PROFILE_ID = "profile-123";

describe("getJobsWithSimilarity visibility filtering (APC-55)", () => {
  beforeEach(() => {
    mockQueryRawUnsafe.mockReset();
    mockQueryRawUnsafe.mockResolvedValue([]);
  });

  describe("visibility = 'active' with profileId", () => {
    it("ranked branch adds NOT EXISTS before ORDER BY / LIMIT with positional params", async () => {
      await getJobsWithSimilarity(embedding, 15, 300, PROFILE_ID, "active");

      expect(mockQueryRawUnsafe).toHaveBeenCalledTimes(1);
      const [sql, ...params] = mockQueryRawUnsafe.mock.calls[0] as [
        string,
        ...unknown[],
      ];

      expect(sql).toContain(
        'NOT EXISTS (SELECT 1 FROM "JobHidden" jh WHERE jh."jobListingId" = "JobListing".id AND jh."profileId" = $3)',
      );
      expect(sql).toContain("LIMIT $4::int");
      expect(sql.indexOf("NOT EXISTS")).toBeLessThan(sql.indexOf("ORDER BY"));
      expect(sql.indexOf("ORDER BY")).toBeLessThan(sql.indexOf("LIMIT $4::int"));
      expect(params).toHaveLength(4);
      expect(params[1]).toBe(15);
      expect(params[2]).toBe(PROFILE_ID);
      expect(params[3]).toBe(300);
    });

    it("fallback branch adds NOT EXISTS before ORDER BY / LIMIT with positional params", async () => {
      await getJobsWithSimilarity(null, 30, 150, PROFILE_ID, "active");

      expect(mockQueryRawUnsafe).toHaveBeenCalledTimes(1);
      const [sql, ...params] = mockQueryRawUnsafe.mock.calls[0] as [
        string,
        ...unknown[],
      ];

      expect(sql).toContain(
        'NOT EXISTS (SELECT 1 FROM "JobHidden" jh WHERE jh."jobListingId" = "JobListing".id AND jh."profileId" = $2)',
      );
      expect(sql).toContain("LIMIT $3::int");
      expect(sql.indexOf("NOT EXISTS")).toBeLessThan(sql.indexOf("ORDER BY"));
      expect(sql.indexOf("ORDER BY")).toBeLessThan(sql.indexOf("LIMIT $3::int"));
      expect(params).toEqual([30, PROFILE_ID, 150]);
    });
  });

  describe("visibility = 'hidden' with profileId", () => {
    it("ranked branch adds EXISTS (not NOT EXISTS) before ORDER BY / LIMIT", async () => {
      await getJobsWithSimilarity(embedding, null, 300, PROFILE_ID, "hidden");

      expect(mockQueryRawUnsafe).toHaveBeenCalledTimes(1);
      const [sql, ...params] = mockQueryRawUnsafe.mock.calls[0] as [
        string,
        ...unknown[],
      ];

      expect(sql).not.toContain("NOT EXISTS");
      expect(sql).toContain(
        'AND EXISTS (SELECT 1 FROM "JobHidden" jh WHERE jh."jobListingId" = "JobListing".id AND jh."profileId" = $3)',
      );
      expect(sql).toContain("LIMIT $4::int");
      expect(sql.indexOf("EXISTS")).toBeLessThan(sql.indexOf("ORDER BY"));
      expect(params).toHaveLength(4);
      expect(params[1]).toBeNull();
      expect(params[2]).toBe(PROFILE_ID);
      expect(params[3]).toBe(300);
    });

    it("fallback branch adds EXISTS (not NOT EXISTS) before ORDER BY / LIMIT", async () => {
      await getJobsWithSimilarity(null, null, 200, PROFILE_ID, "hidden");

      expect(mockQueryRawUnsafe).toHaveBeenCalledTimes(1);
      const [sql, ...params] = mockQueryRawUnsafe.mock.calls[0] as [
        string,
        ...unknown[],
      ];

      expect(sql).not.toContain("NOT EXISTS");
      expect(sql).toContain(
        'AND EXISTS (SELECT 1 FROM "JobHidden" jh WHERE jh."jobListingId" = "JobListing".id AND jh."profileId" = $2)',
      );
      expect(sql).toContain("LIMIT $3::int");
      expect(sql.indexOf("EXISTS")).toBeLessThan(sql.indexOf("ORDER BY"));
      expect(params).toEqual([null, PROFILE_ID, 200]);
    });
  });

  describe("profileId = null handling", () => {
    it("returns [] without querying when visibility = 'hidden' and profileId is null (ranked)", async () => {
      const result = await getJobsWithSimilarity(
        embedding,
        15,
        300,
        null,
        "hidden",
      );

      expect(result).toEqual([]);
      expect(mockQueryRawUnsafe).not.toHaveBeenCalled();
    });

    it("returns [] without querying when visibility = 'hidden' and profileId is null (fallback)", async () => {
      const result = await getJobsWithSimilarity(null, 15, 300, null, "hidden");

      expect(result).toEqual([]);
      expect(mockQueryRawUnsafe).not.toHaveBeenCalled();
    });

    it("omits JobHidden clause when visibility = 'active' and profileId is null", async () => {
      await getJobsWithSimilarity(embedding, 15, 300, null, "active");
      await getJobsWithSimilarity(null, 15, 300, null, "active");

      const [rankedSql, ...rankedParams] = mockQueryRawUnsafe.mock.calls[0];
      const [fallbackSql, ...fallbackParams] = mockQueryRawUnsafe.mock.calls[1];

      expect(rankedSql).not.toContain("JobHidden");
      expect(rankedSql).toContain("LIMIT $3::int");
      expect(rankedParams).toHaveLength(3);

      expect(fallbackSql).not.toContain("JobHidden");
      expect(fallbackSql).toContain("LIMIT $2::int");
      expect(fallbackParams).toEqual([15, 300]);
    });
  });
});
