/**
 * @jest-environment node
 */

jest.mock("@/lib/db/prisma", () => ({
  prisma: {
    systemConfig: {
      findUnique: jest.fn(),
    },
    jobListing: {
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn(),
  },
}));

jest.mock("@/lib/logging/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock("@/services/jobClassificationService", () => ({
  classifyJobListing: jest.fn().mockResolvedValue({
    jobFacts: {
      mustHave: ["React"],
      niceToHave: [],
      softSkills: [],
      seniority: "senior",
      yearsExperienceMin: 3,
      employmentType: "permanent",
      workMode: "remote",
      isWorldwide: null,
      requiresUsWorkAuth: null,
      providesRelocationVisa: null,
      location: null,
      salaryMin: null,
      salaryMax: null,
      currency: null,
    },
  }),
  canonicalizeJobFacts: jest.fn((facts) => Promise.resolve(facts)),
}));

jest.mock("@/lib/ai/vector-service", () => ({
  generateEmbedding: jest.fn().mockResolvedValue([0.1, 0.2, 0.3]),
}));

import { prisma } from "@/lib/db/prisma";
import { runClassificationWorker } from "@/lib/workers/classification-worker";

const mockFindMany = prisma.$queryRaw as jest.Mock;
const sqlOf = (call: unknown[]) => (call[0] as string[]).join("?");
const ORDER_BY =
  'ORDER BY COALESCE("postedAt", "createdAt") DESC, "createdAt" DESC, "id" ASC';
const mockSystemConfigFindUnique = prisma.systemConfig.findUnique as jest.Mock;

describe("ClassificationWorker Queue Priority & Continuous Drain (APC-24 / APC-39 US-1)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSystemConfigFindUnique.mockResolvedValue(null);
  });

  it("fetches pending jobs ordered by effective date (COALESCE(postedAt, createdAt)) descending", async () => {
    mockFindMany.mockResolvedValue([]);

    await runClassificationWorker();

    expect(mockFindMany).toHaveBeenCalledTimes(1);
    const sql = sqlOf(mockFindMany.mock.calls[0]);
    expect(sql).toContain('"isFullDescriptionFetched" = true');
    expect(sql).toContain(`"classificationStatus" = 'PENDING'`);
    expect(sql).toContain(ORDER_BY);
  });

  it("prioritizes newly created jobs before older jobs across multiple continuous drain batches", async () => {
    const jobNew = {
      id: "job-new",
      title: "New Job",
      company: "Beta",
      fullDescription: "New job description",
      classificationAttempts: 0,
      createdAt: new Date("2026-10-27T10:00:00Z"),
    };
    const jobOld = {
      id: "job-old",
      title: "Old Job",
      company: "Acme",
      fullDescription: "Old job description",
      classificationAttempts: 0,
      createdAt: new Date("2026-10-01T10:00:00Z"),
    };

    mockFindMany
      .mockResolvedValueOnce([jobNew])
      .mockResolvedValueOnce([jobOld])
      .mockResolvedValueOnce([]);

    const result = await runClassificationWorker();

    expect(mockFindMany).toHaveBeenCalledTimes(3);
    expect(sqlOf(mockFindMany.mock.calls[0])).toContain(ORDER_BY);
    expect(sqlOf(mockFindMany.mock.calls[1])).toContain(ORDER_BY);
    expect(result.processed).toBe(2);
    expect(result.skippedBlocked).toBe(false);
  });
});
