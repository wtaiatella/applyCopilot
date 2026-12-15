/**
 * @jest-environment node
 */
import "dotenv/config";
import { assertSafeTestDb } from "./helpers/assert-safe-test-db";
import { prisma, pool } from "@/lib/db/prisma";
import { auth } from "@/lib/auth/auth";
import { POST as createManualJobRoute } from "@/app/api/jobs/manual/route";
import { PATCH as updateManualJobRoute } from "@/app/api/jobs/manual/[id]/route";
import { GET as getJobByIdRoute } from "@/app/api/jobs/[id]/route";
import { GET as getTrackerListRoute } from "@/app/api/application-tracker/list/route";
import { getJobsWithSimilarity } from "@/lib/db/job-query";
import { purgeExpiredOrphanJobs } from "@/services/jobCleanupService";
import { EMBEDDING_DIMENSION } from "@/lib/ai/vector-service";
import {
  deleteJobListingsWithChildren,
  makeTestEmail,
  safeCleanup,
} from "./helpers/test-fixtures";

jest.mock("@/lib/auth/auth", () => ({
  auth: jest.fn(),
}));

jest.mock("@/lib/ai/vector-service", () => {
  const actual = jest.requireActual("@/lib/ai/vector-service");
  return {
    ...actual,
    generateEmbedding: jest.fn(async () =>
      Array.from({ length: actual.EMBEDDING_DIMENSION }, (_, i) =>
        i === 0 ? 1 : 0,
      ),
    ),
  };
});

const mockAuth = auth as unknown as jest.Mock;

describe("Manual Job Entry & Inline Editing (APC-58, T021)", () => {
  const userIds: string[] = [];
  const jobListingIds: string[] = [];

  beforeAll(() => {
    assertSafeTestDb();
  });

  afterEach(async () => {
    jest.clearAllMocks();
    await safeCleanup("manual-job-entry afterEach", async () => {
      await deleteJobListingsWithChildren(jobListingIds);
      if (userIds.length > 0) {
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      }
    });
    jobListingIds.length = 0;
    userIds.length = 0;
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await pool.end();
  });

  async function createTestUserWithSyncedProfile(prefix: string) {
    const user = await prisma.user.create({
      data: {
        email: makeTestEmail(prefix),
        password: "hashedpassword123",
        profile: {
          create: {
            firstName: "Manual",
            lastName: "Tester",
            profileFacts: {
              skills: ["TypeScript", "PostgreSQL"],
              softSkills: ["Communication"],
              seniority: "senior",
              totalYearsExperience: 6,
            },
          },
        },
      },
      include: { profile: true },
    });
    userIds.push(user.id);
    const profileId = user.profile!.id;

    const unitVector = `[${Array.from(
      { length: EMBEDDING_DIMENSION },
      (_, i) => (i === 0 ? 1 : 0),
    ).join(",")}]`;
    await prisma.$executeRaw`
      UPDATE "UserProfile"
      SET "embedding" = ${unitVector}::vector, "updatedAt" = NOW()
      WHERE "id" = ${profileId}
    `;

    return { userId: user.id, profileId };
  }

  it("POST /api/jobs/manual creates JobListing (portalId='manual') + JobFavorite, returns matchScore, and appears in GET /api/application-tracker/list with isManual: true", async () => {
    const { userId, profileId } =
      await createTestUserWithSyncedProfile("manual-create");
    mockAuth.mockResolvedValue({ user: { id: userId } });

    const req = new Request("http://localhost/api/jobs/manual", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Senior Backend Engineer",
        company: "Acme Corp",
        url: "https://acme.example.com/jobs/123",
        location: ["Remote"],
        fullDescription: "Build TypeScript and PostgreSQL services.",
        jobFacts: {
          mustHave: ["TypeScript", "PostgreSQL"],
          niceToHave: [],
          softSkills: ["Communication"],
          seniority: "senior",
          yearsExperienceMin: 5,
          employmentType: "permanent",
          workMode: "remote",
          isWorldwide: true,
          requiresUsWorkAuth: null,
          providesRelocationVisa: null,
          location: "Remote",
          salaryMin: 140000,
          salaryMax: 170000,
          currency: "USD",
          salaryPeriod: "YEARLY",
        },
      }),
    });

    const res = await createManualJobRoute(req);
    expect(res.status).toBe(201);
    const created = await res.json();
    expect(created.jobId).toEqual(expect.any(String));
    jobListingIds.push(created.jobId);

    expect(created.favorite).toBe(true);
    expect(typeof created.matchScore).toBe("number");
    expect(created.disqualified).toBe(false);

    const dbJob = await prisma.jobListing.findUnique({
      where: { id: created.jobId },
    });
    expect(dbJob).not.toBeNull();
    expect(dbJob?.portalId).toBe("manual");
    expect(dbJob?.createdByProfileId).toBe(profileId);
    expect(dbJob?.classificationStatus).toBe("COMPLETED");

    const dbFavorite = await prisma.jobFavorite.findUnique({
      where: {
        profileId_jobListingId: {
          profileId,
          jobListingId: created.jobId,
        },
      },
    });
    expect(dbFavorite).not.toBeNull();

    // Also add a scraped favorite to confirm isManual distinguishes manual vs scraped
    const scrapedJob = await prisma.jobListing.create({
      data: {
        portalId: "test-scraped-portal",
        externalJobId: `scraped-${Date.now()}-${Math.random()}`,
        title: "Scraped Role",
        company: "External Co",
        url: "https://external.example.com/jobs/1",
        classificationStatus: "COMPLETED",
      },
    });
    jobListingIds.push(scrapedJob.id);
    await prisma.jobFavorite.create({
      data: { profileId, jobListingId: scrapedJob.id },
    });

    const listRes = await getTrackerListRoute();
    expect(listRes.status).toBe(200);
    const listData = await listRes.json();
    const rows = listData.rows as Array<{ jobId: string; isManual: boolean }>;
    const manualRow = rows.find((r) => r.jobId === created.jobId);
    const scrapedRow = rows.find((r) => r.jobId === scrapedJob.id);

    expect(manualRow).toBeDefined();
    expect(manualRow?.isManual).toBe(true);
    expect(scrapedRow).toBeDefined();
    expect(scrapedRow?.isManual).toBe(false);
  });

  it("getJobsWithSimilarity excludes portalId='manual' jobs from Job Matching feeds for both creator and other users", async () => {
    const { userId, profileId } =
      await createTestUserWithSyncedProfile("manual-feed");
    const otherUser =
      await createTestUserWithSyncedProfile("manual-feed-other");
    mockAuth.mockResolvedValue({ user: { id: userId } });

    const createRes = await createManualJobRoute(
      new Request("http://localhost/api/jobs/manual", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Private Manual Role",
          company: "Secret Co",
          location: ["Remote"],
          jobFacts: {
            mustHave: ["TypeScript"],
            niceToHave: [],
            softSkills: [],
            seniority: null,
            yearsExperienceMin: null,
            employmentType: null,
            workMode: null,
            isWorldwide: null,
            requiresUsWorkAuth: null,
            providesRelocationVisa: null,
            location: null,
            salaryMin: null,
            salaryMax: null,
            currency: null,
            salaryPeriod: null,
          },
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const { jobId: manualJobId } = await createRes.json();
    jobListingIds.push(manualJobId);

    const scrapedJob = await prisma.jobListing.create({
      data: {
        portalId: "public-portal",
        externalJobId: `public-${Date.now()}-${Math.random()}`,
        title: "Public Scraped Role",
        company: "Public Co",
        url: "https://public.example.com/job/1",
        classificationStatus: "COMPLETED",
      },
    });
    jobListingIds.push(scrapedJob.id);

    const creatorFeed = await getJobsWithSimilarity(null, null, 300, profileId);
    expect(creatorFeed.some((j) => j.id === scrapedJob.id)).toBe(true);
    expect(creatorFeed.some((j) => j.id === manualJobId)).toBe(false);

    const otherFeed = await getJobsWithSimilarity(
      null,
      null,
      300,
      otherUser.profileId,
    );
    expect(otherFeed.some((j) => j.id === scrapedJob.id)).toBe(true);
    expect(otherFeed.some((j) => j.id === manualJobId)).toBe(false);
  });

  it("purgeExpiredOrphanJobs preserves manually added jobs even when createdAt/postedAt is older than retentionDays", async () => {
    const { userId } =
      await createTestUserWithSyncedProfile("manual-retention");
    mockAuth.mockResolvedValue({ user: { id: userId } });

    const createRes = await createManualJobRoute(
      new Request("http://localhost/api/jobs/manual", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Old Manual Job",
          company: "Legacy Corp",
          location: [],
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const { jobId: manualJobId } = await createRes.json();
    jobListingIds.push(manualJobId);

    const oldDate = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000);
    await prisma.jobListing.update({
      where: { id: manualJobId },
      data: { postedAt: oldDate, createdAt: oldDate },
    });

    await purgeExpiredOrphanJobs(30);

    const stillExists = await prisma.jobListing.findUnique({
      where: { id: manualJobId },
    });
    expect(stillExists).not.toBeNull();
  });

  it("PATCH /api/jobs/manual/[id] and GET /api/jobs/[id] allow owner, reject other users (403), reject scraped jobs (403 on PATCH), and reject unauthenticated (401)", async () => {
    const owner = await createTestUserWithSyncedProfile("manual-owner");
    const other = await createTestUserWithSyncedProfile("manual-other");

    mockAuth.mockResolvedValue({ user: { id: owner.userId } });
    const createRes = await createManualJobRoute(
      new Request("http://localhost/api/jobs/manual", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Initial Manual Role",
          company: "Owner Co",
          location: ["Remote"],
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const { jobId: manualJobId } = await createRes.json();
    jobListingIds.push(manualJobId);

    const scrapedJob = await prisma.jobListing.create({
      data: {
        portalId: "scraped-portal",
        externalJobId: `scraped-edit-${Date.now()}-${Math.random()}`,
        title: "Scraped Job",
        company: "External Co",
        url: "https://external.example.com/jobs/2",
        classificationStatus: "COMPLETED",
      },
    });
    jobListingIds.push(scrapedJob.id);

    // Owner GET /api/jobs/[id]
    const ownerGetRes = await getJobByIdRoute(
      new Request(`http://localhost/api/jobs/${manualJobId}`),
      { params: Promise.resolve({ id: manualJobId }) },
    );
    expect(ownerGetRes.status).toBe(200);
    const ownerJobDto = await ownerGetRes.json();
    expect(ownerJobDto.id).toBe(manualJobId);
    expect(ownerJobDto.portalId).toBe("manual");
    expect(ownerJobDto.isOwner).toBe(true);

    // Owner PATCH /api/jobs/manual/[id]
    const ownerPatchRes = await updateManualJobRoute(
      new Request(`http://localhost/api/jobs/manual/${manualJobId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Updated Manual Role",
          company: "Owner Co",
          location: ["Hybrid"],
          jobFacts: {
            mustHave: ["TypeScript"],
            niceToHave: [],
            softSkills: [],
            seniority: "senior",
            yearsExperienceMin: 5,
            employmentType: "permanent",
            workMode: "hybrid",
            isWorldwide: null,
            requiresUsWorkAuth: null,
            providesRelocationVisa: null,
            location: "Hybrid",
            salaryMin: null,
            salaryMax: null,
            currency: null,
            salaryPeriod: null,
          },
        }),
      }),
      { params: Promise.resolve({ id: manualJobId }) },
    );
    expect(ownerPatchRes.status).toBe(200);
    const updatedPayload = await ownerPatchRes.json();
    expect(updatedPayload.jobId).toBe(manualJobId);
    expect(typeof updatedPayload.matchScore).toBe("number");

    const updatedDbJob = await prisma.jobListing.findUnique({
      where: { id: manualJobId },
    });
    expect(updatedDbJob?.title).toBe("Updated Manual Role");
    expect(updatedDbJob?.locationType).toBe("hybrid");

    // Owner PATCH on scraped job -> 403
    const scrapedPatchRes = await updateManualJobRoute(
      new Request(`http://localhost/api/jobs/manual/${scrapedJob.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Hacked Scraped Job",
          company: "External Co",
          location: [],
        }),
      }),
      { params: Promise.resolve({ id: scrapedJob.id }) },
    );
    expect(scrapedPatchRes.status).toBe(403);

    // Other user GET & PATCH on manual job -> 403
    mockAuth.mockResolvedValue({ user: { id: other.userId } });

    const otherGetRes = await getJobByIdRoute(
      new Request(`http://localhost/api/jobs/${manualJobId}`),
      { params: Promise.resolve({ id: manualJobId }) },
    );
    expect(otherGetRes.status).toBe(403);

    const otherPatchRes = await updateManualJobRoute(
      new Request(`http://localhost/api/jobs/manual/${manualJobId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Hijacked Role",
          company: "Owner Co",
          location: [],
        }),
      }),
      { params: Promise.resolve({ id: manualJobId }) },
    );
    expect(otherPatchRes.status).toBe(403);

    // Unauthenticated -> 401
    mockAuth.mockResolvedValue(null);
    const unauthPatchRes = await updateManualJobRoute(
      new Request(`http://localhost/api/jobs/manual/${manualJobId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Unauth Role",
          company: "Owner Co",
          location: [],
        }),
      }),
      { params: Promise.resolve({ id: manualJobId }) },
    );
    expect(unauthPatchRes.status).toBe(401);
  });
});
