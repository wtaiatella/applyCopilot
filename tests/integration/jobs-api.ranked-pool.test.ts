/**
 * @jest-environment node
 */
import "dotenv/config";
import { GET as getJobsHandler } from "@/app/api/jobs/route";
import { prisma, pool } from "@/lib/db/prisma";
import { auth } from "@/lib/auth/auth";
import { getJobsWithSimilarity } from "@/lib/db/job-query";
import { EMBEDDING_DIMENSION } from "@/lib/ai/vector-service";
import { safeCleanup } from "./helpers/test-fixtures";
import { assertSafeTestDb } from "./helpers/assert-safe-test-db";

jest.mock("@/lib/auth/auth", () => ({ auth: jest.fn() }));

const DAY_MS = 24 * 60 * 60 * 1000;
// Fixtures are dated in the future so they are always the newest rows in the shared dev DB,
// making the pool boundary deterministic regardless of real listings.
const daysAhead = (n: number) => new Date(Date.now() + n * DAY_MS);

function makeVector(bias: number): string {
  const vec = new Array(EMBEDDING_DIMENSION).fill(0.1);
  vec[0] = bias;
  return `[${vec.join(",")}]`;
}

describe("Stage-1 pool is the newest N by effective date, ranked path (APC-53 T041/T042)", () => {
  const mockAuth = auth as unknown as jest.Mock;
  const testEmail = `jobs-api-rankedpool-${Date.now()}@example.com`;
  const portalId = "test-portal-rankedpool";
  let userId: string;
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
    postedAt: Date,
    bias: number,
    facts: Record<string, unknown> = jobFacts,
  ) {
    const job = await prisma.jobListing.create({
      data: {
        portalId,
        externalJobId: `rankedpool-${key}-${Date.now()}-${Math.random()}`,
        title: `rankedpool-${key}`,
        company: "Test Co",
        url: `https://example.com/rankedpool-${key}`,
        isFullDescriptionFetched: true,
        classificationStatus: "COMPLETED",
        postedAt,
      },
    });
    ids[key] = job.id;
    createdJobIds.push(job.id);
    await prisma.$executeRawUnsafe(
      `UPDATE "JobListing" SET embedding = $1::vector, "jobFacts" = $2::jsonb WHERE id = $3`,
      makeVector(bias),
      JSON.stringify(facts),
      job.id,
    );
  }

  beforeAll(async () => {
    assertSafeTestDb();
    const user = await prisma.user.create({
      data: {
        email: testEmail,
        password: "hashedpassword123",
        profile: { create: { firstName: "Ranked", lastName: "Pool" } },
      },
    });
    userId = user.id;
    const profileId = (
      await prisma.userProfile.findUniqueOrThrow({ where: { userId } })
    ).id;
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
    // newest -> oldest; similarity to the profile (bias 0.9) rises as the listing gets older.
    // Scores differ through jobFacts (Stage 2 does not use the raw similarity value itself).
    const weakFit = {
      ...jobFacts,
      mustHave: ["apc53-zz-a", "apc53-zz-b"],
    };
    await seedJob("newLow", daysAhead(30), -0.9, weakFit);
    await seedJob("midMid", daysAhead(29), 0.0, {
      ...jobFacts,
      mustHave: ["apc53-zz-a"],
    });
    await seedJob("oldHigh", daysAhead(28), 0.9);
  });

  afterAll(async () => {
    await safeCleanup("ranked-pool afterAll jobListing", async () => {
      await prisma.jobListing.deleteMany({
        where: { id: { in: createdJobIds } },
      });
    });
    await safeCleanup("ranked-pool afterAll user", async () => {
      await prisma.user.delete({ where: { id: userId } });
    });
    await pool.end();
  });

  beforeEach(() => {
    mockAuth.mockResolvedValue({
      user: { id: userId, email: testEmail, role: "USER" },
      expires: "any",
    });
  });

  it("with poolSize 2 the newer less-similar listings are in the pool and the older more-similar one is not", async () => {
    const embedding = JSON.parse(makeVector(0.9)) as number[];
    const rows = await getJobsWithSimilarity(embedding, null, 2);
    const poolIds = rows.map((r) => r.id);
    expect(poolIds).toEqual([ids.newLow, ids.midMid]);
    expect(poolIds).not.toContain(ids.oldHigh);
    // Similarity is still computed and returned for every pool row.
    expect(rows.every((r) => typeof r.mustHaveSimilarity === "number")).toBe(
      true,
    );
    expect(rows[1].mustHaveSimilarity!).toBeGreaterThan(
      rows[0].mustHaveSimilarity!,
    );
  });

  it("fallback path applies the same pool rule", async () => {
    const rows = await getJobsWithSimilarity(null, null, 2);
    expect(rows.map((r) => r.id)).toEqual([ids.newLow, ids.midMid]);
  });

  it("displayed order stays by match score, not by effective date", async () => {
    const res = await getJobsHandler(
      new Request("http://localhost:3100/api/jobs?days=all&limit=100"),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string }[];
    const order = body
      .map((j) => j.id)
      .filter((id) => createdJobIds.includes(id));
    // oldHigh scores highest (no missing skills) so it leads despite being the oldest; the two
    // penalised listings tie on score and fall back to newer effective date first.
    expect(order).toEqual([ids.oldHigh, ids.newLow, ids.midMid]);
  });
});
