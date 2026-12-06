/**
 * @jest-environment node
 */

jest.mock("@/lib/db/prisma", () => ({
  prisma: {
    systemConfig: {
      findUnique: jest.fn(),
    },
    jobListing: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
    },
    scrapeTask: {
      deleteMany: jest.fn(),
    },
  },
}));

jest.mock("@/lib/logging/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { logger } from "@/lib/logging/logger";
import {
  getRetentionDays,
  purgeExpiredOrphanJobs,
  DEFAULT_RETENTION_DAYS,
  RETENTION_CONFIG_KEY,
} from "@/services/jobCleanupService";

const mockSystemConfigFindUnique = prisma.systemConfig.findUnique as jest.Mock;
const mockDeleteMany = prisma.jobListing.deleteMany as jest.Mock;
const mockFindMany = prisma.jobListing.findMany as jest.Mock;
const mockTaskDeleteMany = prisma.scrapeTask.deleteMany as jest.Mock;

const GUARDS = {
  favorites: { none: {} },
  analyses: { none: {} },
  applications: { none: {} },
  cvs: { none: {} },
};

describe("jobCleanupService (APC-24 / US-3)", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    mockFindMany.mockResolvedValue([]);
    mockDeleteMany.mockResolvedValue({ count: 0 });
    mockTaskDeleteMany.mockResolvedValue({ count: 0 });
  });

  describe("getRetentionDays", () => {
    it("returns DEFAULT_RETENTION_DAYS (15) when config is absent", async () => {
      mockSystemConfigFindUnique.mockResolvedValue(null);
      const days = await getRetentionDays();
      expect(days).toBe(DEFAULT_RETENTION_DAYS);
      expect(mockSystemConfigFindUnique).toHaveBeenCalledWith({
        where: { key: RETENTION_CONFIG_KEY },
      });
    });

    it("returns parsed integer when valid config exists", async () => {
      mockSystemConfigFindUnique.mockResolvedValue({ value: "30" });
      const days = await getRetentionDays();
      expect(days).toBe(30);
    });

    it("falls back to default if stored value is invalid or <= 0", async () => {
      mockSystemConfigFindUnique.mockResolvedValue({ value: "-5" });
      const days = await getRetentionDays();
      expect(days).toBe(DEFAULT_RETENTION_DAYS);

      mockSystemConfigFindUnique.mockResolvedValue({ value: "invalid" });
      const days2 = await getRetentionDays();
      expect(days2).toBe(DEFAULT_RETENTION_DAYS);
    });

    it("defaults to 15 when the config row is unset (FR-7)", async () => {
      mockSystemConfigFindUnique.mockResolvedValue(null);
      expect(await getRetentionDays()).toBe(15);
    });

    it("bounds the stored value to 1-365 (out of range or non-integer -> default + warn)", async () => {
      for (const value of ["0", "366", "1000", "1.5", "abc", ""]) {
        mockSystemConfigFindUnique.mockResolvedValue({ value });
        expect(await getRetentionDays()).toBe(DEFAULT_RETENTION_DAYS);
      }
      expect(logger.warn).toHaveBeenCalled();

      mockSystemConfigFindUnique.mockResolvedValue({ value: "1" });
      expect(await getRetentionDays()).toBe(1);
      mockSystemConfigFindUnique.mockResolvedValue({ value: "365" });
      expect(await getRetentionDays()).toBe(365);
    });

    it("falls back to default when database query throws", async () => {
      mockSystemConfigFindUnique.mockRejectedValue(new Error("DB Connection Error"));
      const days = await getRetentionDays();
      expect(days).toBe(DEFAULT_RETENTION_DAYS);
    });
  });

  describe("purgeExpiredOrphanJobs", () => {
    it("selects candidates by effective date with strict relational guards, then deletes guarded by id", async () => {
      mockSystemConfigFindUnique.mockResolvedValue({ value: "15" });
      mockFindMany.mockResolvedValue([{ id: "a" }, { id: "b" }]);
      mockDeleteMany.mockResolvedValue({ count: 2 });
      mockTaskDeleteMany.mockResolvedValue({ count: 3 });

      const before = Date.now();
      const result = await purgeExpiredOrphanJobs();
      const after = Date.now();

      const cutoff = mockFindMany.mock.calls[0][0].where.OR[0].postedAt.lt as Date;
      expect(mockFindMany).toHaveBeenCalledWith({
        where: {
          OR: [
            { postedAt: { lt: cutoff } },
            { postedAt: null, createdAt: { lt: cutoff } },
          ],
          ...GUARDS,
        },
        select: { id: true },
      });
      expect(mockDeleteMany).toHaveBeenCalledTimes(1);
      expect(mockDeleteMany).toHaveBeenCalledWith({
        where: { id: { in: ["a", "b"] }, ...GUARDS },
      });

      const dayMs = 24 * 60 * 60 * 1000;
      expect(cutoff.getTime()).toBeGreaterThanOrEqual(before - 15 * dayMs - 1000);
      expect(cutoff.getTime()).toBeLessThanOrEqual(after - 15 * dayMs + 1000);

      expect(mockTaskDeleteMany).toHaveBeenCalledWith({
        where: {
          status: { in: ["COMPLETED", "FAILED"] },
          updatedAt: { lt: cutoff },
        },
      });

      expect(result.purgedCount).toBe(2);
      expect(result.purgedTaskCount).toBe(3);
      expect(result.skippedProtectedRace).toBe(0);
      expect(result.retentionDays).toBe(15);
      expect(logger.info).toHaveBeenCalledWith(
        "[JobCleanup] Successfully purged orphan jobs",
        expect.objectContaining({
          purgedCount: 2,
          purgedTaskCount: 3,
          skippedProtectedRace: 0,
          retentionDays: 15,
          cutoffDate: cutoff.toISOString(),
          durationMs: expect.any(Number),
        }),
      );
      // Key allowlist: nothing beyond counters/dates may be logged (no descriptions or user data).
      const purgeLog = (logger.info as jest.Mock).mock.calls.find(
        (c) => c[0] === "[JobCleanup] Successfully purged orphan jobs",
      );
      expect(Object.keys(purgeLog![1]).sort()).toEqual(
        [
          "purgedCount",
          "purgedTaskCount",
          "skippedProtectedRace",
          "retentionDays",
          "cutoffDate",
          "durationMs",
        ].sort(),
      );
    });

    it("deletes candidates in chunks of 500", async () => {
      mockSystemConfigFindUnique.mockResolvedValue(null);
      mockFindMany.mockResolvedValue(
        Array.from({ length: 1001 }, (_, i) => ({ id: `id-${i}` })),
      );
      mockDeleteMany.mockResolvedValue({ count: 1 });

      await purgeExpiredOrphanJobs();

      expect(mockDeleteMany).toHaveBeenCalledTimes(3);
      expect(mockDeleteMany.mock.calls[0][0].where.id.in).toHaveLength(500);
      expect(mockDeleteMany.mock.calls[2][0].where.id.in).toHaveLength(1);
    });

    it("falls back to per-id deletes on FK violation (P2003) and counts protected races", async () => {
      mockSystemConfigFindUnique.mockResolvedValue(null);
      const fkError = new Prisma.PrismaClientKnownRequestError("fk", {
        code: "P2003",
        clientVersion: "test",
      });
      mockDeleteMany
        .mockRejectedValueOnce(fkError) // chunk
        .mockRejectedValueOnce(fkError) // id a: protected mid-run (DB refuses)
        .mockResolvedValueOnce({ count: 1 }) // id b
        .mockResolvedValueOnce({ count: 0 }); // id c: guard now excludes it

      mockFindMany.mockResolvedValue([{ id: "a" }, { id: "b" }, { id: "c" }]);
      const result = await purgeExpiredOrphanJobs();

      expect(result.purgedCount).toBe(1);
      expect(result.skippedProtectedRace).toBe(2);
    });

    it("treats a driver-adapter RESTRICT violation (SQLSTATE 23001) as an FK violation", async () => {
      mockSystemConfigFindUnique.mockResolvedValue(null);
      mockFindMany.mockResolvedValue([{ id: "a" }]);
      const adapterError = Object.assign(new Error("restrict"), {
        cause: { originalCode: "23001" },
      });
      mockDeleteMany
        .mockRejectedValueOnce(adapterError)
        .mockResolvedValueOnce({ count: 0 });

      const result = await purgeExpiredOrphanJobs();

      expect(result.skippedProtectedRace).toBe(1);
      expect(result.purgedCount).toBe(0);
    });

    it("rethrows non-FK errors from the chunk delete", async () => {
      mockSystemConfigFindUnique.mockResolvedValue(null);
      mockFindMany.mockResolvedValue([{ id: "a" }]);
      mockDeleteMany.mockRejectedValue(new Error("Deadlock detected"));

      await expect(purgeExpiredOrphanJobs()).rejects.toThrow("Deadlock detected");
    });

    it("supports overriding retention days via a valid integer parameter", async () => {
      const result = await purgeExpiredOrphanJobs(7);

      expect(mockSystemConfigFindUnique).not.toHaveBeenCalled();
      expect(result.retentionDays).toBe(7);
    });

    it("ignores invalid daysOverride values (0, 366, 1.5, NaN) and uses the setting", async () => {
      mockSystemConfigFindUnique.mockResolvedValue({ value: "20" });
      for (const bad of [0, 366, 1.5, NaN, -3]) {
        const result = await purgeExpiredOrphanJobs(bad);
        expect(result.retentionDays).toBe(20);
      }
    });

    it("logs error and rethrows when the candidate query fails", async () => {
      mockSystemConfigFindUnique.mockResolvedValue(null);
      mockFindMany.mockRejectedValue(new Error("Deadlock detected"));

      await expect(purgeExpiredOrphanJobs()).rejects.toThrow("Deadlock detected");

      expect(logger.error).toHaveBeenCalledWith(
        "[JobCleanup] Failed to execute orphan job retention sweep",
        expect.objectContaining({
          error: "Deadlock detected",
          retentionDays: 15,
        }),
      );
    });
  });
});
