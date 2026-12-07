/**
 * @jest-environment node
 */
import "dotenv/config";
import { assertSafeTestDb } from "./helpers/assert-safe-test-db";
import { prisma, pool } from "@/lib/db/prisma";
import { purgeExpiredOrphanJobs } from "@/services/jobCleanupService";
import {
  deleteJobListingsWithChildren,
  safeCleanup,
} from "./helpers/test-fixtures";
import {
  createFixtureUser,
  createListing,
  daysAgo,
  engageListing,
} from "./helpers/job-cleanup-fixtures";

const PORTAL = "cleanup-restrict-race-portal";

describe("FK Restrict backstop for listing deletion (APC-53, FR-11, AC-4)", () => {
  const listingIds: string[] = [];
  const userIds: string[] = [];

  beforeAll(() => {
    assertSafeTestDb();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await safeCleanup("jobCleanup.restrict-race afterEach", async () => {
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      await deleteJobListingsWithChildren(listingIds);
    });
    listingIds.length = 0;
    userIds.length = 0;
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await pool.end();
  });

  it("the database refuses a direct delete of an engaged listing (all four engagement types)", async () => {
    const { userId, profileId } = await createFixtureUser("restrict-direct");
    userIds.push(userId);

    const expectedConstraintByKind: Record<
      "favorite" | "analysis" | "application" | "cv",
      RegExp
    > = {
      favorite: /JobFavorite_jobListingId_fkey/,
      analysis: /JobAnalysis_jobId_fkey/,
      application: /(Application|CV)_jobListingId_fkey/,
      cv: /CV_jobListingId_fkey/,
    };

    for (const kind of ["favorite", "analysis", "application", "cv"] as const) {
      const listing = await createListing({
        portalId: PORTAL,
        postedAt: daysAgo(100),
      });
      listingIds.push(listing.id);
      // A fresh profile-unique pair per kind: use one listing per kind.
      await engageListing(kind, profileId, listing.id);

      await expect(
        prisma.jobListing.delete({ where: { id: listing.id } }),
      ).rejects.toMatchObject({
        code: "P2003",
        message: expect.stringMatching(expectedConstraintByKind[kind]),
      });
      expect(
        await prisma.jobListing.findUnique({ where: { id: listing.id } }),
      ).not.toBeNull();
    }
  });

  it("a favorite inserted after candidate selection keeps the listing alive and increments skippedProtectedRace", async () => {
    const { userId, profileId } = await createFixtureUser("restrict-race");
    userIds.push(userId);
    const racing = await createListing({
      portalId: PORTAL,
      postedAt: daysAgo(100),
    });
    const orphan = await createListing({
      portalId: PORTAL,
      postedAt: daysAgo(100),
    });
    listingIds.push(racing.id, orphan.id);

    // Engagement arrives after the candidate query returned and before the delete runs.
    const originalFindMany = prisma.jobListing.findMany.bind(prisma.jobListing);
    jest
      .spyOn(prisma.jobListing, "findMany")
      .mockImplementationOnce(((args: never) =>
        (originalFindMany(args) as Promise<unknown>).then(async (rows) => {
          await engageListing("favorite", profileId, racing.id);
          return rows;
        })) as never);

    // Simulate the in-statement race: the chunk delete runs WITHOUT the application guards,
    // so only the database RESTRICT constraint protects the engaged listing.
    const originalDeleteMany = prisma.jobListing.deleteMany.bind(
      prisma.jobListing,
    );
    jest
      .spyOn(prisma.jobListing, "deleteMany")
      .mockImplementationOnce(((args: { where: { id: unknown } }) =>
        originalDeleteMany({ where: { id: args.where.id } } as never)) as never);

    const result = await purgeExpiredOrphanJobs(45);

    expect(result.skippedProtectedRace).toBeGreaterThanOrEqual(1);
    expect(
      await prisma.jobListing.findUnique({ where: { id: racing.id } }),
    ).not.toBeNull();
    expect(
      await prisma.jobListing.findUnique({ where: { id: orphan.id } }),
    ).toBeNull();
  });
});
