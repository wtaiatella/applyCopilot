/**
 * @jest-environment node
 */
import "dotenv/config";
import { Prisma } from "@prisma/client";
import { assertSafeTestDb } from "./helpers/assert-safe-test-db";
import { prisma, pool } from "@/lib/db/prisma";
import { auth } from "@/lib/auth/auth";
import { resetRateLimiter } from "@/lib/auth/rateLimit";
import { logger } from "@/lib/logging/logger";
import { createApiToken, revokeApiToken } from "@/services/apiTokenService";
import { createManualJob, updateManualJob } from "@/services/manualJobService";
import { importExternalJobs } from "@/services/externalJobImportService";
import {
  MAX_IMPORT_BODY_BYTES,
  POST as importJobsRoute,
} from "@/app/api/jobs/import/route";
import { GET as getJobsRoute } from "@/app/api/jobs/route";
import { GET as getJobByIdRoute } from "@/app/api/jobs/[id]/route";
import { PUT as favoriteJobRoute } from "@/app/api/jobs/[id]/favorite/route";
import {
  GET as getAnalyzeJobRoute,
  POST as postAnalyzeJobRoute,
} from "@/app/api/jobs/[id]/analyze/route";
import { GET as getJobCvRoute } from "@/app/api/jobs/[id]/cv/route";
import { POST as createCvRoute } from "@/app/api/cv/route";
import { POST as applyCvRoute } from "@/app/api/cv/[cvId]/apply/route";
import { purgeExpiredOrphanJobs } from "@/services/jobCleanupService";
import { makeTestEmail, safeCleanup } from "./helpers/test-fixtures";

jest.mock("@/lib/auth/auth", () => ({
  auth: jest.fn(),
}));

const mockAuth = auth as unknown as jest.Mock;

describe("External Job Import Endpoint (APC-59, T017)", () => {
  const userIds: string[] = [];
  const jobIds: string[] = [];

  beforeAll(() => {
    assertSafeTestDb();
  });

  afterEach(async () => {
    jest.clearAllMocks();
    resetRateLimiter();
    await safeCleanup("external-job-import.test.ts afterEach", async () => {
      if (userIds.length > 0) {
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      }
      if (jobIds.length > 0) {
        await prisma.jobListing.deleteMany({ where: { id: { in: jobIds } } });
      }
    });
    jobIds.length = 0;
    userIds.length = 0;
  });

  async function createTestUser(prefix: string, withProfile = true) {
    const user = await prisma.user.create({
      data: {
        email: makeTestEmail(prefix),
        password: "hashedpassword123",
        ...(withProfile
          ? {
              profile: {
                create: {
                  firstName: "Import",
                  lastName: "Tester",
                },
              },
            }
          : {}),
      },
      include: { profile: true },
    });
    userIds.push(user.id);
    return user;
  }

  it("rejects missing, malformed, expired, and revoked Bearer tokens with 401 and zero DB writes", async () => {
    mockAuth.mockResolvedValue(null);
    const user = await createTestUser("import-auth-reject");

    const validPayload = JSON.stringify({
      items: [
        {
          url: "https://example.com/jobs/auth-check",
          description:
            "Senior TypeScript Engineer building reliable distributed systems.",
        },
      ],
    });

    // 1. Missing auth
    const missingRes = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: validPayload,
      }),
    );
    expect(missingRes.status).toBe(401);

    // 2. Malformed Bearer token
    const malformedRes = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer not_apc_prefixed_token",
        },
        body: validPayload,
      }),
    );
    expect(malformedRes.status).toBe(401);

    // 3. Expired token
    const expiredCreated = await createApiToken(user.id, {
      label: "Expired Token",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    await prisma.apiToken.update({
      where: { id: expiredCreated.token.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const expiredRes = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${expiredCreated.plaintextToken}`,
        },
        body: validPayload,
      }),
    );
    expect(expiredRes.status).toBe(401);

    // 4. Revoked token
    const activeCreated = await createApiToken(user.id, {
      label: "Revoked Token",
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    await revokeApiToken(user.id, activeCreated.token.id);

    const revokedRes = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${activeCreated.plaintextToken}`,
        },
        body: validPayload,
      }),
    );
    expect(revokedRes.status).toBe(401);

    const createdJobsCount = await prisma.jobListing.count({
      where: { createdByProfileId: user.profile!.id },
    });
    expect(createdJobsCount).toBe(0);
  });

  it("imports mixed-validity batch via Bearer token with per-item outcomes and queue intake", async () => {
    mockAuth.mockResolvedValue(null);
    const userA = await createTestUser("import-token-a");
    const { plaintextToken } = await createApiToken(userA.id, {
      label: "External CLI",
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });

    const res = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${plaintextToken}`,
        },
        body: JSON.stringify({
          items: [
            {
              url: "https://www.linkedin.com/jobs/view/555111/?utm_source=feed",
              title: "Senior Backend Engineer",
              company: "Acme Corp",
              description:
                "Build resilient APIs in TypeScript and PostgreSQL with strong automated test coverage.",
              sourcePortal: "LinkedIn",
              externalJobId: "555111",
              location: ["Remote"],
              locationType: "REMOTE",
              jobType: "FULL_TIME",
              experienceLevel: "SENIOR",
              postedAt: "2026-12-19T12:00:00.000Z",
              salaryMin: 120000,
              salaryMax: 150000,
              currency: "USD",
              salaryPeriod: "YEARLY",
            },
            {
              url: "javascript:alert(1)",
              description:
                "Valid description length but invalid URL scheme should be rejected.",
            },
            {
              url: "https://boards.greenhouse.io/acme/jobs/777",
              description:
                "Minimal valid job posting without explicit title or company defaults cleanly.",
            },
          ],
        }),
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.summary).toEqual({
      total: 3,
      imported: 2,
      duplicate: 0,
      rejected: 1,
    });
    expect(body.results).toHaveLength(3);
    expect(body.results[0]).toMatchObject({ index: 0, status: "imported" });
    expect(body.results[1]).toMatchObject({ index: 1, status: "rejected" });
    expect(body.results[1].reason).toBeTruthy();
    expect(body.results[2]).toMatchObject({ index: 2, status: "imported" });

    const job0Id = body.results[0].jobId as string;
    const job2Id = body.results[2].jobId as string;
    jobIds.push(job0Id, job2Id);

    const dbJob0 = await prisma.jobListing.findUnique({
      where: { id: job0Id },
    });
    expect(dbJob0).not.toBeNull();
    expect(dbJob0?.origin).toBe("EXTERNAL");
    expect(dbJob0?.portalId).toBe("external");
    expect(dbJob0?.externalJobId).toMatch(/^ext-/);
    expect(dbJob0?.sourcePortalName).toBe("LinkedIn");
    expect(dbJob0?.sourceExternalId).toBe("555111");
    expect(dbJob0?.canonicalUrl).toBe(
      "https://www.linkedin.com/jobs/view/555111",
    );
    expect(dbJob0?.createdByProfileId).toBe(userA.profile!.id);
    expect(dbJob0?.classificationStatus).toBe("PENDING");
    expect(dbJob0?.isFullDescriptionFetched).toBe(true);
    expect(dbJob0?.salaryPeriod).toBe("YEARLY");

    const dbJob2 = await prisma.jobListing.findUnique({
      where: { id: job2Id },
    });
    expect(dbJob2?.title).toBe("Untitled Position");
    expect(dbJob2?.company).toBe("Unknown Company");

    // Verify no auto-favorite or application records were created
    const favCount = await prisma.jobFavorite.count({
      where: { jobListingId: { in: [job0Id, job2Id] } },
    });
    const appCount = await prisma.application.count({
      where: { jobListingId: { in: [job0Id, job2Id] } },
    });
    expect(favCount).toBe(0);
    expect(appCount).toBe(0);
  });

  it("supports NextAuth session auth and enforces 400/413 request guards", async () => {
    const userNoProfile = await createTestUser("import-no-profile", false);
    mockAuth.mockResolvedValue({
      user: { id: userNoProfile.id, email: userNoProfile.email },
    });

    const noProfileRes = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: [
            {
              url: "https://example.com/jobs/1",
              description: "Valid job description with at least twenty chars.",
            },
          ],
        }),
      }),
    );
    expect(noProfileRes.status).toBe(400);
    const noProfileBody = await noProfileRes.json();
    expect(noProfileBody.error).toBe("Profile not initialized");

    const userWithProfile = await createTestUser("import-session-user", true);
    mockAuth.mockResolvedValue({
      user: { id: userWithProfile.id, email: userWithProfile.email },
    });

    // Malformed JSON -> 400
    const badJsonRes = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{bad-json",
      }),
    );
    expect(badJsonRes.status).toBe(400);

    // Empty batch -> 400
    const emptyBatchRes = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: [] }),
      }),
    );
    expect(emptyBatchRes.status).toBe(400);

    // Oversized body -> 413
    const oversizedPayload = JSON.stringify({
      items: [
        {
          url: "https://example.com/jobs/big",
          description: "x".repeat(MAX_IMPORT_BODY_BYTES + 100),
        },
      ],
    });
    const oversizedRes = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: oversizedPayload,
      }),
    );
    expect(oversizedRes.status).toBe(413);

    // Valid session import -> 200
    const sessionOkRes = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: [
            {
              url: "https://example.com/jobs/session-ok",
              title: "Frontend Engineer",
              company: "Session Co",
              description:
                "Build accessible React and Next.js interfaces for candidates.",
            },
          ],
        }),
      }),
    );
    expect(sessionOkRes.status).toBe(200);
    const sessionBody = await sessionOkRes.json();
    expect(sessionBody.summary.imported).toBe(1);
    jobIds.push(sessionBody.results[0].jobId);
  });
});

describe("External Job Import Deduplication & Isolation (APC-59, T021)", () => {
  const userIds: string[] = [];
  const jobIds: string[] = [];

  beforeAll(() => {
    assertSafeTestDb();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
    await safeCleanup(
      "external-job-import.test.ts dedup afterEach",
      async () => {
        if (userIds.length > 0) {
          await prisma.user.deleteMany({ where: { id: { in: userIds } } });
        }
        if (jobIds.length > 0) {
          await prisma.jobListing.deleteMany({ where: { id: { in: jobIds } } });
        }
      },
    );
    jobIds.length = 0;
    userIds.length = 0;
  });

  async function createTestUser(prefix: string) {
    const user = await prisma.user.create({
      data: {
        email: makeTestEmail(prefix),
        password: "hashedpassword123",
        profile: {
          create: {
            firstName: "Dedup",
            lastName: "Tester",
          },
        },
      },
      include: { profile: true },
    });
    userIds.push(user.id);
    return user;
  }

  it("deduplicates intra-batch by canonical URL and (sourcePortal, externalJobId) keeping first valid occurrence", async () => {
    const user = await createTestUser("dedup-intra");
    mockAuth.mockResolvedValue({
      user: { id: user.id, email: user.email },
    });

    const res = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: [
            {
              url: "https://example.com/jobs/42/",
              title: "First Occurrence",
              company: "Alpha Inc",
              description:
                "First valid job description with enough length to pass validation.",
              sourcePortal: "LinkedIn",
              externalJobId: "li-42",
            },
            {
              // Same canonical URL (trailing slash + tracking param)
              url: "HTTPS://EXAMPLE.COM/jobs/42?utm_source=newsletter&fbclid=abc",
              title: "Second Occurrence URL Dup",
              company: "Beta Inc",
              description:
                "Duplicate by canonical URL should reference the first item.",
            },
            {
              // Different URL, same (sourcePortal, externalJobId) case-insensitively
              url: "https://example.com/jobs/42-mirror",
              title: "Third Occurrence SourceKey Dup",
              company: "Gamma Inc",
              description:
                "Duplicate by sourcePortal + externalJobId should reference the first item.",
              sourcePortal: "linkedin",
              externalJobId: "li-42",
            },
          ],
        }),
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.summary).toEqual({
      total: 3,
      imported: 1,
      duplicate: 2,
      rejected: 0,
    });

    const firstId = body.results[0].jobId as string;
    jobIds.push(firstId);

    expect(body.results[0]).toEqual({
      index: 0,
      status: "imported",
      jobId: firstId,
    });
    expect(body.results[1]).toMatchObject({
      index: 1,
      status: "duplicate",
      existingJobId: firstId,
      existingOrigin: "EXTERNAL",
    });
    expect(body.results[2]).toMatchObject({
      index: 2,
      status: "duplicate",
      existingJobId: firstId,
      existingOrigin: "EXTERNAL",
    });
  });

  it("deduplicates across SCRAPED, MANUAL, and prior EXTERNAL origins without overwriting user history", async () => {
    const user = await createTestUser("dedup-cross-origin");
    const profileId = user.profile!.id;
    mockAuth.mockResolvedValue({
      user: { id: user.id, email: user.email },
    });

    // 1. Existing SCRAPED listing (completed)
    const scrapedJob = await prisma.jobListing.create({
      data: {
        origin: "SCRAPED",
        portalId: "greenhouse",
        externalJobId: "gh-9001",
        url: "https://boards.greenhouse.io/acme/jobs/9001",
        canonicalUrl: "https://boards.greenhouse.io/acme/jobs/9001",
        title: "Scraped Platform Engineer",
        company: "Acme Corp",
        fullDescription: "Existing scraped job description.",
        isFullDescriptionFetched: true,
        classificationStatus: "COMPLETED",
      },
    });
    jobIds.push(scrapedJob.id);

    // 2. Existing MANUAL listing created via manualJobService (populates origin & canonicalUrl)
    const manualRes = await createManualJob(user.id, {
      title: "Manual Staff Engineer",
      company: "Manual Co",
      url: "https://jobs.lever.co/manualco/abc-123/?utm_medium=social",
      location: ["Remote"],
      fullDescription: "Original manual description edited by user.",
    });
    jobIds.push(manualRes.jobId);

    await updateManualJob(user.id, manualRes.jobId, {
      title: "Manual Staff Engineer (User Edited)",
      company: "Manual Co",
      url: "https://jobs.lever.co/manualco/abc-123/",
      location: ["Remote"],
      fullDescription: "User edited manual description must remain intact.",
    });

    const manualDbBefore = await prisma.jobListing.findUnique({
      where: { id: manualRes.jobId },
    });
    expect(manualDbBefore?.origin).toBe("MANUAL");
    expect(manualDbBefore?.canonicalUrl).toBe(
      "https://jobs.lever.co/manualco/abc-123",
    );

    // Add user history (JobAnalysis, CV, Application) on the manual job
    const analysis = await prisma.jobAnalysis.create({
      data: {
        profileId,
        jobId: manualRes.jobId,
        verdict: "CAUTION",
        justification: "Strong fit analysis",
      },
    });
    const cv = await prisma.cV.create({
      data: {
        profileId,
        jobListingId: manualRes.jobId,
        name: "Tailored Manual CV",
        snapshotData: { summary: "Tailored" },
      },
    });
    const application = await prisma.application.create({
      data: {
        cvId: cv.id,
        profileId,
        jobListingId: manualRes.jobId,
        stage: "APPLIED",
      },
    });

    // 3. Prior EXTERNAL listing
    const priorExternal = await prisma.jobListing.create({
      data: {
        origin: "EXTERNAL",
        portalId: "external",
        externalJobId: "ext-prior-1",
        sourcePortalName: "Indeed",
        sourceExternalId: "ind-77",
        url: "https://www.indeed.com/viewjob?jk=77",
        canonicalUrl: "https://www.indeed.com/viewjob?jk=77",
        title: "Prior External Job",
        company: "Prior Co",
        fullDescription: "Prior external description.",
        isFullDescriptionFetched: true,
        classificationStatus: "COMPLETED",
        createdByProfileId: profileId,
      },
    });
    jobIds.push(priorExternal.id);

    // Import batch matching all 3 origins (SCRAPED by URL, SCRAPED by sourceKey, MANUAL by URL, EXTERNAL by sourceKey)
    const res = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: [
            {
              url: "https://boards.greenhouse.io/acme/jobs/9001/?ref=email",
              title: "Overwrite Attempt Scraped",
              company: "Other Co",
              description:
                "Should match SCRAPED by canonicalUrl and not overwrite.",
            },
            {
              url: "https://boards.greenhouse.io/acme/jobs/9001-different-path",
              title: "Overwrite Attempt Scraped SourceKey",
              company: "Other Co",
              description:
                "Should match SCRAPED by (sourcePortal, externalJobId) case-insensitively.",
              sourcePortal: "Greenhouse",
              externalJobId: "gh-9001",
            },
            {
              url: "https://jobs.lever.co/manualco/abc-123?gclid=xyz",
              title: "Overwrite Attempt Manual",
              company: "Evil Co",
              description:
                "Should match MANUAL by canonicalUrl and preserve all user history.",
            },
            {
              url: "https://www.indeed.com/other-path",
              title: "Overwrite Attempt Prior External",
              company: "Evil Co",
              description:
                "Should match prior EXTERNAL by (sourcePortal, externalJobId).",
              sourcePortal: "indeed",
              externalJobId: "ind-77",
            },
          ],
        }),
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.summary).toEqual({
      total: 4,
      imported: 0,
      duplicate: 4,
      rejected: 0,
    });
    expect(body.results[0]).toMatchObject({
      index: 0,
      status: "duplicate",
      existingJobId: scrapedJob.id,
      existingOrigin: "SCRAPED",
    });
    expect(body.results[1]).toMatchObject({
      index: 1,
      status: "duplicate",
      existingJobId: scrapedJob.id,
      existingOrigin: "SCRAPED",
    });
    expect(body.results[2]).toMatchObject({
      index: 2,
      status: "duplicate",
      existingJobId: manualRes.jobId,
      existingOrigin: "MANUAL",
    });
    expect(body.results[3]).toMatchObject({
      index: 3,
      status: "duplicate",
      existingJobId: priorExternal.id,
      existingOrigin: "EXTERNAL",
    });

    // Confirm existing listings & user history remain completely untouched
    const scrapedAfter = await prisma.jobListing.findUnique({
      where: { id: scrapedJob.id },
    });
    expect(scrapedAfter?.title).toBe("Scraped Platform Engineer");
    expect(scrapedAfter?.classificationStatus).toBe("COMPLETED");

    const manualAfter = await prisma.jobListing.findUnique({
      where: { id: manualRes.jobId },
    });
    expect(manualAfter?.title).toBe("Manual Staff Engineer (User Edited)");
    expect(manualAfter?.fullDescription).toBe(
      "User edited manual description must remain intact.",
    );
    expect(manualAfter?.classificationStatus).toBe("COMPLETED");

    const favAfter = await prisma.jobFavorite.findUnique({
      where: {
        profileId_jobListingId: { profileId, jobListingId: manualRes.jobId },
      },
    });
    const analysisAfter = await prisma.jobAnalysis.findUnique({
      where: { id: analysis.id },
    });
    const cvAfter = await prisma.cV.findUnique({ where: { id: cv.id } });
    const appAfter = await prisma.application.findUnique({
      where: { id: application.id },
    });
    expect(favAfter).not.toBeNull();
    expect(analysisAfter?.justification).toBe("Strong fit analysis");
    expect(cvAfter?.name).toBe("Tailored Manual CV");
    expect(appAfter?.stage).toBe("APPLIED");

    const externalAfter = await prisma.jobListing.findUnique({
      where: { id: priorExternal.id },
    });
    expect(externalAfter?.title).toBe("Prior External Job");
    expect(externalAfter?.classificationStatus).toBe("COMPLETED");
  });

  it("isolates EXTERNAL and MANUAL listings across users during deduplication", async () => {
    const userA = await createTestUser("dedup-iso-a");
    const userB = await createTestUser("dedup-iso-b");

    // User A imports a job
    mockAuth.mockResolvedValue({
      user: { id: userA.id, email: userA.email },
    });
    const resA = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: [
            {
              url: "https://example.com/jobs/private-99",
              title: "Private Job A",
              company: "Private Co",
              description:
                "Private job imported by User A should not block User B.",
              sourcePortal: "LinkedIn",
              externalJobId: "priv-99",
            },
          ],
        }),
      }),
    );
    expect(resA.status).toBe(200);
    const bodyA = await resA.json();
    expect(bodyA.summary.imported).toBe(1);
    const jobAId = bodyA.results[0].jobId as string;
    jobIds.push(jobAId);

    // User B imports the exact same URL and (sourcePortal, externalJobId)
    mockAuth.mockResolvedValue({
      user: { id: userB.id, email: userB.email },
    });
    const resB = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: [
            {
              url: "https://example.com/jobs/private-99?utm_source=share",
              title: "Private Job B",
              company: "Private Co",
              description:
                "User B must be able to import the same external job privately.",
              sourcePortal: "LinkedIn",
              externalJobId: "priv-99",
            },
          ],
        }),
      }),
    );
    expect(resB.status).toBe(200);
    const bodyB = await resB.json();
    expect(bodyB.summary).toEqual({
      total: 1,
      imported: 1,
      duplicate: 0,
      rejected: 0,
    });
    const jobBId = bodyB.results[0].jobId as string;
    jobIds.push(jobBId);
    expect(jobBId).not.toBe(jobAId);

    // User B re-importing the same job DOES deduplicate against User B's own EXTERNAL listing
    const resB2 = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: [
            {
              url: "https://example.com/jobs/private-99",
              description:
                "Second import by User B should deduplicate against User B's own listing.",
            },
          ],
        }),
      }),
    );
    expect(resB2.status).toBe(200);
    const bodyB2 = await resB2.json();
    expect(bodyB2.summary.duplicate).toBe(1);
    expect(bodyB2.results[0].existingJobId).toBe(jobBId);
  });

  it("handles P2002 race condition by re-querying existing duplicate match", async () => {
    const user = await createTestUser("dedup-p2002");
    const profileId = user.profile!.id;

    // Seed an existing SCRAPED job whose canonicalUrl differs slightly or simulates
    // a concurrent insert that landed between prefetch and create
    const existing = await prisma.jobListing.create({
      data: {
        origin: "SCRAPED",
        portalId: "ashby",
        externalJobId: "ashby-55",
        url: "https://jobs.ashbyhq.com/acme/55",
        canonicalUrl: null, // Not matched in initial prefetch
        title: "Race Condition Job",
        company: "Acme",
        fullDescription: "Existing listing",
        isFullDescriptionFetched: true,
        classificationStatus: "COMPLETED",
      },
    });
    jobIds.push(existing.id);

    jest
      .spyOn(prisma.jobListing, "create")
      .mockImplementationOnce((async () => {
        // Simulate concurrent writer setting canonicalUrl just before throwing P2002
        await prisma.jobListing.update({
          where: { id: existing.id },
          data: { canonicalUrl: "https://jobs.ashbyhq.com/acme/55" },
        });
        throw new Prisma.PrismaClientKnownRequestError(
          "Unique constraint failed",
          {
            code: "P2002",
            clientVersion: "7.0.0",
          },
        );
      }) as never);

    const result = await importExternalJobs(
      [
        {
          url: "https://jobs.ashbyhq.com/acme/55",
          description:
            "Concurrent import should recover cleanly from P2002 and report duplicate.",
        },
      ],
      profileId,
      "session",
    );

    expect(result.summary).toEqual({
      total: 1,
      imported: 0,
      duplicate: 1,
      rejected: 0,
    });
    expect(result.results[0]).toMatchObject({
      index: 0,
      status: "duplicate",
      existingJobId: existing.id,
      existingOrigin: "SCRAPED",
    });
  });
});

describe("Portal JSON Upload Flow (APC-59, T024)", () => {
  const userIds: string[] = [];
  const jobIds: string[] = [];

  beforeAll(() => {
    assertSafeTestDb();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
    await safeCleanup(
      "external-job-import.test.ts portal upload afterEach",
      async () => {
        if (userIds.length > 0) {
          await prisma.user.deleteMany({ where: { id: { in: userIds } } });
        }
        if (jobIds.length > 0) {
          await prisma.jobListing.deleteMany({ where: { id: { in: jobIds } } });
        }
      },
    );
    jobIds.length = 0;
    userIds.length = 0;
  });

  async function createTestUser(prefix: string, withProfile = true) {
    const user = await prisma.user.create({
      data: {
        email: makeTestEmail(prefix),
        password: "hashedpassword123",
        ...(withProfile
          ? {
              profile: {
                create: {
                  firstName: "Portal",
                  lastName: "Uploader",
                },
              },
            }
          : {}),
      },
      include: { profile: true },
    });
    userIds.push(user.id);
    return user;
  }

  it("processes session-authenticated portal upload with identical validation, dedup, and queue rules", async () => {
    const user = await createTestUser("portal-upload-mixed");
    const profileId = user.profile!.id;

    mockAuth.mockResolvedValue({ user: { id: user.id } });

    const scrapedJob = await prisma.jobListing.create({
      data: {
        origin: "SCRAPED",
        portalId: "remoteok",
        externalJobId: "rok-777",
        url: "https://remoteok.com/remote-jobs/777",
        canonicalUrl: "https://remoteok.com/remote-jobs/777",
        title: "Existing Scraped Role",
        company: "RemoteCo",
        fullDescription: "Existing scraped role description.",
        isFullDescriptionFetched: true,
        classificationStatus: "COMPLETED",
      },
    });
    jobIds.push(scrapedJob.id);

    const res = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: [
            {
              url: "https://boards.greenhouse.io/acme/jobs/101?utm_source=portal",
              title: "Staff Platform Engineer",
              company: "Acme Corp",
              description:
                "Design resilient Kubernetes and PostgreSQL services for our platform.",
              sourcePortal: "Greenhouse",
              externalJobId: "101",
            },
            {
              url: "https://remoteok.com/remote-jobs/777?ref=newsletter",
              title: "Duplicate Scraped Role",
              description:
                "Should deduplicate against existing SCRAPED listing.",
            },
            {
              url: "javascript:alert(1)",
              title: "Invalid URL Role",
              description: "Invalid URL scheme should be rejected cleanly.",
            },
          ],
        }),
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.summary).toEqual({
      total: 3,
      imported: 1,
      duplicate: 1,
      rejected: 1,
    });
    expect(body.results).toHaveLength(3);
    expect(body.results[0]).toMatchObject({
      index: 0,
      status: "imported",
    });
    expect(body.results[1]).toMatchObject({
      index: 1,
      status: "duplicate",
      existingJobId: scrapedJob.id,
      existingOrigin: "SCRAPED",
    });
    expect(body.results[2]).toMatchObject({
      index: 2,
      status: "rejected",
    });

    const createdJobId = body.results[0].jobId as string;
    jobIds.push(createdJobId);

    const persisted = await prisma.jobListing.findUnique({
      where: { id: createdJobId },
    });
    expect(persisted).not.toBeNull();
    expect(persisted?.origin).toBe("EXTERNAL");
    expect(persisted?.portalId).toBe("external");
    expect(persisted?.sourcePortalName).toBe("Greenhouse");
    expect(persisted?.sourceExternalId).toBe("101");
    expect(persisted?.createdByProfileId).toBe(profileId);
    expect(persisted?.classificationStatus).toBe("PENDING");
    expect(persisted?.isFullDescriptionFetched).toBe(true);

    const favorites = await prisma.jobFavorite.count({
      where: { jobListingId: createdJobId },
    });
    const applications = await prisma.application.count({
      where: { jobListingId: createdJobId },
    });
    expect(favorites).toBe(0);
    expect(applications).toBe(0);
  });

  it("handles malformed JSON, invalid batch structure, oversized body, and missing profile under session auth", async () => {
    const user = await createTestUser("portal-upload-malformed", true);
    mockAuth.mockResolvedValue({ user: { id: user.id } });

    // 1. Malformed JSON
    const badJsonRes = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{ malformed json",
      }),
    );
    expect(badJsonRes.status).toBe(400);
    expect(await badJsonRes.json()).toEqual({ error: "Invalid JSON" });

    // 2. Missing items array
    const missingItemsRes = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobs: [] }),
      }),
    );
    expect(missingItemsRes.status).toBe(400);
    const missingItemsBody = await missingItemsRes.json();
    expect(missingItemsBody.error).toBe("Validation failed");

    // 3. Empty items array
    const emptyItemsRes = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: [] }),
      }),
    );
    expect(emptyItemsRes.status).toBe(400);

    // 4. Oversized payload (> 2 MB)
    const oversizedRes = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": String(MAX_IMPORT_BODY_BYTES + 1),
        },
        body: JSON.stringify({ items: [] }),
      }),
    );
    expect(oversizedRes.status).toBe(413);

    // 5. Session user without initialized UserProfile
    const noProfileUser = await createTestUser(
      "portal-upload-no-profile",
      false,
    );
    mockAuth.mockResolvedValue({ user: { id: noProfileUser.id } });

    const noProfileRes = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: [
            {
              url: "https://example.com/jobs/no-profile",
              description: "Valid description for missing profile test.",
            },
          ],
        }),
      }),
    );
    expect(noProfileRes.status).toBe(400);
    expect(await noProfileRes.json()).toEqual({
      error: "Profile not initialized",
    });
  });
});

describe("Private EXTERNAL Job Visibility, Origin/Status DTO & No Auto-Favorite (APC-59, T029)", () => {
  const userIds: string[] = [];
  const jobIds: string[] = [];

  beforeAll(() => {
    assertSafeTestDb();
  });

  afterEach(async () => {
    jest.clearAllMocks();
    resetRateLimiter();
    await safeCleanup(
      "external-job-import.test.ts T029 afterEach",
      async () => {
        if (userIds.length > 0) {
          await prisma.user.deleteMany({ where: { id: { in: userIds } } });
        }
        if (jobIds.length > 0) {
          await prisma.jobListing.deleteMany({ where: { id: { in: jobIds } } });
        }
      },
    );
    jobIds.length = 0;
    userIds.length = 0;
  });

  async function createTestUser(prefix: string) {
    const user = await prisma.user.create({
      data: {
        email: makeTestEmail(prefix),
        password: "hashedpassword123",
        profile: {
          create: {
            firstName: "Visibility",
            lastName: "Tester",
          },
        },
      },
      include: { profile: true },
    });
    userIds.push(user.id);
    return user;
  }

  it("returns User A's EXTERNAL jobs (PENDING/COMPLETED/FAILED) to User A only, hides them from User B, and creates zero favorites/applications", async () => {
    const userA = await createTestUser("ext-vis-a");
    const userB = await createTestUser("ext-vis-b");
    const profileAId = userA.profile!.id;

    // 1. User A imports a fresh EXTERNAL job (starts as PENDING)
    mockAuth.mockResolvedValue({ user: { id: userA.id } });
    const importRes = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: [
            {
              url: "https://www.linkedin.com/jobs/view/998877",
              title: "Staff Platform Engineer",
              company: "CloudScale",
              description:
                "Building resilient Kubernetes and PostgreSQL platforms at scale.",
              sourcePortal: "LinkedIn",
              externalJobId: "998877",
            },
          ],
        }),
      }),
    );
    expect(importRes.status).toBe(200);
    const importBody = await importRes.json();
    expect(importBody.summary).toEqual({
      total: 1,
      imported: 1,
      duplicate: 0,
      rejected: 0,
    });
    const pendingJobId = importBody.results[0].jobId as string;
    jobIds.push(pendingJobId);

    // 2. Create COMPLETED and FAILED EXTERNAL jobs for User A, plus a SCRAPED and a MANUAL job
    const completedExt = await prisma.jobListing.create({
      data: {
        portalId: "external",
        externalJobId: `ext-completed-${Date.now()}`,
        origin: "EXTERNAL",
        sourcePortalName: "Wellfound",
        sourceExternalId: "wf-1",
        createdByProfileId: profileAId,
        title: "Principal Backend Engineer",
        company: "StartupX",
        url: "https://wellfound.com/jobs/wf-1",
        canonicalUrl: "https://wellfound.com/jobs/wf-1",
        isFullDescriptionFetched: true,
        fullDescription: "Backend architecture role.",
        classificationStatus: "COMPLETED",
      },
    });
    const failedExt = await prisma.jobListing.create({
      data: {
        portalId: "external",
        externalJobId: `ext-failed-${Date.now()}`,
        origin: "EXTERNAL",
        sourcePortalName: "Indeed",
        sourceExternalId: "ind-1",
        createdByProfileId: profileAId,
        title: "Site Reliability Engineer",
        company: "OpsCorp",
        url: "https://www.indeed.com/viewjob?jk=ind-1",
        canonicalUrl: "https://www.indeed.com/viewjob?jk=ind-1",
        isFullDescriptionFetched: true,
        fullDescription: "SRE role.",
        classificationStatus: "FAILED",
        classificationError: "LLM gateway timeout",
      },
    });
    const scrapedJob = await prisma.jobListing.create({
      data: {
        portalId: "remoteok",
        externalJobId: `rok-vis-${Date.now()}`,
        origin: "SCRAPED",
        title: "Shared Scraped Engineer",
        company: "RemoteCo",
        url: "https://remoteok.com/remote-jobs/shared-vis",
        canonicalUrl: "https://remoteok.com/remote-jobs/shared-vis",
        isFullDescriptionFetched: true,
        fullDescription: "Scraped job.",
        classificationStatus: "COMPLETED",
      },
    });
    const manualJob = await createManualJob(userA.id, {
      url: "https://example.com/jobs/manual-hidden-from-feed",
      title: "Private Manual Job",
      company: "ManualCo",
      location: ["Remote"],
      fullDescription: "Manual entry should stay excluded from GET /api/jobs.",
    });
    jobIds.push(completedExt.id, failedExt.id, scrapedJob.id, manualJob.jobId);

    // 3. User A calls GET /api/jobs
    mockAuth.mockResolvedValue({ user: { id: userA.id } });
    const resA = await getJobsRoute(
      new Request("http://localhost:3100/api/jobs?days=30&limit=50"),
    );
    expect(resA.status).toBe(200);
    const jobsA = (await resA.json()) as Array<Record<string, unknown>>;

    const byIdA = new Map(jobsA.map((j) => [j.id as string, j]));
    expect(byIdA.has(pendingJobId)).toBe(true);
    expect(byIdA.has(completedExt.id)).toBe(true);
    expect(byIdA.has(failedExt.id)).toBe(true);
    expect(byIdA.has(scrapedJob.id)).toBe(true);
    expect(byIdA.has(manualJob.jobId)).toBe(false);

    expect(byIdA.get(pendingJobId)).toMatchObject({
      origin: "EXTERNAL",
      sourcePortalName: "LinkedIn",
      url: "https://www.linkedin.com/jobs/view/998877",
      classificationStatus: "PENDING",
      classificationError: null,
      favorite: false,
    });
    expect(byIdA.get(completedExt.id)).toMatchObject({
      origin: "EXTERNAL",
      sourcePortalName: "Wellfound",
      classificationStatus: "COMPLETED",
      classificationError: null,
      favorite: false,
    });
    expect(byIdA.get(failedExt.id)).toMatchObject({
      origin: "EXTERNAL",
      sourcePortalName: "Indeed",
      classificationStatus: "FAILED",
      classificationError: "Job classification failed. Please try again later.",
      favorite: false,
    });
    expect(byIdA.get(scrapedJob.id)).toMatchObject({
      origin: "SCRAPED",
      sourcePortalName: null,
      classificationStatus: "COMPLETED",
      classificationError: null,
    });

    // 4. User B calls GET /api/jobs -> sees SCRAPED, sees ZERO of User A's EXTERNAL jobs
    mockAuth.mockResolvedValue({ user: { id: userB.id } });
    const resB = await getJobsRoute(
      new Request("http://localhost:3100/api/jobs?days=30&limit=50"),
    );
    expect(resB.status).toBe(200);
    const jobsB = (await resB.json()) as Array<Record<string, unknown>>;
    const idsB = new Set(jobsB.map((j) => j.id as string));

    expect(idsB.has(pendingJobId)).toBe(false);
    expect(idsB.has(completedExt.id)).toBe(false);
    expect(idsB.has(failedExt.id)).toBe(false);
    expect(idsB.has(manualJob.jobId)).toBe(false);
    expect(idsB.has(scrapedJob.id)).toBe(true);

    // 5. Verify zero JobFavorite or Application rows were auto-created for User A's EXTERNAL jobs
    const [favoritesCount, applicationsCount] = await Promise.all([
      prisma.jobFavorite.count({
        where: {
          profileId: profileAId,
          jobListingId: { in: [pendingJobId, completedExt.id, failedExt.id] },
        },
      }),
      prisma.application.count({
        where: {
          profileId: profileAId,
          jobListingId: { in: [pendingJobId, completedExt.id, failedExt.id] },
        },
      }),
    ]);
    expect(favoritesCount).toBe(0);
    expect(applicationsCount).toBe(0);
  });

  it("supports full candidate workflow parity for EXTERNAL jobs and enforces 403 cross-user guards (T030-T034)", async () => {
    const owner = await createTestUser("ext-workflow-owner");
    const intruder = await createTestUser("ext-workflow-intruder");
    const ownerProfileId = owner.profile!.id;

    // 1. Owner imports an EXTERNAL job
    mockAuth.mockResolvedValue({ user: { id: owner.id } });
    const importRes = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: [
            {
              url: "https://www.linkedin.com/jobs/view/777888",
              title: "Staff Platform Engineer",
              company: "ParityCorp",
              description:
                "Lead platform reliability, PostgreSQL scaling, and API security.",
              sourcePortal: "LinkedIn",
              externalJobId: "777888",
            },
          ],
        }),
      }),
    );
    expect(importRes.status).toBe(200);
    const importData = await importRes.json();
    const extJobId = importData.results[0].jobId as string;
    jobIds.push(extJobId);

    // 2. Owner can fetch GET /api/jobs/[id], favorite, check analyze, create CV, and apply
    const ownerGetRes = await getJobByIdRoute(
      new Request(`http://localhost:3100/api/jobs/${extJobId}`),
      { params: Promise.resolve({ id: extJobId }) },
    );
    expect(ownerGetRes.status).toBe(200);
    const ownerGetData = await ownerGetRes.json();
    expect(ownerGetData).toMatchObject({
      id: extJobId,
      origin: "EXTERNAL",
      isOwner: true,
    });

    const ownerFavRes = await favoriteJobRoute(
      new Request(`http://localhost:3100/api/jobs/${extJobId}/favorite`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ favorite: true }),
      }),
      { params: Promise.resolve({ id: extJobId }) },
    );
    expect(ownerFavRes.status).toBe(200);
    expect(await ownerFavRes.json()).toMatchObject({
      jobListingId: extJobId,
      favorite: true,
    });

    // Seed cached JobAnalysis so we verify GET /analyze without invoking live LLM
    await prisma.jobAnalysis.create({
      data: {
        profileId: ownerProfileId,
        jobId: extJobId,
        strengths: ["PostgreSQL"],
        weaknesses: [],
        missingSkills: [],
        verdict: "APPLY",
        justification: "Strong alignment with platform engineering.",
      },
    });
    const ownerAnalyzeGetRes = await getAnalyzeJobRoute(
      new Request(`http://localhost:3100/api/jobs/${extJobId}/analyze`),
      { params: Promise.resolve({ id: extJobId }) },
    );
    expect(ownerAnalyzeGetRes.status).toBe(200);
    expect(await ownerAnalyzeGetRes.json()).toMatchObject({
      cached: true,
      analysis: { verdict: "APPLY" },
    });

    const ownerAnalyzePostRes = await postAnalyzeJobRoute(
      new Request(`http://localhost:3100/api/jobs/${extJobId}/analyze`, {
        method: "POST",
      }),
      { params: Promise.resolve({ id: extJobId }) },
    );
    expect(ownerAnalyzePostRes.status).toBe(200);

    // Create tailored CV and mark as applied (Application Tracker parity)
    const createCvRes = await createCvRoute(
      new Request("http://localhost:3100/api/cv", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobListingId: extJobId }),
      }),
    );
    expect(createCvRes.status).toBe(201);
    const cvData = await createCvRes.json();
    const cvId = cvData.id as string;

    const ownerCvStatusDraft = await getJobCvRoute(
      new Request(`http://localhost:3100/api/jobs/${extJobId}/cv`),
      { params: Promise.resolve({ id: extJobId }) },
    );
    expect(ownerCvStatusDraft.status).toBe(200);
    expect(await ownerCvStatusDraft.json()).toEqual({
      status: "draft",
      cvId,
    });

    const applyRes = await applyCvRoute(
      new Request(`http://localhost:3100/api/cv/${cvId}/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ cvId }) },
    );
    expect(applyRes.status).toBe(200);

    const ownerCvStatusApplied = await getJobCvRoute(
      new Request(`http://localhost:3100/api/jobs/${extJobId}/cv`),
      { params: Promise.resolve({ id: extJobId }) },
    );
    expect(ownerCvStatusApplied.status).toBe(200);
    expect(await ownerCvStatusApplied.json()).toEqual({
      status: "applied",
      cvId,
    });

    // 3. Cross-user 403 guards: intruder is denied across every workflow endpoint
    mockAuth.mockResolvedValue({ user: { id: intruder.id } });

    const intruderGet = await getJobByIdRoute(
      new Request(`http://localhost:3100/api/jobs/${extJobId}`),
      { params: Promise.resolve({ id: extJobId }) },
    );
    expect(intruderGet.status).toBe(403);

    const intruderFav = await favoriteJobRoute(
      new Request(`http://localhost:3100/api/jobs/${extJobId}/favorite`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ favorite: true }),
      }),
      { params: Promise.resolve({ id: extJobId }) },
    );
    expect(intruderFav.status).toBe(403);

    const intruderAnalyzeGet = await getAnalyzeJobRoute(
      new Request(`http://localhost:3100/api/jobs/${extJobId}/analyze`),
      { params: Promise.resolve({ id: extJobId }) },
    );
    expect(intruderAnalyzeGet.status).toBe(403);

    const intruderAnalyzePost = await postAnalyzeJobRoute(
      new Request(`http://localhost:3100/api/jobs/${extJobId}/analyze`, {
        method: "POST",
      }),
      { params: Promise.resolve({ id: extJobId }) },
    );
    expect(intruderAnalyzePost.status).toBe(403);

    const intruderJobCv = await getJobCvRoute(
      new Request(`http://localhost:3100/api/jobs/${extJobId}/cv`),
      { params: Promise.resolve({ id: extJobId }) },
    );
    expect(intruderJobCv.status).toBe(403);

    const intruderCreateCv = await createCvRoute(
      new Request("http://localhost:3100/api/cv", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobListingId: extJobId }),
      }),
    );
    expect(intruderCreateCv.status).toBe(403);
  });

  it("enforces purgeExpiredOrphanJobs retention parity for EXTERNAL jobs (T034)", async () => {
    const owner = await createTestUser("ext-retention");
    const ownerProfileId = owner.profile!.id;
    const fiftyDaysAgo = new Date(Date.now() - 50 * 24 * 60 * 60 * 1000);

    const makeExpiredExternal = async (
      suffix: string,
      classificationStatus: "PENDING" | "COMPLETED" = "PENDING",
    ) => {
      const row = await prisma.jobListing.create({
        data: {
          portalId: "external",
          externalJobId: `ext-ret-${suffix}`,
          origin: "EXTERNAL",
          createdByProfileId: ownerProfileId,
          sourcePortalName: "LinkedIn",
          title: `Expired External ${suffix}`,
          company: "RetentionCo",
          url: `https://example.com/jobs/ext-ret-${suffix}`,
          canonicalUrl: `https://example.com/jobs/ext-ret-${suffix}`,
          fullDescription: "Expired external job for retention parity.",
          classificationStatus,
          postedAt: fiftyDaysAgo,
          createdAt: fiftyDaysAgo,
        },
      });
      jobIds.push(row.id);
      return row;
    };

    const orphanPendingExt = await makeExpiredExternal(
      "orphan-pending",
      "PENDING",
    );
    const orphanCompletedExt = await makeExpiredExternal(
      "orphan-completed",
      "COMPLETED",
    );
    const favProtectedExt = await makeExpiredExternal("fav", "COMPLETED");
    const analysisProtectedExt = await makeExpiredExternal(
      "analysis",
      "COMPLETED",
    );
    const cvProtectedExt = await makeExpiredExternal("cv", "COMPLETED");
    const appProtectedExt = await makeExpiredExternal("app", "COMPLETED");

    await prisma.jobFavorite.create({
      data: { profileId: ownerProfileId, jobListingId: favProtectedExt.id },
    });
    await prisma.jobAnalysis.create({
      data: {
        profileId: ownerProfileId,
        jobId: analysisProtectedExt.id,
        strengths: ["TypeScript"],
        weaknesses: [],
        missingSkills: [],
        verdict: "APPLY",
        justification: "Protected by JobAnalysis.",
      },
    });
    const protectedCv = await prisma.cV.create({
      data: {
        profileId: ownerProfileId,
        jobListingId: cvProtectedExt.id,
        name: "Protected External CV",
        status: "DRAFT",
        snapshotData: {},
      },
    });
    // Also add a favorite on cvProtectedExt, then remove it before purge to verify
    // the remaining CV record still protects the listing.
    await prisma.jobFavorite.create({
      data: { profileId: ownerProfileId, jobListingId: cvProtectedExt.id },
    });
    await prisma.jobFavorite.delete({
      where: {
        profileId_jobListingId: {
          profileId: ownerProfileId,
          jobListingId: cvProtectedExt.id,
        },
      },
    });

    const appCv = await prisma.cV.create({
      data: {
        profileId: ownerProfileId,
        jobListingId: appProtectedExt.id,
        name: "Applied External CV",
        status: "APPLIED",
        snapshotData: {},
      },
    });
    await prisma.application.create({
      data: {
        profileId: ownerProfileId,
        jobListingId: appProtectedExt.id,
        cvId: appCv.id,
        stage: "APPLIED",
      },
    });
    expect(protectedCv.id).toBeTruthy();

    await purgeExpiredOrphanJobs(45);

    const [
      orphanPendingAfter,
      orphanCompletedAfter,
      favAfter,
      analysisAfter,
      cvAfter,
      appAfter,
    ] = await Promise.all([
      prisma.jobListing.findUnique({ where: { id: orphanPendingExt.id } }),
      prisma.jobListing.findUnique({ where: { id: orphanCompletedExt.id } }),
      prisma.jobListing.findUnique({ where: { id: favProtectedExt.id } }),
      prisma.jobListing.findUnique({ where: { id: analysisProtectedExt.id } }),
      prisma.jobListing.findUnique({ where: { id: cvProtectedExt.id } }),
      prisma.jobListing.findUnique({ where: { id: appProtectedExt.id } }),
    ]);

    expect(orphanPendingAfter).toBeNull();
    expect(orphanCompletedAfter).toBeNull();
    expect(favAfter).not.toBeNull();
    expect(analysisAfter).not.toBeNull();
    expect(cvAfter).not.toBeNull();
    expect(appAfter).not.toBeNull();
  });

  it("enforces per-user (30/1m) and failed-auth per-IP (60/15m) rate limits, streaming 413, and external_job_access_denied audit log (T035)", async () => {
    const userA = await createTestUser("ratelimit-a");
    const userB = await createTestUser("ratelimit-b");

    // 1. Per-user 30/1m rate limit on POST /api/jobs/import
    mockAuth.mockResolvedValue({ user: { id: userA.id } });
    for (let i = 0; i < 30; i++) {
      const res = await importJobsRoute(
        new Request("http://localhost:3100/api/jobs/import", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // Empty items fails Zod validation (400) after passing auth & user rate limit
          body: JSON.stringify({ items: [] }),
        }),
      );
      expect(res.status).toBe(400);
    }

    const overLimitRes = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: [] }),
      }),
    );
    expect(overLimitRes.status).toBe(429);

    // 2. Failed-auth 60/15m per-IP rate limit on POST /api/jobs/import
    mockAuth.mockResolvedValue(null);
    for (let i = 0; i < 60; i++) {
      const res = await importJobsRoute(
        new Request("http://localhost:3100/api/jobs/import", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-forwarded-for": "203.0.113.42",
          },
          body: JSON.stringify({ items: [] }),
        }),
      );
      expect(res.status).toBe(401);
    }

    const blockedIpRes = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "203.0.113.42",
        },
        body: JSON.stringify({ items: [] }),
      }),
    );
    expect(blockedIpRes.status).toBe(429);

    // 3. Streaming 413 when Content-Length header is omitted
    mockAuth.mockResolvedValue({ user: { id: userB.id } });
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk = new Uint8Array(600 * 1024).fill(97); // 'a'
        for (let i = 0; i < 4; i++) {
          controller.enqueue(chunk); // 2.4 MB total > MAX_IMPORT_BODY_BYTES
        }
        controller.close();
      },
    });
    const streamRes = await importJobsRoute(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: stream,
        duplex: "half",
      } as RequestInit),
    );
    expect(streamRes.status).toBe(413);

    // 4. external_job_access_denied structured Winston audit log on 403 denial
    const imported = await importExternalJobs(
      [
        {
          sourcePortal: "LinkedIn",
          externalJobId: `audit-ext-${Date.now()}`,
          title: "Private Audit Job",
          company: "AuditCo",
          url: "https://www.linkedin.com/jobs/view/audit-123",
          description:
            "Audit description for private external job listing access control verification.",
        },
      ],
      userA.profile!.id,
      "api_token",
    );
    const outcome = imported.results[0];
    expect(outcome.status).toBe("imported");
    if (outcome.status !== "imported") {
      throw new Error("Expected imported outcome");
    }
    const jobId = outcome.jobId;
    jobIds.push(jobId);

    const warnSpy = jest.spyOn(logger, "warn");
    mockAuth.mockResolvedValue({ user: { id: userB.id } });
    const deniedRes = await getJobByIdRoute(
      new Request(`http://localhost:3100/api/jobs/${jobId}`),
      { params: Promise.resolve({ id: jobId }) },
    );
    expect(deniedRes.status).toBe(403);
    expect(warnSpy).toHaveBeenCalledWith("external_job_access_denied", {
      profileId: userB.profile!.id,
      jobId,
      origin: "EXTERNAL",
    });
    warnSpy.mockRestore();
  });
});
