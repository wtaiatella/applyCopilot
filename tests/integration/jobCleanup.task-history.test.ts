/**
 * @jest-environment node
 */
import "dotenv/config";
import { assertSafeTestDb } from "./helpers/assert-safe-test-db";
import { prisma, pool } from "@/lib/db/prisma";
import { purgeExpiredOrphanJobs } from "@/services/jobCleanupService";
import { safeCleanup } from "./helpers/test-fixtures";
import { daysAgo, uniqueId } from "./helpers/job-cleanup-fixtures";

const PORTAL = "cleanup-task-history-portal";
const RETENTION = 45;

describe("purgeExpiredOrphanJobs — ScrapeTask history cleanup (APC-53, FR-10, AC-10)", () => {
  const taskIds: string[] = [];

  const makeTask = async (
    status: "PENDING" | "RUNNING" | "COMPLETED" | "FAILED",
    updatedAt: Date,
  ) => {
    const task = await prisma.scrapeTask.create({
      data: {
        type: "DEEP",
        portalId: PORTAL,
        status,
        searchUrl: `https://jobs.example.com/${uniqueId("t")}`,
        updatedAt,
      },
    });
    taskIds.push(task.id);
    return task;
  };
  const exists = async (id: string) =>
    (await prisma.scrapeTask.findUnique({ where: { id } })) !== null;

  beforeAll(() => {
    assertSafeTestDb();
  });

  afterEach(async () => {
    await safeCleanup("jobCleanup.task-history afterEach", () =>
      prisma.scrapeTask.deleteMany({ where: { id: { in: taskIds } } }),
    );
    taskIds.length = 0;
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await pool.end();
  });

  it("removes COMPLETED/FAILED tasks older than the cutoff, keeps recent ones and all PENDING/RUNNING", async () => {
    const oldCompleted = await makeTask("COMPLETED", daysAgo(RETENTION + 1));
    const oldFailed = await makeTask("FAILED", daysAgo(RETENTION + 1));
    const recentCompleted = await makeTask("COMPLETED", daysAgo(1));
    const recentFailed = await makeTask("FAILED", daysAgo(RETENTION - 1));
    const oldPending = await makeTask("PENDING", daysAgo(RETENTION + 30));
    const oldRunning = await makeTask("RUNNING", daysAgo(RETENTION + 30));

    const result = await purgeExpiredOrphanJobs(RETENTION);

    expect(result.purgedTaskCount).toBeGreaterThanOrEqual(2);
    expect(await exists(oldCompleted.id)).toBe(false);
    expect(await exists(oldFailed.id)).toBe(false);
    expect(await exists(recentCompleted.id)).toBe(true);
    expect(await exists(recentFailed.id)).toBe(true);
    expect(await exists(oldPending.id)).toBe(true);
    expect(await exists(oldRunning.id)).toBe(true);
  });
});
