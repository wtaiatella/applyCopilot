/**
 * @jest-environment node
 */
import "dotenv/config";
import { prisma, pool } from "@/lib/db/prisma";
import { getJobsWithSimilarity, STAGE1_POOL_SIZE } from "@/lib/db/job-query";
import { EMBEDDING_DIMENSION } from "@/lib/ai/vector-service";
import { safeCleanup } from "./helpers/test-fixtures";
import { assertSafeTestDb } from "./helpers/assert-safe-test-db";

const DAY_MS = 24 * 60 * 60 * 1000;
// Pool-bound fixtures are dated in the future so they are always the newest rows in the shared
// dev DB: their membership in the (<= 300) Stage-1 pool is deterministic regardless of DB size.
const daysAhead = (n: number) => new Date(Date.now() + n * DAY_MS);

describe("Vector Similarity Search Integration Tests (Stage 1, 768d, FR-12)", () => {
  const createdJobIds: string[] = [];

  const sampleJobFacts = {
    mustHave: ["React", "TypeScript"],
    niceToHave: ["GraphQL"],
    softSkills: [],
    seniority: "mid",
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
  };

  beforeAll(async () => {
    assertSafeTestDb();

    // Make sure we have the pgvector extension enabled (just in case)
    await prisma
      .$executeRawUnsafe("CREATE EXTENSION IF NOT EXISTS vector;")
      .catch(() => {});

    // Helper to generate an EMBEDDING_DIMENSION (1024) vector with a specific bias
    const makeVector = (bias: number) => {
      const vec = new Array(EMBEDDING_DIMENSION).fill(0.1);
      vec[0] = bias; // Vary the first element to change similarity
      return `[${vec.join(",")}]`;
    };

    // Insert 4 jobs with different statuses, embeddings, jobFacts, and post dates
    // Job 1: status=COMPLETED, postedAt=future (newest rows), highly similar (vector first element = 0.9)
    const job1 = await prisma.jobListing.create({
      data: {
        portalId: "portal1",
        externalJobId: "ext1",
        title: "Highly Similar Job",
        company: "Company A",
        url: "http://example.com/job1",
        isFullDescriptionFetched: true,
        classificationStatus: "COMPLETED",
        postedAt: daysAhead(401),
      },
    });
    createdJobIds.push(job1.id);
    await prisma.$executeRawUnsafe(
      `UPDATE "JobListing" SET embedding = $1::vector, "jobFacts" = $2::jsonb WHERE id = $3`,
      makeVector(0.9),
      JSON.stringify(sampleJobFacts),
      job1.id,
    );

    // Job 2: status=COMPLETED, postedAt=future (newest rows), less similar (vector first element = -0.9)
    const job2 = await prisma.jobListing.create({
      data: {
        portalId: "portal1",
        externalJobId: "ext2",
        title: "Less Similar Job",
        company: "Company B",
        url: "http://example.com/job2",
        isFullDescriptionFetched: true,
        classificationStatus: "COMPLETED",
        postedAt: daysAhead(400),
      },
    });
    createdJobIds.push(job2.id);
    await prisma.$executeRawUnsafe(
      `UPDATE "JobListing" SET embedding = $1::vector, "jobFacts" = $2::jsonb WHERE id = $3`,
      makeVector(-0.9),
      JSON.stringify(sampleJobFacts),
      job2.id,
    );

    // Job 3: status=PENDING, postedAt=future (newest rows), identical vector to job 1 but NOT completed
    const job3 = await prisma.jobListing.create({
      data: {
        portalId: "portal1",
        externalJobId: "ext3",
        title: "Pending Job",
        company: "Company C",
        url: "http://example.com/job3",
        isFullDescriptionFetched: true,
        classificationStatus: "PENDING",
        postedAt: daysAhead(402),
      },
    });
    createdJobIds.push(job3.id);
    await prisma.$executeRawUnsafe(
      `UPDATE "JobListing" SET embedding = $1::vector WHERE id = $2`,
      makeVector(0.9),
      job3.id,
    );

    // Job 4: status=COMPLETED, postedAt=30 days ago (outside 15-day window), highly similar
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    const job4 = await prisma.jobListing.create({
      data: {
        portalId: "portal1",
        externalJobId: "ext4",
        title: "Old Completed Job",
        company: "Company D",
        url: "http://example.com/job4",
        isFullDescriptionFetched: true,
        classificationStatus: "COMPLETED",
        postedAt: thirtyDaysAgo,
      },
    });
    createdJobIds.push(job4.id);
    await prisma.$executeRawUnsafe(
      `UPDATE "JobListing" SET embedding = $1::vector WHERE id = $2`,
      makeVector(0.9),
      job4.id,
    );
  });

  afterAll(async () => {
    // Cleanup created jobs
    if (createdJobIds.length > 0) {
      await safeCleanup("vector-query: delete createdJobIds", async () => {
        await prisma.jobListing.deleteMany({
          where: { id: { in: createdJobIds } },
        });
      });
    }

    await prisma.$disconnect();
    await pool.end();
  });

  // The query under test intentionally scans the whole JobListing table with
  // no portalId scoping, and this suite runs against the same database as
  // local dev (no separate test DB / no destructive table wipe — see
  // beforeAll above). To stay isolated from any pre-existing/real rows, we
  // request a generously large pool size and then filter the results down
  // to just the rows this test created before asserting on count/order.
  const onlyOurJobs = (
    results: Awaited<ReturnType<typeof getJobsWithSimilarity>>,
  ) => results.filter((r) => createdJobIds.includes(r.id));

  it("should rank jobs by similarity when a 768d query embedding is provided, filtering by date and status", async () => {
    // Query embedding similar to Job 1 (bias = 0.8)
    const queryEmbedding = new Array(EMBEDDING_DIMENSION).fill(0.1);
    queryEmbedding[0] = 0.8;

    const results = onlyOurJobs(
      await getJobsWithSimilarity(queryEmbedding, 15, STAGE1_POOL_SIZE),
    );

    // Should return Job 1 and Job 2, but NOT Job 3 (PENDING) and NOT Job 4 (too old)
    expect(results).toHaveLength(2);

    // Pool selection is by effective date (not similarity) — both rows are in the pool and each
    // carries its own Stage-1 similarity, which Stage 2 uses to rank. Look rows up by title.
    const high = results.find((r) => r.title === "Highly Similar Job");
    const low = results.find((r) => r.title === "Less Similar Job");

    // Similarity is aliased "mustHaveSimilarity" (Stage-1 SQL score), not "matchScore" (which is
    // Stage 2's composite, computed downstream by jobs/route.ts) — spectech.md Technical Decisions.
    expect(high?.mustHaveSimilarity).toBeDefined();
    expect(low?.mustHaveSimilarity).toBeDefined();
    expect(high!.mustHaveSimilarity!).toBeGreaterThan(low!.mustHaveSimilarity!);
  });

  it("selects jobFacts alongside each candidate so Stage 2 needs no second DB round-trip", async () => {
    const queryEmbedding = new Array(EMBEDDING_DIMENSION).fill(0.1);
    queryEmbedding[0] = 0.8;

    const results = onlyOurJobs(
      await getJobsWithSimilarity(queryEmbedding, 15, STAGE1_POOL_SIZE),
    );

    const job1Result = results.find((r) => r.title === "Highly Similar Job");
    expect(job1Result?.jobFacts).toEqual(sampleJobFacts);
  });

  it("guards vector length against EMBEDDING_DIMENSION — falls back to the no-embedding branch (null mustHaveSimilarity) when the profile vector is the wrong dimension", async () => {
    // A 512-dimension vector is NOT EMBEDDING_DIMENSION (1024), so the
    // implementation must not attempt the pgvector `<=>` operator with a mismatched vector —
    // it falls back to the date-sorted branch, matching the null-embedding path exactly.
    const wrongDimensionEmbedding = new Array(512).fill(0.1);

    const results = onlyOurJobs(
      await getJobsWithSimilarity(
        wrongDimensionEmbedding,
        15,
        STAGE1_POOL_SIZE,
      ),
    );

    expect(results.length).toBeGreaterThan(0);
    expect(results.every((r) => r.mustHaveSimilarity === null)).toBe(true);
  });

  it("should return jobs ordered chronologically with null mustHaveSimilarity when query embedding is null", async () => {
    const results = onlyOurJobs(
      await getJobsWithSimilarity(null, 15, STAGE1_POOL_SIZE),
    );

    // Should return completed jobs inside 15-day range: Job 1 and Job 2
    expect(results).toHaveLength(2);
    expect(results.every((r) => r.mustHaveSimilarity === null)).toBe(true);

    // Effective-date DESC: "Highly Similar Job" (+401d) precedes "Less Similar Job" (+400d).
    expect(results.map((r) => r.title)).toEqual([
      "Highly Similar Job",
      "Less Similar Job",
    ]);
  });

  it("should extend the date range filtering when daysLimit parameter is larger", async () => {
    const queryEmbedding = new Array(EMBEDDING_DIMENSION).fill(0.1);
    queryEmbedding[0] = 0.8;

    // Use 40 days limit to include the old completed job (Job 4)
    const results = onlyOurJobs(
      await getJobsWithSimilarity(queryEmbedding, 40, STAGE1_POOL_SIZE),
    );

    // Job 1 and Job 2 are always in the pool; Job 3 is skipped (status=PENDING).
    expect(results.map((r) => r.title)).toEqual(
      expect.arrayContaining(["Highly Similar Job", "Less Similar Job"]),
    );
    expect(results.map((r) => r.title)).not.toContain("Pending Job");

    // Job 4 (30 days old) is inside the 40-day window; it is in the pool unless the pool is
    // already full of newer rows (shared dev DB), which is the only legitimate way to miss it.
    const all = await getJobsWithSimilarity(
      queryEmbedding,
      40,
      STAGE1_POOL_SIZE,
    );
    const old = all.find((r) => r.title === "Old Completed Job");
    if (!old) {
      expect(all).toHaveLength(STAGE1_POOL_SIZE);
    }
  });

  it("decouples poolSize (Stage-1 candidate pool) from any client-facing page size — a small poolSize still bounds the SQL LIMIT independently (FR-12)", async () => {
    const queryEmbedding = new Array(EMBEDDING_DIMENSION).fill(0.1);
    queryEmbedding[0] = 0.8;

    // poolSize=1 should return at most 1 row total (not scoped to our 4 fixture jobs — this
    // proves the LIMIT itself, not just our filtered view of it).
    const results = await getJobsWithSimilarity(queryEmbedding, 40, 1);
    expect(results.length).toBeLessThanOrEqual(1);
  });

  it("defaults poolSize to 300 when not provided", async () => {
    const queryEmbedding = new Array(EMBEDDING_DIMENSION).fill(0.1);
    queryEmbedding[0] = 0.8;

    const results = onlyOurJobs(
      await getJobsWithSimilarity(queryEmbedding, 40),
    );
    // The pool is the newest 300 by effective date; the two just-posted fixtures are always in
    // it (the 30-day-old fixture may be displaced by real listings in the shared dev DB).
    expect(results.map((r) => r.title)).toEqual(
      expect.arrayContaining(["Highly Similar Job", "Less Similar Job"]),
    );
    const all = await getJobsWithSimilarity(queryEmbedding, 40);
    expect(all.length).toBeLessThanOrEqual(300);
  });

  describe("poolSize clamp (APC-53 T048)", () => {
    const q = () => {
      const v = new Array(EMBEDDING_DIMENSION).fill(0.1);
      v[0] = 0.8;
      return v;
    };

    // The deterministic proof of the clamp is tests/unit/jobQueryPoolClamp.test.ts; this one is
    // only meaningful when the DB holds more than 300 completed rows.
    it("caps poolSize 1000 at 300 rows", async () => {
      const results = await getJobsWithSimilarity(q(), 40, 1000);
      expect(STAGE1_POOL_SIZE).toBe(300);
      expect(results.length).toBeLessThanOrEqual(300);
      // Newest fixtures are always inside the capped pool.
      expect(onlyOurJobs(results).map((r) => r.title)).toEqual(
        expect.arrayContaining(["Highly Similar Job", "Less Similar Job"]),
      );
    });

    it("clamps poolSize 0 and -5 to 1 row (ranked and fallback branches)", async () => {
      for (const size of [0, -5]) {
        const ranked = await getJobsWithSimilarity(q(), 40, size);
        expect(ranked).toHaveLength(1);
        expect(ranked[0].title).toBe("Highly Similar Job"); // newest row
        const fallback = await getJobsWithSimilarity(null, 40, size);
        expect(fallback).toHaveLength(1);
      }
    });

    it("treats NaN / Infinity poolSize as the default (300) without error", async () => {
      for (const size of [NaN, Infinity, -Infinity]) {
        const results = await getJobsWithSimilarity(q(), 40, size);
        expect(results.length).toBeGreaterThanOrEqual(2);
        expect(results.length).toBeLessThanOrEqual(300);
      }
    });
  });
});
