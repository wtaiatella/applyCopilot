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

const PORTAL = "cleanup-effective-date-portal";
const RETENTION = 45;

describe("purgeExpiredOrphanJobs — effective-date retention (APC-53, AC-2/3/4)", () => {
  const listingIds: string[] = [];
  const userIds: string[] = [];

  const track = async (
    opts: Omit<Parameters<typeof createListing>[0], "portalId">,
  ) => {
    const listing = await createListing({ portalId: PORTAL, ...opts });
    listingIds.push(listing.id);
    return listing;
  };
  const exists = async (id: string) =>
    (await prisma.jobListing.findUnique({ where: { id } })) !== null;

  beforeAll(() => {
    assertSafeTestDb();
  });

  afterEach(async () => {
    await safeCleanup("jobCleanup.effective-date afterEach", async () => {
      // Users first: their engagement rows cascade away, then listings are free to delete.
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

  it("keeps a listing 45 days old (boundary) and deletes one 46 days old, by postedAt", async () => {
    const atBoundary = await track({ postedAt: daysAgo(RETENTION, -60_000) }); // 44d 23h59m
    const expired = await track({ postedAt: daysAgo(RETENTION + 1) });

    await purgeExpiredOrphanJobs(RETENTION);

    expect(await exists(atBoundary.id)).toBe(true);
    expect(await exists(expired.id)).toBe(false);
  });

  it("uses publication date, not ingestion date: old createdAt but fresh postedAt survives", async () => {
    const republished = await track({
      postedAt: daysAgo(2),
      createdAt: daysAgo(RETENTION + 20),
    });
    const stalePost = await track({
      postedAt: daysAgo(RETENTION + 5),
      createdAt: daysAgo(1),
    });

    await purgeExpiredOrphanJobs(RETENTION);

    expect(await exists(republished.id)).toBe(true);
    expect(await exists(stalePost.id)).toBe(false);
  });

  it("falls back to createdAt when postedAt is null", async () => {
    const undatedFresh = await track({ postedAt: null, createdAt: daysAgo(10) });
    const undatedExpired = await track({
      postedAt: null,
      createdAt: daysAgo(RETENTION + 1),
    });

    await purgeExpiredOrphanJobs(RETENTION);

    expect(await exists(undatedFresh.id)).toBe(true);
    expect(await exists(undatedExpired.id)).toBe(false);
  });

  it.each<EngagementKind>(["favorite", "analysis", "application", "cv"])(
    "never deletes an expired listing engaged via %s",
    async (kind) => {
      const { userId, profileId } = await createFixtureUser("cleanup-eng");
      userIds.push(userId);
      const engaged = await track({ postedAt: daysAgo(RETENTION + 30) });
      await engageListing(kind, profileId, engaged.id);

      const result = await purgeExpiredOrphanJobs(RETENTION);

      expect(await exists(engaged.id)).toBe(true);
      expect(result.skippedProtectedRace).toBe(0);
    },
  );

  it("deletes an unengaged expired listing while an engaged one in the same run survives", async () => {
    const { userId, profileId } = await createFixtureUser("cleanup-mixed");
    userIds.push(userId);
    const engaged = await track({ postedAt: daysAgo(RETENTION + 10) });
    const orphan = await track({ postedAt: daysAgo(RETENTION + 10) });
    await engageListing("favorite", profileId, engaged.id);

    const result = await purgeExpiredOrphanJobs(RETENTION);

    expect(result.purgedCount).toBeGreaterThanOrEqual(1);
    expect(await exists(engaged.id)).toBe(true);
    expect(await exists(orphan.id)).toBe(false);
  });
});
