/**
 * Deterministic proof of the Stage-1 poolSize clamp (APC-53 T048) — no DB involved.
 * Asserts the bound LIMIT parameter handed to prisma.$queryRawUnsafe.
 */
import { EMBEDDING_DIMENSION } from "@/lib/ai/vector-service";

const mockQueryRawUnsafe = jest.fn();
jest.mock("@/lib/db/prisma", () => ({
  prisma: {
    $queryRawUnsafe: (...args: unknown[]) => mockQueryRawUnsafe(...args),
  },
}));

import { getJobsWithSimilarity, STAGE1_POOL_SIZE } from "@/lib/db/job-query";

const embedding = new Array(EMBEDDING_DIMENSION).fill(0.1);

// [label, poolSize, expected bound LIMIT]
const CASES: Array<[string, number, number]> = [
  ["1000", 1000, 300],
  ["301", 301, 300],
  ["300", 300, 300],
  ["1.7", 1.7, 1],
  ["0", 0, 1],
  ["-5", -5, 1],
  ["NaN", NaN, 300],
  ["Infinity", Infinity, 300],
];

describe("getJobsWithSimilarity poolSize clamp", () => {
  beforeEach(() => {
    mockQueryRawUnsafe.mockReset();
    mockQueryRawUnsafe.mockResolvedValue([]);
  });

  it("STAGE1_POOL_SIZE is 300", () => {
    expect(STAGE1_POOL_SIZE).toBe(300);
  });

  describe.each(CASES)("poolSize %s", (_label, input, expected) => {
    it(`ranked branch binds LIMIT $3 = ${expected}`, async () => {
      await getJobsWithSimilarity(embedding, 15, input);
      const [sql, ...params] = mockQueryRawUnsafe.mock.calls[0];
      expect(sql).toContain("LIMIT $3::int");
      expect(params[2]).toBe(expected);
    });

    it(`fallback branch binds LIMIT $2 = ${expected}`, async () => {
      await getJobsWithSimilarity(null, 15, input);
      const [sql, ...params] = mockQueryRawUnsafe.mock.calls[0];
      expect(sql).toContain("LIMIT $2::int");
      expect(params[1]).toBe(expected);
    });
  });

  it("uses 300 when poolSize is omitted (both branches)", async () => {
    await getJobsWithSimilarity(embedding, 15);
    await getJobsWithSimilarity(null, 15);
    expect(mockQueryRawUnsafe.mock.calls[0][3]).toBe(300);
    expect(mockQueryRawUnsafe.mock.calls[1][2]).toBe(300);
  });
});
