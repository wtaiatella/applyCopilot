/**
 * @jest-environment node
 */
import "dotenv/config";

// Retention is mocked so the test never writes the shared SystemConfig row;
// the engine must call it live on every LIST task (APC-53 FR-3, D-4).
jest.mock("@/services/jobCleanupService", () => ({
  ...jest.requireActual("@/services/jobCleanupService"),
  getRetentionDays: jest.fn(),
}));

import { prisma, pool } from "@/lib/db/prisma";
import { runTask } from "@/lib/scraper/engine";
import type { ListResult } from "@/lib/scraper/engine";
import { registerStrategy } from "@/lib/scraper/registry";
import { logger } from "@/lib/logging/logger";
import { getRetentionDays } from "@/services/jobCleanupService";
import { assertSafeTestDb } from "../helpers/assert-safe-test-db";
import { safeCleanup } from "../helpers/test-fixtures";

const PORTAL_ID = "apc53-intake-filter-test";
const DAY = 24 * 60 * 60 * 1000;
const RUN = `${Date.now()}`;
const mockRetention = getRetentionDays as jest.Mock;
const taskIds: string[] = [];
let nextResults: ListResult[] = [];

function item(suffix: string, postedAt?: Date): ListResult {
  return {
    externalJobId: `apc53-${RUN}-${suffix}`,
    title: `Intake ${suffix}`,
    company: "Intake Co",
    url: `https://jobs.example.com/apc53-${RUN}-${suffix}`,
    ...(postedAt !== undefined ? { postedAt } : {}),
  };
}

async function run(results: ListResult[]) {
  nextResults = results;
  const task = await prisma.scrapeTask.create({
    data: {
      type: "LIST",
      portalId: PORTAL_ID,
      status: "PENDING",
      searchUrl: "https://jobs.example.com/apc53-search",
    },
  });
  taskIds.push(task.id);
  await runTask(task.id);
  return task.id;
}

const find = (suffix: string) =>
  prisma.jobListing.findUnique({
    where: {
      portalId_externalJobId: {
        portalId: PORTAL_ID,
        externalJobId: `apc53-${RUN}-${suffix}`,
      },
    },
  });

beforeAll(() => {
  assertSafeTestDb();
  registerStrategy({
    portalId: PORTAL_ID,
    extractList: () => nextResults,
    extractDeep: () => ({ fullDescription: "" }),
  });
  jest
    .spyOn(global, "fetch")
    .mockImplementation(
      async () => ({ ok: true, text: async () => "<html></html>" }) as Response,
    );
});

beforeEach(() => {
  mockRetention.mockResolvedValue(15);
});

afterAll(async () => {
  await safeCleanup("intake-filter tasks", () =>
    prisma.scrapeTask.deleteMany({
      where: { OR: [{ id: { in: taskIds } }, { portalId: PORTAL_ID }] },
    }),
  );
  await safeCleanup("intake-filter listings", () =>
    prisma.jobListing.deleteMany({ where: { portalId: PORTAL_ID } }),
  );
  await prisma.$disconnect();
  await pool.end();
});

describe("Scraper LIST intake filtering (APC-53 US-4)", () => {
  it("stores nothing and queues nothing for an expired item; stores fresh and undated items", async () => {
    const infoSpy = jest.spyOn(logger, "info");
    const taskId = await run([
      item("expired", new Date(Date.now() - 20 * DAY)),
      item("fresh", new Date(Date.now() - 2 * DAY)),
      item("undated"),
    ]);

    expect(await find("expired")).toBeNull();
    expect(await find("fresh")).not.toBeNull();
    const undated = await find("undated");
    expect(undated).not.toBeNull();
    expect(undated?.postedAt).toBeNull();

    // Not queued: no DEEP task exists for the expired URL
    const expiredDeep = await prisma.scrapeTask.count({
      where: { portalId: PORTAL_ID, type: "DEEP", searchUrl: item("expired").url },
    });
    expect(expiredDeep).toBe(0);

    const task = await prisma.scrapeTask.findUnique({ where: { id: taskId } });
    expect(task?.status).toBe("COMPLETED");
    expect(task?.resultsCount).toBe(2); // stored count

    expect(infoSpy).toHaveBeenCalledWith(
      "[Scraper Engine] LIST intake summary",
      {
        taskId,
        portalId: PORTAL_ID,
        retentionDays: 15,
        received: 3,
        stored: 2,
        skippedExpired: 1,
      },
    );
    infoSpy.mockRestore();
  });

  it("stores future-dated and invalid-dated items as undated without throwing", async () => {
    await run([
      item("future", new Date(Date.now() + 10 * DAY)),
      item("invalid", new Date("not-a-date")),
    ]);

    const future = await find("future");
    const invalid = await find("invalid");
    expect(future).not.toBeNull();
    expect(future?.postedAt).toBeNull();
    expect(invalid).not.toBeNull();
    expect(invalid?.postedAt).toBeNull();
  });

  it("reads retention live on every crawl", async () => {
    const posted = new Date(Date.now() - 20 * DAY);

    mockRetention.mockResolvedValue(15);
    await run([item("live-1", posted)]);
    expect(await find("live-1")).toBeNull();

    mockRetention.mockResolvedValue(30); // setting changed between two crawls
    await run([item("live-2", posted)]);
    expect(await find("live-2")).not.toBeNull();
    expect(mockRetention.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});
