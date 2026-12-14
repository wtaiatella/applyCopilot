/**
 * @jest-environment node
 */
import "dotenv/config";
import { GET as getJobsHandler } from "@/app/api/jobs/route";
import { PUT as putJobHiddenHandler } from "@/app/api/jobs/[id]/hidden/route";
import { prisma, pool } from "@/lib/db/prisma";
import { auth } from "@/lib/auth/auth";
import { getJobsWithSimilarity, STAGE1_POOL_SIZE } from "@/lib/db/job-query";
import { EMBEDDING_DIMENSION } from "@/lib/ai/vector-service";
import { safeCleanup } from "./helpers/test-fixtures";
import { assertSafeTestDb } from "./helpers/assert-safe-test-db";

jest.mock("@/lib/auth/auth", () => ({ auth: jest.fn() }));

const DAY_MS = 24 * 60 * 60 * 1000;
const daysAhead = (n: number) => new Date(Date.now() + n * DAY_MS);
const daysAgo = (n: number) => new Date(Date.now() - n * DAY_MS);

function makeVector(bias: number): string {
  const vec = new Array(EMBEDDING_DIMENSION).fill(0.1);
  vec[0] = bias;
  return `[${vec.join(",")}]`;
}

interface ApiJob {
  id: string;
  title: string;
  hidden: boolean;
  matchScore: number | null;
}

describe("GET /api/jobs — visibility filtering & pre-300-cap exclusion (APC-55 Phase 3)", () => {
  const mockAuth = auth as unknown as jest.Mock;
  const runId = Date.now();
  const emailA = `jobs-vis-a-${runId}@example.com`;
  const emailB = `jobs-vis-b-${runId}@example.com`;
  const portalId = `test-portal-vis-${runId}`;

  let userAId: string;
  let profileAId: string;
  let userBId: string;
  let profileBId: string;

  const hiddenJobIds: string[] = [];
  let oldestActiveJobId: string;
  const createdJobIds: string[] = [];

  const baseFacts = {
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

  beforeAll(async () => {
    assertSafeTestDb();

    const [userA, userB] = await Promise.all([
      prisma.user.create({
        data: {
          email: emailA,
          password: "hashedpassword123",
          profile: { create: { firstName: "Vis", lastName: "UserA" } },
        },
      }),
      prisma.user.create({
        data: {
          email: emailB,
          password: "hashedpassword123",
          profile: { create: { firstName: "Vis", lastName: "UserB" } },
        },
      }),
    ]);

    userAId = userA.id;
    userBId = userB.id;

    profileAId = (
      await prisma.userProfile.findUniqueOrThrow({ where: { userId: userAId } })
    ).id;
    profileBId = (
      await prisma.userProfile.findUniqueOrThrow({ where: { userId: userBId } })
    ).id;

    const profileFactsJson = JSON.stringify({
      skills: [],
      softSkills: [],
      seniority: "mid",
      totalYearsExperience: 4,
      domains: [],
    });
    const vecStr = makeVector(0.9);

    await Promise.all([
      prisma.$executeRawUnsafe(
        `UPDATE "UserProfile" SET embedding = $1::vector, "profileFacts" = $2::jsonb WHERE id = $3`,
        vecStr,
        profileFactsJson,
        profileAId,
      ),
      prisma.$executeRawUnsafe(
        `UPDATE "UserProfile" SET embedding = $1::vector, "profileFacts" = $2::jsonb WHERE id = $3`,
        vecStr,
        profileFactsJson,
        profileBId,
      ),
    ]);

    // Seed 305 COMPLETED listings with strictly decreasing postedAt:
    // - 0..4 (newest 5): hidden for User A
    // - 5..304 (next 300): active for User A; #304 (oldestActive) has no missing skills so it
    //   scores highest in Stage 2, proving it entered the 300-slot Stage-1 pool.
    const totalJobs = 305;
    const jobInputs = Array.from({ length: totalJobs }, (_, idx) => ({
      portalId,
      externalJobId: `vis-${runId}-${idx}`,
      title: `vis-job-${idx}`,
      company: "Visibility Test Co",
      url: `https://example.com/vis-${runId}-${idx}`,
      isFullDescriptionFetched: true,
      classificationStatus: "COMPLETED" as const,
      postedAt: daysAhead(400 - idx),
    }));

    await prisma.jobListing.createMany({ data: jobInputs });

    const seededJobs = await prisma.jobListing.findMany({
      where: { portalId },
      orderBy: { postedAt: "desc" },
      select: { id: true, title: true },
    });

    for (const row of seededJobs) {
      createdJobIds.push(row.id);
    }

    const hiddenSlice = seededJobs.slice(0, 5);
    for (const row of hiddenSlice) {
      hiddenJobIds.push(row.id);
    }
    oldestActiveJobId = seededJobs[totalJobs - 1].id;

    const weakFacts = {
      ...baseFacts,
      mustHave: ["apc55-missing-skill-a", "apc55-missing-skill-b"],
    };

    // Default all 305 listings to weakFacts + embedding, then give oldestActive + hiddenSlice
    // strong facts (no missing skills) so they would otherwise outrank active-0..298.
    await prisma.$executeRawUnsafe(
      `UPDATE "JobListing" SET embedding = $1::vector, "jobFacts" = $2::jsonb WHERE "portalId" = $3`,
      vecStr,
      JSON.stringify(weakFacts),
      portalId,
    );
    await prisma.$executeRawUnsafe(
      `UPDATE "JobListing" SET "jobFacts" = $1::jsonb WHERE id = ANY($2::text[])`,
      JSON.stringify(baseFacts),
      [oldestActiveJobId, ...hiddenJobIds],
    );

    await prisma.jobHidden.createMany({
      data: hiddenJobIds.map((jobListingId) => ({
        profileId: profileAId,
        jobListingId,
      })),
    });
  });

  afterAll(async () => {
    await safeCleanup("visibility-pool afterAll jobListing", async () => {
      await prisma.jobListing.deleteMany({
        where: { id: { in: createdJobIds } },
      });
    });
    await safeCleanup("visibility-pool afterAll users", async () => {
      await prisma.user.deleteMany({
        where: { id: { in: [userAId, userBId] } },
      });
    });
    await pool.end();
  });

  beforeEach(() => {
    mockAuth.mockResolvedValue({
      user: { id: userAId, email: emailA, role: "USER" },
      expires: "any",
    });
  });

  it("returns 401 when unauthenticated", async () => {
    mockAuth.mockResolvedValueOnce(null);
    const res = await getJobsHandler(
      new Request("http://localhost:3100/api/jobs"),
    );
    expect(res.status).toBe(401);
  });

  it("returns 400 Validation failed for invalid visibility query values", async () => {
    const resInvalid = await getJobsHandler(
      new Request("http://localhost:3100/api/jobs?visibility=archived"),
    );
    expect(resInvalid.status).toBe(400);
    const bodyInvalid = (await resInvalid.json()) as {
      error: string;
      details: Array<{ field: string; message: string }>;
    };
    expect(bodyInvalid.error).toBe("Validation failed");
    expect(bodyInvalid.details[0]?.field).toBe("visibility");

    const resEmpty = await getJobsHandler(
      new Request("http://localhost:3100/api/jobs?visibility="),
    );
    expect(resEmpty.status).toBe(400);
  });

  it("excludes User A's hidden listings BEFORE STAGE1_POOL_SIZE (300) cap in active mode", async () => {
    const embedding = JSON.parse(makeVector(0.9)) as number[];
    const stage1Rows = await getJobsWithSimilarity(
      embedding,
      null,
      STAGE1_POOL_SIZE,
      profileAId,
      "active",
    );

    const stage1Ids = stage1Rows.map((r) => r.id);
    expect(stage1Rows).toHaveLength(STAGE1_POOL_SIZE);
    for (const hidId of hiddenJobIds) {
      expect(stage1Ids).not.toContain(hidId);
    }
    expect(stage1Ids).toContain(oldestActiveJobId);

    // End-to-end via GET /api/jobs (default visibility = active):
    // oldestActiveJobId has the highest Stage-2 score and must appear #1, while none of
    // hiddenJobIds appear, and every returned DTO carries hidden: false.
    const res = await getJobsHandler(
      new Request("http://localhost:3100/api/jobs?days=all&limit=100"),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as ApiJob[];
    const returnedIds = body.map((j) => j.id);

    for (const hidId of hiddenJobIds) {
      expect(returnedIds).not.toContain(hidId);
    }
    expect(returnedIds[0]).toBe(oldestActiveJobId);
    expect(body.every((j) => j.hidden === false)).toBe(true);
  });

  it("isolates hidden state per user: User B still sees User A's hidden listings in active mode", async () => {
    mockAuth.mockResolvedValueOnce({
      user: { id: userBId, email: emailB, role: "USER" },
      expires: "any",
    });

    const res = await getJobsHandler(
      new Request("http://localhost:3100/api/jobs?days=all&limit=100"),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as ApiJob[];
    const returnedIds = body.map((j) => j.id);

    for (const hidId of hiddenJobIds) {
      expect(returnedIds).toContain(hidId);
    }
    expect(body.every((j) => j.hidden === false)).toBe(true);
  });

  it("returns only User A's hidden listings with hidden: true when visibility=hidden", async () => {
    const resA = await getJobsHandler(
      new Request(
        "http://localhost:3100/api/jobs?days=all&limit=100&visibility=hidden",
      ),
    );
    expect(resA.status).toBe(200);
    const bodyA = (await resA.json()) as ApiJob[];
    expect(bodyA).toHaveLength(hiddenJobIds.length);
    expect(new Set(bodyA.map((j) => j.id))).toEqual(new Set(hiddenJobIds));
    expect(bodyA.every((j) => j.hidden === true)).toBe(true);

    // User B has no hidden listings
    mockAuth.mockResolvedValueOnce({
      user: { id: userBId, email: emailB, role: "USER" },
      expires: "any",
    });
    const resB = await getJobsHandler(
      new Request(
        "http://localhost:3100/api/jobs?days=all&limit=100&visibility=hidden",
      ),
    );
    expect(resB.status).toBe(200);
    const bodyB = (await resB.json()) as ApiJob[];
    expect(bodyB).toEqual([]);
  });

  it("respects days preset (including all) and minMatch when visibility=hidden", async () => {
    const vecStr = makeVector(0.9);
    const weakFacts = {
      ...baseFacts,
      mustHave: ["apc55-missing-skill-a", "apc55-missing-skill-b"],
    };

    const recentHigh = await prisma.jobListing.create({
      data: {
        portalId,
        externalJobId: `vis-filter-recent-high-${runId}`,
        title: "Hidden Recent High",
        company: "Visibility Test Co",
        url: `https://example.com/vis-filter-recent-high-${runId}`,
        isFullDescriptionFetched: true,
        classificationStatus: "COMPLETED",
        postedAt: daysAgo(2),
      },
    });
    const oldHigh = await prisma.jobListing.create({
      data: {
        portalId,
        externalJobId: `vis-filter-old-high-${runId}`,
        title: "Hidden Old High",
        company: "Visibility Test Co",
        url: `https://example.com/vis-filter-old-high-${runId}`,
        isFullDescriptionFetched: true,
        classificationStatus: "COMPLETED",
        postedAt: daysAgo(20),
      },
    });
    const recentLow = await prisma.jobListing.create({
      data: {
        portalId,
        externalJobId: `vis-filter-recent-low-${runId}`,
        title: "Hidden Recent Low",
        company: "Visibility Test Co",
        url: `https://example.com/vis-filter-recent-low-${runId}`,
        isFullDescriptionFetched: true,
        classificationStatus: "COMPLETED",
        postedAt: daysAgo(2),
      },
    });

    const extraIds = [recentHigh.id, oldHigh.id, recentLow.id];

    try {
      await prisma.$executeRawUnsafe(
        `UPDATE "JobListing" SET embedding = $1::vector, "jobFacts" = $2::jsonb WHERE id = ANY($3::text[])`,
        vecStr,
        JSON.stringify(baseFacts),
        [recentHigh.id, oldHigh.id],
      );
      await prisma.$executeRawUnsafe(
        `UPDATE "JobListing" SET embedding = $1::vector, "jobFacts" = $2::jsonb WHERE id = $3`,
        vecStr,
        JSON.stringify(weakFacts),
        recentLow.id,
      );
      await prisma.jobHidden.createMany({
        data: extraIds.map((jobListingId) => ({
          profileId: profileAId,
          jobListingId,
        })),
      });

      // days=7 + minMatch=70 -> excludes oldHigh (20 days old) and recentLow (missing skills)
      const res7High = await getJobsHandler(
        new Request(
          "http://localhost:3100/api/jobs?days=7&minMatch=70&limit=100&visibility=hidden",
        ),
      );
      expect(res7High.status).toBe(200);
      const ids7High = ((await res7High.json()) as ApiJob[]).map((j) => j.id);
      expect(ids7High).toContain(recentHigh.id);
      expect(ids7High).not.toContain(oldHigh.id);
      expect(ids7High).not.toContain(recentLow.id);

      // days=30 without minMatch -> includes recentHigh, oldHigh, and recentLow
      const res30All = await getJobsHandler(
        new Request(
          "http://localhost:3100/api/jobs?days=30&limit=100&visibility=hidden",
        ),
      );
      expect(res30All.status).toBe(200);
      const ids30All = ((await res30All.json()) as ApiJob[]).map((j) => j.id);
      expect(ids30All).toContain(recentHigh.id);
      expect(ids30All).toContain(oldHigh.id);
      expect(ids30All).toContain(recentLow.id);

      // days=all + minMatch=70 -> includes oldHigh & recentHigh, excludes recentLow
      const resAllHigh = await getJobsHandler(
        new Request(
          "http://localhost:3100/api/jobs?days=all&minMatch=70&limit=100&visibility=hidden",
        ),
      );
      expect(resAllHigh.status).toBe(200);
      const idsAllHigh = ((await resAllHigh.json()) as ApiJob[]).map((j) => j.id);
      expect(idsAllHigh).toContain(recentHigh.id);
      expect(idsAllHigh).toContain(oldHigh.id);
      expect(idsAllHigh).not.toContain(recentLow.id);
    } finally {
      await prisma.jobListing.deleteMany({
        where: { id: { in: extraIds } },
      });
    }
  });

  it("removes unhidden job from visibility=hidden and restores eligibility in visibility=active", async () => {
    const targetId = hiddenJobIds[0];

    const unhideRes = await putJobHiddenHandler(
      new Request(`http://localhost:3100/api/jobs/${targetId}/hidden`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hidden: false }),
      }),
      { params: Promise.resolve({ id: targetId }) },
    );
    expect(unhideRes.status).toBe(200);

    try {
      const hiddenRes = await getJobsHandler(
        new Request(
          "http://localhost:3100/api/jobs?days=all&limit=100&visibility=hidden",
        ),
      );
      expect(hiddenRes.status).toBe(200);
      const hiddenIds = ((await hiddenRes.json()) as ApiJob[]).map((j) => j.id);
      expect(hiddenIds).not.toContain(targetId);

      const activeRes = await getJobsHandler(
        new Request(
          "http://localhost:3100/api/jobs?days=all&limit=100&visibility=active",
        ),
      );
      expect(activeRes.status).toBe(200);
      const activeJobs = (await activeRes.json()) as ApiJob[];
      const restored = activeJobs.find((j) => j.id === targetId);
      expect(restored).toBeDefined();
      expect(restored?.hidden).toBe(false);
    } finally {
      await prisma.jobHidden.createMany({
        data: [{ profileId: profileAId, jobListingId: targetId }],
        skipDuplicates: true,
      });
    }
  });
});
