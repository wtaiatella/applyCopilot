/**
 * @jest-environment node
 */
import "dotenv/config";
import { PUT as putJobHiddenHandler } from "@/app/api/jobs/[id]/hidden/route";
import { PUT as putJobFavoriteHandler } from "@/app/api/jobs/[id]/favorite/route";
import { prisma, pool } from "@/lib/db/prisma";
import { auth } from "@/lib/auth/auth";
import {
  deleteJobListingsWithChildren,
  safeCleanup,
} from "./helpers/test-fixtures";
import { assertSafeTestDb } from "./helpers/assert-safe-test-db";

jest.mock("@/lib/auth/auth", () => ({ auth: jest.fn() }));

function makePutRequest(body: unknown): Request {
  return new Request("http://localhost:3100/api/jobs/test/hidden", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("PUT /api/jobs/[id]/hidden & PUT /api/jobs/[id]/favorite — Mutual Exclusion & Isolation (APC-55 Phase 5)", () => {
  const mockAuth = auth as unknown as jest.Mock;
  const runId = Date.now();
  const emailA = `jobs-hidden-a-${runId}@example.com`;
  const emailB = `jobs-hidden-b-${runId}@example.com`;
  const emailNoProfile = `jobs-hidden-noprofile-${runId}@example.com`;
  const portalId = `test-portal-hidden-${runId}`;

  let userAId: string;
  let profileAId: string;
  let userBId: string;
  let profileBId: string;
  let userNoProfileId: string;

  let jobId: string;
  let engagedJobId: string;
  const createdJobIds: string[] = [];

  beforeAll(async () => {
    assertSafeTestDb();

    const [userA, userB, userNoProfile] = await Promise.all([
      prisma.user.create({
        data: {
          email: emailA,
          password: "hashedpassword123",
          profile: { create: { firstName: "Hide", lastName: "UserA" } },
        },
      }),
      prisma.user.create({
        data: {
          email: emailB,
          password: "hashedpassword123",
          profile: { create: { firstName: "Hide", lastName: "UserB" } },
        },
      }),
      prisma.user.create({
        data: {
          email: emailNoProfile,
          password: "hashedpassword123",
        },
      }),
    ]);

    userAId = userA.id;
    userBId = userB.id;
    userNoProfileId = userNoProfile.id;

    profileAId = (
      await prisma.userProfile.findUniqueOrThrow({ where: { userId: userAId } })
    ).id;
    profileBId = (
      await prisma.userProfile.findUniqueOrThrow({ where: { userId: userBId } })
    ).id;

    const [job1, job2] = await Promise.all([
      prisma.jobListing.create({
        data: {
          portalId,
          externalJobId: `hidden-job-1-${runId}`,
          title: "Backend Engineer",
          company: "Hidden Test Co",
          url: `https://example.com/hidden-1-${runId}`,
          isFullDescriptionFetched: true,
          classificationStatus: "COMPLETED",
        },
      }),
      prisma.jobListing.create({
        data: {
          portalId,
          externalJobId: `hidden-job-2-${runId}`,
          title: "Staff Engineer",
          company: "Engaged Test Co",
          url: `https://example.com/hidden-2-${runId}`,
          isFullDescriptionFetched: true,
          classificationStatus: "COMPLETED",
        },
      }),
    ]);

    jobId = job1.id;
    engagedJobId = job2.id;
    createdJobIds.push(jobId, engagedJobId);
  });

  afterEach(async () => {
    mockAuth.mockReset();
    await safeCleanup("clean JobHidden/JobFavorite between tests", async () => {
      await prisma.jobHidden.deleteMany({
        where: { profileId: { in: [profileAId, profileBId] } },
      });
      await prisma.jobFavorite.deleteMany({
        where: { profileId: { in: [profileAId, profileBId] } },
      });
    });
  });

  afterAll(async () => {
    await safeCleanup("jobs-hidden teardown", async () => {
      await prisma.jobHidden.deleteMany({
        where: { profileId: { in: [profileAId, profileBId] } },
      });
      await deleteJobListingsWithChildren(createdJobIds);
      await prisma.user.deleteMany({
        where: { id: { in: [userAId, userBId, userNoProfileId] } },
      });
    });
    await pool.end();
  });

  it("returns 401 when unauthenticated", async () => {
    mockAuth.mockResolvedValue(null);

    const res = await putJobHiddenHandler(makePutRequest({ hidden: true }), {
      params: Promise.resolve({ id: jobId }),
    });

    expect(res.status).toBe(401);
  });

  it("returns 404 when job listing does not exist", async () => {
    mockAuth.mockResolvedValue({ user: { id: userAId } });

    const res = await putJobHiddenHandler(makePutRequest({ hidden: true }), {
      params: Promise.resolve({ id: "nonexistent-job-id" }),
    });

    expect(res.status).toBe(404);
  });

  it("returns 400 for invalid JSON, invalid Zod payload, or missing UserProfile", async () => {
    mockAuth.mockResolvedValue({ user: { id: userAId } });

    const invalidJsonRes = await putJobHiddenHandler(
      makePutRequest("{invalid-json"),
      { params: Promise.resolve({ id: jobId }) },
    );
    expect(invalidJsonRes.status).toBe(400);

    const invalidBodyRes = await putJobHiddenHandler(
      makePutRequest({ hidden: "yes" }),
      { params: Promise.resolve({ id: jobId }) },
    );
    expect(invalidBodyRes.status).toBe(400);

    mockAuth.mockResolvedValue({ user: { id: userNoProfileId } });
    const noProfileRes = await putJobHiddenHandler(
      makePutRequest({ hidden: true }),
      { params: Promise.resolve({ id: jobId }) },
    );
    expect(noProfileRes.status).toBe(400);
  });

  it("is idempotent when hiding and unhiding the same listing", async () => {
    mockAuth.mockResolvedValue({ user: { id: userAId } });

    const firstHide = await putJobHiddenHandler(
      makePutRequest({ hidden: true }),
      { params: Promise.resolve({ id: jobId }) },
    );
    expect(firstHide.status).toBe(200);
    expect(await firstHide.json()).toEqual({
      jobListingId: jobId,
      hidden: true,
      clearedFavorite: false,
    });

    const secondHide = await putJobHiddenHandler(
      makePutRequest({ hidden: true }),
      { params: Promise.resolve({ id: jobId }) },
    );
    expect(secondHide.status).toBe(200);
    expect(await secondHide.json()).toEqual({
      jobListingId: jobId,
      hidden: true,
      clearedFavorite: false,
    });

    const countAfterHide = await prisma.jobHidden.count({
      where: { profileId: profileAId, jobListingId: jobId },
    });
    expect(countAfterHide).toBe(1);

    const firstUnhide = await putJobHiddenHandler(
      makePutRequest({ hidden: false }),
      { params: Promise.resolve({ id: jobId }) },
    );
    expect(firstUnhide.status).toBe(200);
    expect(await firstUnhide.json()).toEqual({
      jobListingId: jobId,
      hidden: false,
      clearedFavorite: false,
    });

    const secondUnhide = await putJobHiddenHandler(
      makePutRequest({ hidden: false }),
      { params: Promise.resolve({ id: jobId }) },
    );
    expect(secondUnhide.status).toBe(200);

    const countAfterUnhide = await prisma.jobHidden.count({
      where: { profileId: profileAId, jobListingId: jobId },
    });
    expect(countAfterUnhide).toBe(0);
  });

  it("enforces cross-user isolation for hidden rows", async () => {
    mockAuth.mockResolvedValue({ user: { id: userAId } });
    await putJobHiddenHandler(makePutRequest({ hidden: true }), {
      params: Promise.resolve({ id: jobId }),
    });

    // User B unhiding does not affect User A's JobHidden row
    mockAuth.mockResolvedValue({ user: { id: userBId } });
    const unhideB = await putJobHiddenHandler(
      makePutRequest({ hidden: false }),
      { params: Promise.resolve({ id: jobId }) },
    );
    expect(unhideB.status).toBe(200);

    const userAHidden = await prisma.jobHidden.findUnique({
      where: {
        profileId_jobListingId: { profileId: profileAId, jobListingId: jobId },
      },
    });
    expect(userAHidden).not.toBeNull();
  });

  it("enforces atomic mutual exclusion: Favorite -> Hidden clears JobFavorite", async () => {
    mockAuth.mockResolvedValue({ user: { id: userAId } });

    // First mark as Favorite
    const favRes = await putJobFavoriteHandler(
      makePutRequest({ favorite: true }),
      { params: Promise.resolve({ id: jobId }) },
    );
    expect(favRes.status).toBe(200);
    expect(await favRes.json()).toEqual({
      jobListingId: jobId,
      favorite: true,
      clearedHidden: false,
    });

    // Now mark as Hidden -> JobFavorite is cleared atomically
    const hideRes = await putJobHiddenHandler(
      makePutRequest({ hidden: true }),
      { params: Promise.resolve({ id: jobId }) },
    );
    expect(hideRes.status).toBe(200);
    expect(await hideRes.json()).toEqual({
      jobListingId: jobId,
      hidden: true,
      clearedFavorite: true,
    });

    const [favRow, hiddenRow] = await Promise.all([
      prisma.jobFavorite.findUnique({
        where: {
          profileId_jobListingId: {
            profileId: profileAId,
            jobListingId: jobId,
          },
        },
      }),
      prisma.jobHidden.findUnique({
        where: {
          profileId_jobListingId: {
            profileId: profileAId,
            jobListingId: jobId,
          },
        },
      }),
    ]);

    expect(favRow).toBeNull();
    expect(hiddenRow).not.toBeNull();
  });

  it("enforces atomic mutual exclusion: Hidden -> Favorite clears JobHidden", async () => {
    mockAuth.mockResolvedValue({ user: { id: userAId } });

    // First mark as Hidden
    const hideRes = await putJobHiddenHandler(
      makePutRequest({ hidden: true }),
      { params: Promise.resolve({ id: jobId }) },
    );
    expect(hideRes.status).toBe(200);

    // Now mark as Favorite -> JobHidden is cleared atomically
    const favRes = await putJobFavoriteHandler(
      makePutRequest({ favorite: true }),
      { params: Promise.resolve({ id: jobId }) },
    );
    expect(favRes.status).toBe(200);
    expect(await favRes.json()).toEqual({
      jobListingId: jobId,
      favorite: true,
      clearedHidden: true,
    });

    const [favRow, hiddenRow] = await Promise.all([
      prisma.jobFavorite.findUnique({
        where: {
          profileId_jobListingId: {
            profileId: profileAId,
            jobListingId: jobId,
          },
        },
      }),
      prisma.jobHidden.findUnique({
        where: {
          profileId_jobListingId: {
            profileId: profileAId,
            jobListingId: jobId,
          },
        },
      }),
    ]);

    expect(favRow).not.toBeNull();
    expect(hiddenRow).toBeNull();
  });

  it("preserves linked CV, JobAnalysis, and Application records when hiding a listing", async () => {
    const cv = await prisma.cV.create({
      data: {
        profileId: profileAId,
        jobListingId: engagedJobId,
        name: "Tailored CV",
        snapshotData: { summary: "test" },
      },
    });
    const analysis = await prisma.jobAnalysis.create({
      data: {
        profileId: profileAId,
        jobId: engagedJobId,
        verdict: "APPLY",
        justification: "Strong match",
      },
    });
    const application = await prisma.application.create({
      data: {
        cvId: cv.id,
        profileId: profileAId,
        jobListingId: engagedJobId,
      },
    });

    mockAuth.mockResolvedValue({ user: { id: userAId } });
    const hideRes = await putJobHiddenHandler(
      makePutRequest({ hidden: true }),
      { params: Promise.resolve({ id: engagedJobId }) },
    );
    expect(hideRes.status).toBe(200);

    const [persistedCv, persistedAnalysis, persistedApp] = await Promise.all([
      prisma.cV.findUnique({ where: { id: cv.id } }),
      prisma.jobAnalysis.findUnique({ where: { id: analysis.id } }),
      prisma.application.findUnique({ where: { id: application.id } }),
    ]);

    expect(persistedCv).not.toBeNull();
    expect(persistedAnalysis).not.toBeNull();
    expect(persistedApp).not.toBeNull();
  });
});
