/**
 * @jest-environment node
 */
import { prisma } from "@/lib/db/prisma";
import {
  scheduleListTasks,
  enqueueDeepTasks,
  pickNextPendingTaskId,
} from "@/lib/scraper/queue";
import { assertSafeTestDb } from "../helpers/assert-safe-test-db";
import { safeCleanup } from "../helpers/test-fixtures";
import { handleTaskFailure } from "@/lib/scraper/engine";

describe("Scraper Queue Manager & Engine Integration", () => {
  // Track only the rows this test file creates so cleanup never touches
  // pre-existing/real data (registered scraper URLs, job listings, etc.).
  let taskIds: string[] = [];
  let portalIds: string[] = [];
  let jobIds: string[] = [];

  const HOUR = 60 * 60 * 1000;
  const RUN = `${Date.now()}`;
  const FIXTURE_PORTAL = "apc53-queue-test";

  beforeAll(() => {
    assertSafeTestDb();
  });

  // Fixture listings use a postedAt ~100 days in the future (written directly,
  // bypassing intake normalization) so they outrank every real row and any real
  // future-dated row in the shared dev DB for both enqueue (LIMIT 50) and the
  // global picker. Assertions below only inspect fixture ids.
  // Global side-effect sweep: scheduleListTasks / enqueueDeepTasks also create tasks for real dev
  // listings and portal configs. Only tests that call them opt in via markSweepStart(), which
  // captures the DATABASE clock (createdAt is a zone-less UTC timestamp, same convention as the
  // picker's `now() AT TIME ZONE 'UTC'`) right before the call under test, with no margin. The
  // afterEach then deletes only PENDING DEEP/LIST tasks created at/after that instant; tests that
  // never opt in run no global delete (RUNNING/COMPLETED/FAILED tasks are never touched).
  let sweepSince: Date | null = null;

  async function markSweepStart() {
    const [{ now }] = await prisma.$queryRaw<Array<{ now: Date }>>`
      SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now
    `;
    sweepSince = now;
  }
  async function makeListing(
    label: string,
    opts: { postedAt?: Date | null; createdAt?: Date; fetched?: boolean } = {},
  ) {
    const job = await prisma.jobListing.create({
      data: {
        portalId: FIXTURE_PORTAL,
        externalJobId: `${RUN}-${label}`,
        title: `Fixture ${label}`,
        company: "Fixture Co",
        url: `https://jobs.example.com/${RUN}/${label}`,
        isFullDescriptionFetched: opts.fetched ?? false,
        postedAt: opts.postedAt ?? null,
        ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
      },
    });
    jobIds.push(job.id);
    return job;
  }

  async function makeTask(
    url: string | null,
    status: "PENDING" | "RUNNING" | "COMPLETED" | "FAILED",
    opts: { createdAt?: Date; type?: "DEEP" | "LIST" } = {},
  ) {
    const t = await prisma.scrapeTask.create({
      data: {
        type: opts.type ?? "DEEP",
        portalId: FIXTURE_PORTAL,
        status,
        searchUrl: url,
        ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
      },
    });
    taskIds.push(t.id);
    return t;
  }

  const deepTasksFor = (url: string | null) =>
    prisma.scrapeTask.findMany({
      where: { portalId: FIXTURE_PORTAL, type: "DEEP", searchUrl: url },
      orderBy: { createdAt: "asc" },
    });

  afterEach(async () => {
    // Tasks enqueued for the fixture listings
    await prisma.scrapeTask.deleteMany({ where: { portalId: FIXTURE_PORTAL } });
    if (sweepSince) {
      const since = sweepSince;
      sweepSince = null;
      await safeCleanup("queue.test enqueue/schedule side effects", () =>
        prisma.scrapeTask.deleteMany({
          where: {
            type: { in: ["DEEP", "LIST"] },
            status: "PENDING",
            createdAt: { gte: since },
          },
        }),
      );
    }
    if (taskIds.length) {
      await prisma.scrapeTask.deleteMany({ where: { id: { in: taskIds } } });
    }
    if (jobIds.length) {
      await prisma.jobListing.deleteMany({ where: { id: { in: jobIds } } });
    }
    if (portalIds.length) {
      await prisma.portalSearchUrl.deleteMany({
        where: { id: { in: portalIds } },
      });
    }
    taskIds = [];
    portalIds = [];
    jobIds = [];
  });

  afterAll(async () => {
    await prisma.$disconnect();
    const { pool } = await import("@/lib/db/prisma");
    await pool.end();
  });

  it("should schedule a LIST task for active configs", async () => {
    // Create active portal search URL
    const config = await prisma.portalSearchUrl.create({
      data: {
        portalId: "example",
        name: "Example Search",
        url: "https://example.com/jobs",
        isActive: true,
        status: "ACTIVE",
      },
    });
    portalIds.push(config.id);

    await markSweepStart();
    await scheduleListTasks();

    // Check if task was scheduled
    const tasks = await prisma.scrapeTask.findMany({
      where: { portalId: "example", type: "LIST", searchUrl: config.url },
    });
    taskIds.push(...tasks.map((t) => t.id));

    expect(tasks).toHaveLength(1);
    expect(tasks[0].searchUrl).toBe(config.url);
    expect(tasks[0].status).toBe("PENDING");
  });

  it("should not schedule a LIST task if configuration is BROKEN or DISABLED", async () => {
    const config = await prisma.portalSearchUrl.create({
      data: {
        portalId: "example",
        name: "Broken Portal",
        url: "https://example.com/broken",
        isActive: true,
        status: "BROKEN",
      },
    });
    portalIds.push(config.id);

    await markSweepStart();
    await scheduleListTasks();

    const tasks = await prisma.scrapeTask.findMany({
      where: { portalId: "example", type: "LIST", searchUrl: config.url },
    });
    taskIds.push(...tasks.map((t) => t.id));

    expect(tasks).toHaveLength(0);
  });

  it("should enqueue a DEEP task for job listings missing full descriptions", async () => {
    // APC-53 D-5: selection is newest-effective-date first (LIMIT 50), so the
    // fixture is dated ahead of the ~70 real pending listings in the dev DB.
    const jobListing = await prisma.jobListing.create({
      data: {
        portalId: "example",
        externalJobId: "job-99",
        title: "Example Title",
        company: "Example Company",
        url: "https://example.com/jobs/job-99",
        isFullDescriptionFetched: false,
        postedAt: new Date(Date.now() + (100 * 24 + 20) * HOUR),
      },
    });
    jobIds.push(jobListing.id);

    await markSweepStart();
    await enqueueDeepTasks();

    const tasks = await prisma.scrapeTask.findMany({
      where: { portalId: "example", type: "DEEP", searchUrl: jobListing.url },
    });
    taskIds.push(...tasks.map((t) => t.id));

    expect(tasks).toHaveLength(1);
    expect(tasks[0].searchUrl).toBe("https://example.com/jobs/job-99");
    expect(tasks[0].status).toBe("PENDING");
  });

  it("should retry task if attempts < maxRetries", async () => {
    const task = await prisma.scrapeTask.create({
      data: {
        type: "LIST",
        portalId: "example",
        status: "RUNNING",
        attempts: 0,
      },
    });
    taskIds.push(task.id);

    // Run failure handler
    await handleTaskFailure(task, "Network connection timeout");

    const updatedTask = await prisma.scrapeTask.findUnique({
      where: { id: task.id },
    });

    expect(updatedTask?.status).toBe("PENDING");
    expect(updatedTask?.attempts).toBe(1);
    expect(updatedTask?.errorMessage).toBe("Network connection timeout");
  });

  it("should set task to FAILED and portal config to BROKEN on final retry failure", async () => {
    const portalUrl = "https://example.com/failed-run";
    const config = await prisma.portalSearchUrl.create({
      data: {
        portalId: "example",
        name: "Failing Search",
        url: portalUrl,
        isActive: true,
        status: "ACTIVE",
      },
    });
    portalIds.push(config.id);

    const task = await prisma.scrapeTask.create({
      data: {
        type: "LIST",
        portalId: "example",
        status: "RUNNING",
        attempts: 2, // 3rd attempt failing (nextAttempts = 3)
        searchUrl: portalUrl,
      },
    });
    taskIds.push(task.id);

    await handleTaskFailure(task, "Anti-bot protection triggered");

    const updatedTask = await prisma.scrapeTask.findUnique({
      where: { id: task.id },
    });
    const updatedConfig = await prisma.portalSearchUrl.findUnique({
      where: { id: config.id },
    });

    expect(updatedTask?.status).toBe("FAILED");
    expect(updatedTask?.attempts).toBe(3);
    expect(updatedConfig?.status).toBe("BROKEN");
  });

  describe("DEEP enqueue dedup and ordering (APC-53 D-5)", () => {
    it("a re-ingested listing with an old COMPLETED DEEP task gets a new DEEP task", async () => {
      const job = await makeListing("reingest", {
        postedAt: new Date(Date.now() + (100 * 24 + 19) * HOUR),
      });
      await makeTask(job.url, "COMPLETED");

      await markSweepStart();
      await enqueueDeepTasks();

      const tasks = await deepTasksFor(job.url);
      expect(tasks.filter((t) => t.status === "PENDING")).toHaveLength(1);
      expect(tasks).toHaveLength(2);
    });

    it.each(["PENDING", "RUNNING", "FAILED"] as const)(
      "an existing %s DEEP task still blocks a new one",
      async (status) => {
        const job = await makeListing(`blocked-${status}`, {
          postedAt: new Date(Date.now() + (100 * 24 + 19) * HOUR),
        });
        await makeTask(job.url, status);

        await markSweepStart();
        await enqueueDeepTasks();

        expect(await deepTasksFor(job.url)).toHaveLength(1);
      },
    );

    it("blocked rows do not starve the 50-slot selection", async () => {
      // 3 blocked listings are the newest; a fresh unblocked one is older yet must still be enqueued
      for (let i = 0; i < 3; i++) {
        const b = await makeListing(`starve-b${i}`, {
          postedAt: new Date(Date.now() + (100 * 24 + 22 + i) * HOUR),
        });
        await makeTask(b.url, "PENDING");
      }
      const open = await makeListing("starve-open", {
        postedAt: new Date(Date.now() + (100 * 24 + 18) * HOUR),
      });

      await markSweepStart();
      await enqueueDeepTasks();

      expect(await deepTasksFor(open.url)).toHaveLength(1);
    });

    it("creates tasks newest effective date first (undated falls back to createdAt)", async () => {
      const older = await makeListing("order-older", {
        postedAt: new Date(Date.now() + (100 * 24 + 15) * HOUR),
      });
      const newest = await makeListing("order-newest", {
        postedAt: new Date(Date.now() + (100 * 24 + 17) * HOUR),
      });
      // Undated, createdAt just now: effective date = now, behind both postedAt fixtures
      const undated = await makeListing("order-undated", {
        postedAt: null,
        createdAt: new Date(Date.now() + 100 * 24 * HOUR),
      });

      await markSweepStart();
      await enqueueDeepTasks();

      const [tNew] = await deepTasksFor(newest.url);
      const [tOld] = await deepTasksFor(older.url);
      const [tUndated] = await deepTasksFor(undated.url);
      expect(tNew).toBeDefined();
      expect(tOld).toBeDefined();
      expect(tUndated).toBeDefined();
      expect(tNew.createdAt.getTime()).toBeLessThanOrEqual(
        tOld.createdAt.getTime(),
      );
      expect(tOld.createdAt.getTime()).toBeLessThanOrEqual(
        tUndated.createdAt.getTime(),
      );
    });
  });

  describe("runQueueLoop picker (APC-53 D-2)", () => {
    it("picks newest linked listing first across batches, regardless of task age", async () => {
      const oldListing = await makeListing("pick-old", {
        postedAt: new Date(Date.now() + (100 * 24 + 10) * HOUR),
      });
      const newListing = await makeListing("pick-new", {
        postedAt: new Date(Date.now() + (100 * 24 + 12) * HOUR),
      });
      // Task for the OLD listing was created earlier (batch 1); new listing's task later (batch 2)
      const tOld = await makeTask(oldListing.url, "PENDING", {
        createdAt: new Date(Date.now() - 60 * 1000),
      });
      const tNew = await makeTask(newListing.url, "PENDING");

      expect(await pickNextPendingTaskId()).toBe(tNew.id);
      await prisma.scrapeTask.update({
        where: { id: tNew.id },
        data: { status: "COMPLETED" },
      });
      expect(await pickNextPendingTaskId()).toBe(tOld.id);
    });

    it("does not pick a task whose createdAt is in the future (retry backoff)", async () => {
      const job = await makeListing("pick-backoff", {
        postedAt: new Date(Date.now() + (100 * 24 + 14) * HOUR),
      });
      const delayed = await makeTask(job.url, "PENDING", {
        createdAt: new Date(Date.now() + 10 * 60 * 1000),
      });

      expect(await pickNextPendingTaskId()).not.toBe(delayed.id);

      // Same row, backoff elapsed: the `createdAt <= now()` clause is the only
      // reason it was skipped, so it is now picked (its listing outranks all).
      await prisma.scrapeTask.update({
        where: { id: delayed.id },
        data: { createdAt: new Date(Date.now() - 1000) },
      });
      expect(await pickNextPendingTaskId()).toBe(delayed.id);
    });

    it("an orphan DEEP task (listing purged) falls back to its own createdAt", async () => {
      const staleListing = await makeListing("pick-stale", {
        postedAt: new Date(Date.now() - 400 * 24 * HOUR),
      });
      const staleTask = await makeTask(staleListing.url, "PENDING");
      const orphan = await makeTask(
        `https://jobs.example.com/${RUN}/no-such-listing`,
        "PENDING",
        { createdAt: new Date(Date.now() - 1000) },
      );

      // NOTE: the oracle below duplicates the picker SQL (so it can drift from src/), and the
      // real-picker assertion further down is conditional: a real task may outrank the fixtures.
      // SQL oracle mirroring the picker ordering, restricted to the fixture portal: the orphan
      // key (its own createdAt, ~now) must beat the stale listing key (400 days ago).
      const ranked = await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT t."id"
        FROM "ScrapeTask" t
        WHERE t."status" = 'PENDING'
          AND t."portalId" = ${FIXTURE_PORTAL}
          AND t."createdAt" <= (now() AT TIME ZONE 'UTC')
        ORDER BY COALESCE(
          (SELECT MAX(COALESCE(jl."postedAt", jl."createdAt"))
           FROM "JobListing" jl
           WHERE jl."portalId" = t."portalId" AND jl."url" = t."searchUrl"),
          t."createdAt"
        ) DESC, t."createdAt" ASC
      `;
      expect(ranked.map((r) => r.id)).toEqual([orphan.id, staleTask.id]);

      // The real picker is global. If it returns a fixture task it must be the orphan; if a real
      // task (e.g. one the dev worker just created) outranks the fixture, that is a legitimate
      // pick, so it is only verified to be a non-fixture task (no flake, no real-data writes).
      const picked = await pickNextPendingTaskId();
      if (picked === orphan.id || picked === staleTask.id) {
        expect(picked).toBe(orphan.id);
      } else {
        const pickedTask = await prisma.scrapeTask.findUnique({
          where: { id: picked! },
        });
        expect(pickedTask).not.toBeNull();
        expect(pickedTask!.portalId).not.toBe(FIXTURE_PORTAL);
      }
    });
  });
});
