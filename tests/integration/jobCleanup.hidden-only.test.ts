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
  EngagementKind,
  createFixtureUser,
  createListing,
  daysAgo,
  engageListing,
} from "./helpers/job-cleanup-fixtures";

const PORTAL = "cleanup-hidden-only-portal";
const RETENTION = 45;

describe("purgeExpiredOrphanJobs — hidden-only retention alignment (APC-55 Phase 6, T019)", () => {
  const listingIds: string[] = [];
  const userIds: string[] = [];

  const track = async (
    opts: Omit<Parameters<typeof createListing>[0], "portalId">,
  ) => {
    const listing = await createListing({ portalId: PORTAL, ...opts });
    listingIds.push(listing.id);
    return listing;
  };

  const listingExists = async (id: string) =>
    (await prisma.jobListing.findUnique({ where: { id } })) !== null;

  const hiddenRowExists = async (profileId: string, jobListingId: string) =>
    (await prisma.jobHidden.findUnique({
      where: { profileId_jobListingId: { profileId, jobListingId } },
    })) !== null;

  beforeAll(() => {
    assertSafeTestDb();
  });

  afterEach(async () => {
    await safeCleanup("jobCleanup.hidden-only afterEach", async () => {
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

  it("hard-deletes an expired hidden-only listing and cascades its JobHidden row", async () => {
    const { userId, profileId } = await createFixtureUser("cleanup-hidden-only");
    userIds.push(userId);

    const hiddenExpired = await track({ postedAt: daysAgo(RETENTION + 1) });
    await prisma.jobHidden.create({
      data: { profileId, jobListingId: hiddenExpired.id },
    });

    expect(await hiddenRowExists(profileId, hiddenExpired.id)).toBe(true);

    const result = await purgeExpiredOrphanJobs(RETENTION);

    expect(result.purgedCount).toBeGreaterThanOrEqual(1);
    expect(await listingExists(hiddenExpired.id)).toBe(false);
    expect(await hiddenRowExists(profileId, hiddenExpired.id)).toBe(false);
  });

  it.each<EngagementKind>(["favorite", "application"])(
    "preserves an expired non-hidden engaged listing (%s) in the same cleanup sweep",
    async (kind) => {
      const { userId, profileId } = await createFixtureUser("cleanup-engaged");
      userIds.push(userId);

      const hiddenExpired = await track({ postedAt: daysAgo(RETENTION + 5) });
      await prisma.jobHidden.create({
        data: { profileId, jobListingId: hiddenExpired.id },
      });

      const engagedExpired = await track({ postedAt: daysAgo(RETENTION + 5) });
      await engageListing(kind, profileId, engagedExpired.id);

      const result = await purgeExpiredOrphanJobs(RETENTION);

      expect(result.purgedCount).toBeGreaterThanOrEqual(1);
      expect(await listingExists(hiddenExpired.id)).toBe(false);
      expect(await hiddenRowExists(profileId, hiddenExpired.id)).toBe(false);
      expect(await listingExists(engagedExpired.id)).toBe(true);
    },
  );

  it.each<Exclude<EngagementKind, "favorite">>(["cv", "analysis", "application"])(
    "preserves an expired hidden listing that also has a %s record",
    async (kind) => {
      const { userId, profileId } = await createFixtureUser("cleanup-hidden-engaged");
      userIds.push(userId);

      const hiddenAndEngaged = await track({ postedAt: daysAgo(RETENTION + 10) });
      await prisma.jobHidden.create({
        data: { profileId, jobListingId: hiddenAndEngaged.id },
      });
      await engageListing(kind, profileId, hiddenAndEngaged.id);

      const result = await purgeExpiredOrphanJobs(RETENTION);

      expect(result.skippedProtectedRace).toBe(0);
      expect(await listingExists(hiddenAndEngaged.id)).toBe(true);
      expect(await hiddenRowExists(profileId, hiddenAndEngaged.id)).toBe(true);
    },
  );
});
