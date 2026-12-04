/**
 * @jest-environment node
 */
import "dotenv/config";
import { GET as getJobsHandler } from "@/app/api/jobs/route";
import { prisma, pool } from "@/lib/db/prisma";
import { auth } from "@/lib/auth/auth";
import { getJobsWithSimilarity } from "@/lib/db/job-query";
import { EMBEDDING_DIMENSION } from "@/lib/ai/vector-service";
import { effectiveDateOf } from "@/lib/jobs/effective-date";
import { safeCleanup } from "./helpers/test-fixtures";
import { assertSafeTestDb } from "./helpers/assert-safe-test-db";

jest.mock("@/lib/auth/auth", () => ({
  auth: jest.fn(),
}));

// Pass-through wrapper over the real Stage-1 query that can restrict the returned rows to this
// suite's fixtures (the shared dev DB holds real listings). The SQL itself always runs for real.
const stage1Restriction: { ids: string[] | null } = { ids: null };
jest.mock("@/lib/db/job-query", () => {
  const actual = jest.requireActual("@/lib/db/job-query");
  return {
    ...actual,
    getJobsWithSimilarity: async (...args: unknown[]) => {
      const rows = await actual.getJobsWithSimilarity(...args);
      return stage1Restriction.ids
        ? rows.filter((r: { id: string }) =>
            stage1Restriction.ids!.includes(r.id),
          )
        : rows;
    },
  };
});

const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY_MS);

function makeVector(bias: number): string {
  const vec = new Array(EMBEDDING_DIMENSION).fill(0.1);
  vec[0] = bias;
  return `[${vec.join(",")}]`;
}

interface ApiJob {
  id: string;
  title: string;
  matchScore: number | null;
  postedAt: string | null;
  createdAt: string;
}

describe("GET /api/jobs — effective-date window, cap and ordering (APC-53 Phase 4)", () => {
  const mockAuth = auth as unknown as jest.Mock;
  const testEmail = `jobs-api-effdate-${Date.now()}@example.com`;
  let userId: string;
  let profileId: string;
  const ids: Record<string, string> = {};
  const createdJobIds: string[] = [];

  const jobFacts = {
    mustHave: [] as string[],
    niceToHave: [] as string[],
    softSkills: [] as string[],
    seniority: "mid",
    yearsExperienceMin: null,
    employmentType: "permanent",
    workMode: null,
    isWorldwide: null,
    requiresUsWorkAuth: null,
    providesRelocationVisa: null,
    location: null,
    salaryMin: null,
    salaryMax: null,
    currency: null,
  };

  async function seedJob(
    key: string,
    opts: { postedAt: Date | null; createdAt: Date },
  ): Promise<void> {
    const job = await prisma.jobListing.create({
      data: {
        portalId: "test-portal-effdate",
        externalJobId: `effdate-${key}-${Date.now()}-${Math.random()}`,
        title: `effdate-${key}`,
        company: "Test Co",
        url: `https://example.com/effdate-${key}`,
        isFullDescriptionFetched: true,
        classificationStatus: "COMPLETED",
        postedAt: opts.postedAt,
        createdAt: opts.createdAt,
      },
    });
    ids[key] = job.id;
    createdJobIds.push(job.id);
    await prisma.$executeRawUnsafe(
      `UPDATE "JobListing" SET embedding = $1::vector, "jobFacts" = $2::jsonb WHERE id = $3`,
      makeVector(0.9),
      JSON.stringify(jobFacts),
      job.id,
    );
  }

  beforeAll(async () => {
    assertSafeTestDb();
    const user = await prisma.user.create({
      data: {
        email: testEmail,
        password: "hashedpassword123",
        profile: { create: { firstName: "Eff", lastName: "Date" } },
      },
    });
    userId = user.id;
    profileId = (
      await prisma.userProfile.findUniqueOrThrow({ where: { userId } })
    ).id;

    // Ranked-path profile: embedding + profileFacts (identical to fixtures' embedding).
    await prisma.$executeRawUnsafe(
      `UPDATE "UserProfile" SET embedding = $1::vector, "profileFacts" = $2::jsonb WHERE id = $3`,
      makeVector(0.9),
      JSON.stringify({
        skills: [],
        softSkills: [],
        seniority: "mid",
        totalYearsExperience: 4,
        domains: [],
      }),
      profileId,
    );

    await seedJob("undated10", { postedAt: null, createdAt: daysAgo(10) });
    await seedJob("dated3", { postedAt: daysAgo(3), createdAt: daysAgo(1) });
    // Equal score (identical facts + embedding): ordering must fall to effective date.
    await seedJob("tieNewer", { postedAt: daysAgo(2), createdAt: daysAgo(40) });
    await seedJob("tieOlder", { postedAt: daysAgo(5), createdAt: daysAgo(1) });
    await seedJob("ancient", { postedAt: daysAgo(400), createdAt: daysAgo(1) });
  });

  afterAll(async () => {
    await safeCleanup(
      "jobs-api.effective-date afterAll jobListing",
      async () => {
        await prisma.jobListing.deleteMany({
          where: { id: { in: createdJobIds } },
        });
      },
    );
    await safeCleanup("jobs-api.effective-date afterAll user", async () => {
      await prisma.user.delete({ where: { id: userId } });
    });
    await pool.end();
  });

  beforeEach(() => {
    mockAuth.mockResolvedValue({
      user: { id: userId, email: testEmail, role: "USER" },
      expires: "any",
    });
    stage1Restriction.ids = createdJobIds;
  });

  afterEach(() => {
    stage1Restriction.ids = null;
  });

  async function fetchTitles(query: string): Promise<string[]> {
    const res = await getJobsHandler(
      new Request(`http://localhost:3100/api/jobs?limit=100&${query}`),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as ApiJob[];
    return body
      .filter((j) => createdJobIds.includes(j.id))
      .map((j) => j.title.replace("effdate-", ""));
  }

  it("Last 7 days excludes an undated job ingested 10 days ago (AC-8)", async () => {
    const titles = await fetchTitles("days=7");
    expect(titles).not.toContain("undated10");
    expect(titles).toEqual(
      expect.arrayContaining(["dated3", "tieNewer", "tieOlder"]),
    );
    // Ranked bound is by effective date: tieNewer was created 40 days ago but posted 2 days ago.
    expect(titles).not.toContain("ancient");
  });

  // The pool is the NEWEST 300 in the window (T041), and the shared dev DB holds real listings,
  // so a fixture's membership is decided by its rank under (effective date DESC, id ASC).
  async function expectedInPool(key: string, days: number | null) {
    const [{ rank }] = await prisma.$queryRawUnsafe<{ rank: number }[]>(
      `SELECT COUNT(*)::int AS rank FROM "JobListing" j, "JobListing" f
       WHERE f.id = $1 AND j."classificationStatus" = 'COMPLETED'
         AND ($2::int IS NULL OR COALESCE(j."postedAt", j."createdAt") >= NOW() - $2::int * INTERVAL '1 day')
         AND (COALESCE(j."postedAt", j."createdAt") > COALESCE(f."postedAt", f."createdAt")
           OR (COALESCE(j."postedAt", j."createdAt") = COALESCE(f."postedAt", f."createdAt") AND j.id < f.id))`,
      ids[key],
      days,
    );
    return rank < 300;
  }

  it("Last 15 days includes the undated job ingested 10 days ago when it is in the newest-300 pool (ages by createdAt)", async () => {
    const titles = await fetchTitles("days=15");
    if (await expectedInPool("undated10", 15)) {
      expect(titles).toContain("undated10");
    } else {
      expect(titles).not.toContain("undated10");
    }
    expect(titles).not.toContain("ancient");
  });

  it("days=all applies no cutoff on the ranked path; days=999 is clamped to 365", async () => {
    const all = await fetchTitles("days=all");
    if (await expectedInPool("ancient", null)) {
      expect(all).toContain("ancient");
    } else {
      expect(all).not.toContain("ancient");
    }
    expect(await fetchTitles("days=999")).not.toContain("ancient");
  });

  it("orders equal scores by newer effective date (FR-18)", async () => {
    const titles = await fetchTitles("days=all");
    const order = titles.filter((t) => t.startsWith("tie"));
    expect(order).toEqual(["tieNewer", "tieOlder"]);
    expect(titles.indexOf("dated3")).toBeGreaterThan(
      titles.indexOf("tieNewer"),
    );
  });

  it("days=all returns at most 300 rows from Stage 1 on both ranked and fallback paths (AC-7)", async () => {
    stage1Restriction.ids = null;
    const embedding = JSON.parse(makeVector(0.9)) as number[];
    const ranked = await getJobsWithSimilarity(embedding, null, 300);
    const fallback = await getJobsWithSimilarity(null, null, 300);
    // Independent SQL oracle: with no cutoff every COMPLETED listing is eligible.
    const [{ n }] = await prisma.$queryRawUnsafe<{ n: number }[]>(
      `SELECT COUNT(*)::int AS n FROM "JobListing" WHERE "classificationStatus" = 'COMPLETED'`,
    );
    const expected = Math.min(300, n);
    expect(ranked).toHaveLength(expected);
    expect(fallback).toHaveLength(expected);
    // No cutoff: the 400-day-old fixture ranks identically (similarity 100) so it is eligible
    // on the ranked path; on the fallback path eligibility depends on being in the newest 300.
    // Ranked pool is now the newest 300 by effective date, so membership follows the same rank
    // rule as the fallback path.
    const rankedIds = ranked.map((r) => r.id);
    if (await expectedInPool("ancient", null)) {
      expect(rankedIds).toContain(ids.ancient);
    } else {
      expect(rankedIds).not.toContain(ids.ancient);
    }

    // Route-level cap: the page is clamped to the 1-100 limit, independent of the 300 pool.
    const res = await getJobsHandler(
      new Request("http://localhost:3100/api/jobs?days=all&limit=500"),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).length).toBeLessThanOrEqual(100);
  });

  it("fallback pool is the newest 300 by effective date, undated jobs aging by createdAt (FR-18)", async () => {
    stage1Restriction.ids = null;
    const fallback = await getJobsWithSimilarity(null, null, 300);
    expect(fallback.length).toBeLessThanOrEqual(300);

    // Returned in effective-date DESC order.
    for (let i = 1; i < fallback.length; i++) {
      expect(effectiveDateOf(fallback[i - 1]).getTime()).toBeGreaterThanOrEqual(
        effectiveDateOf(fallback[i]).getTime(),
      );
    }

    // Independent oracle: the 300th-newest effective date over all COMPLETED listings.
    const oracle = await prisma.$queryRawUnsafe<{ eff: Date }[]>(
      `SELECT COALESCE("postedAt","createdAt") AS eff
       FROM "JobListing" WHERE "classificationStatus" = 'COMPLETED'
       ORDER BY eff DESC LIMIT 300`,
    );
    expect(fallback).toHaveLength(oracle.length);
    if (oracle.length > 0) {
      expect(effectiveDateOf(fallback[fallback.length - 1]).getTime()).toBe(
        oracle[oracle.length - 1].eff.getTime(),
      );
    }

    // A pool of 1 is the single newest listing by effective date, never a stale undated one.
    const [newest] = await getJobsWithSimilarity(null, null, 1);
    expect(effectiveDateOf(newest).getTime()).toBe(oracle[0].eff.getTime());

    // With a 7-day cutoff the old undated fixture never enters the pool.
    const week = await getJobsWithSimilarity(null, 7, 300);
    expect(week.map((r) => r.id)).not.toContain(ids.undated10);
  });
});
