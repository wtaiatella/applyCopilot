/**
 * @jest-environment node
 */
import "dotenv/config";
import { assertSafeTestDb } from "./helpers/assert-safe-test-db";
import { prisma, pool } from "@/lib/db/prisma";
import { auth } from "@/lib/auth/auth";
import { createApiToken, revokeApiToken } from "@/services/apiTokenService";
import {
  MAX_IMPORT_BODY_BYTES,
  POST as importJobsRoute,
} from "@/app/api/jobs/import/route";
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
    await safeCleanup("external-job-import.test.ts afterEach", async () => {
      if (jobIds.length > 0) {
        await prisma.jobListing.deleteMany({ where: { id: { in: jobIds } } });
      }
      if (userIds.length > 0) {
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      }
    });
    jobIds.length = 0;
    userIds.length = 0;
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await pool.end();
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
