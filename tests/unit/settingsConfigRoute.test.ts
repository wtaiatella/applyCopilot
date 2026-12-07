/**
 * @jest-environment node
 */

jest.mock("@/lib/auth/auth", () => ({
  auth: jest.fn(),
}));

jest.mock("@/lib/db/prisma", () => ({
  prisma: {
    $transaction: jest.fn(),
    systemConfig: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      upsert: jest.fn(),
    },
  },
}));

jest.mock("@/lib/logging/logger", () => ({
  logger: {
    info: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
  },
}));

import { auth } from "@/lib/auth/auth";
import { prisma } from "@/lib/db/prisma";
import { logger } from "@/lib/logging/logger";
import { GET, POST } from "@/app/api/settings/config/route";
import { GLOBAL_WORKER_SETTING_MESSAGES } from "@/lib/validation/adminSchemas";
import { NextRequest } from "next/server";

const mockAuth = auth as jest.Mock;
const mockTransaction = prisma.$transaction as jest.Mock;
const mockFindMany = prisma.systemConfig.findMany as jest.Mock;
const mockFindUnique = prisma.systemConfig.findUnique as jest.Mock;
const mockUpsert = prisma.systemConfig.upsert as jest.Mock;
const mockLoggerInfo = logger.info as jest.Mock;
const mockLoggerError = logger.error as jest.Mock;

const ADMIN_SESSION = {
  user: {
    id: "admin-1",
    email: "admin@example.com",
    role: "ADMIN",
  },
};

const postJson = (body: unknown) =>
  POST(
    new NextRequest("http://localhost:3100/api/settings/config", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  );

describe("Settings Config Route (APC-24 / APC-39 / APC-56)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFindUnique.mockResolvedValue(null);
    mockUpsert.mockResolvedValue({});
    mockTransaction.mockImplementation(
      async (cb: (tx: typeof prisma) => Promise<unknown>) => cb(prisma),
    );
  });

  describe("GET /api/settings/config", () => {
    it("returns 401 if unauthenticated", async () => {
      mockAuth.mockResolvedValue(null);

      const res = await GET();
      expect(res.status).toBe(401);
      const json = await res.json();
      expect(json.error).toBe("Unauthorized");
      expect(mockFindMany).not.toHaveBeenCalled();
    });

    it("returns 401 if user is not ADMIN", async () => {
      mockAuth.mockResolvedValue({ user: { id: "user-1", role: "USER" } });

      const res = await GET();
      expect(res.status).toBe(401);
      const json = await res.json();
      expect(json.error).toBe("Unauthorized");
      expect(mockFindMany).not.toHaveBeenCalled();
    });

    it("returns default jobRetentionDays: 15 and classifierConcurrency: 3 when keys are absent", async () => {
      mockAuth.mockResolvedValue(ADMIN_SESSION);
      mockFindMany.mockResolvedValue([]);

      const res = await GET();
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.jobRetentionDays).toBe(15);
      expect(json.globalScrapeInterval).toBe(360);
      expect(json.classifierConcurrency).toBe(3);
    });

    it("returns stored jobRetentionDays and classifierConcurrency when present in SystemConfig", async () => {
      mockAuth.mockResolvedValue(ADMIN_SESSION);
      mockFindUnique.mockResolvedValue({
        key: "SCRAPER_JOB_RETENTION_DAYS",
        value: "30",
      });
      mockFindMany.mockResolvedValue([
        { key: "SCRAPER_GLOBAL_INTERVAL", value: "180" },
        { key: "CLASSIFIER_CONCURRENCY", value: "5" },
      ]);

      const res = await GET();
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.jobRetentionDays).toBe(30);
      expect(json.globalScrapeInterval).toBe(180);
      expect(json.classifierConcurrency).toBe(5);
      expect(mockFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            key: {
              in: expect.arrayContaining(["CLASSIFIER_CONCURRENCY"]),
            },
          },
        }),
      );
    });

    it("falls back to classifierConcurrency: 3 when stored CLASSIFIER_CONCURRENCY is invalid", async () => {
      mockAuth.mockResolvedValue(ADMIN_SESSION);
      mockFindMany.mockResolvedValue([
        { key: "CLASSIFIER_CONCURRENCY", value: "not-a-number" },
      ]);

      const res = await GET();
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.classifierConcurrency).toBe(3);
    });

    it("returns sanitized 500 and logs full error on unexpected database failure", async () => {
      mockAuth.mockResolvedValue(ADMIN_SESSION);
      const dbError = new Error(
        "PrismaClientKnownRequestError P2021: relation system_config does not exist on postgres://internal",
      );
      mockFindMany.mockRejectedValue(dbError);

      const res = await GET();
      expect(res.status).toBe(500);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({
        error: "Failed to load global worker settings",
      });
      expect(text).not.toContain("P2021");
      expect(text).not.toContain("system_config");
      expect(text).not.toContain("postgres://");
      expect(mockLoggerError).toHaveBeenCalledWith(
        "Failed to load global worker settings",
        { error: dbError, userId: "admin-1" },
      );
    });
  });

  describe("POST /api/settings/config", () => {
    it("returns 401 if unauthenticated", async () => {
      mockAuth.mockResolvedValue(null);

      const res = await postJson({ jobRetentionDays: 20 });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "Unauthorized" });
      expect(mockTransaction).not.toHaveBeenCalled();
      expect(mockLoggerInfo).not.toHaveBeenCalled();
    });

    it("returns 401 if user is not ADMIN", async () => {
      mockAuth.mockResolvedValue({ user: { id: "user-1", role: "USER" } });

      const res = await postJson({ jobRetentionDays: 20 });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "Unauthorized" });
      expect(mockTransaction).not.toHaveBeenCalled();
      expect(mockLoggerInfo).not.toHaveBeenCalled();
    });

    it("returns 400 Invalid JSON body for malformed JSON without logging server error", async () => {
      mockAuth.mockResolvedValue(ADMIN_SESSION);

      const req = new NextRequest("http://localhost:3100/api/settings/config", {
        method: "POST",
        body: "{invalid-json",
      });

      const res = await POST(req);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "Invalid JSON body" });
      expect(mockTransaction).not.toHaveBeenCalled();
      expect(mockLoggerError).not.toHaveBeenCalled();
      expect(mockLoggerInfo).not.toHaveBeenCalled();
    });

    it.each([null, [], "raw-string", 123])(
      "returns 400 Validation failed for non-object JSON payload (%p)",
      async (nonObject) => {
        mockAuth.mockResolvedValue(ADMIN_SESSION);

        const res = await postJson(nonObject);
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({
          error: "Validation failed",
          details: [
            {
              field: "",
              message: GLOBAL_WORKER_SETTING_MESSAGES.bodyMustBeObject,
            },
          ],
        });
        expect(mockTransaction).not.toHaveBeenCalled();
        expect(mockLoggerError).not.toHaveBeenCalled();
        expect(mockLoggerInfo).not.toHaveBeenCalled();
      },
    );

    it.each([{}, { unknownKey: "value" }])(
      "returns 400 Validation failed for empty or unrecognized-only payload (%p) with zero writes and zero audit log",
      async (emptyPayload) => {
        mockAuth.mockResolvedValue(ADMIN_SESSION);

        const res = await postJson(emptyPayload);
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({
          error: "Validation failed",
          details: [
            {
              field: "",
              message: GLOBAL_WORKER_SETTING_MESSAGES.atLeastOneSetting,
            },
          ],
        });
        expect(mockTransaction).not.toHaveBeenCalled();
        expect(mockUpsert).not.toHaveBeenCalled();
        expect(mockLoggerError).not.toHaveBeenCalled();
        expect(mockLoggerInfo).not.toHaveBeenCalled();
      },
    );

    it("persists jobRetentionDays in SCRAPER_JOB_RETENTION_DAYS inside a transaction", async () => {
      mockAuth.mockResolvedValue(ADMIN_SESSION);

      const res = await postJson({
        globalScrapeInterval: 360,
        maxConcurrency: 3,
        rateLimitDelay: 1000,
        maxExtractionRetries: 3,
        userAgent: "ApplyCopilot/1.0",
        jobRetentionDays: 25,
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ success: true });
      expect(mockTransaction).toHaveBeenCalledTimes(1);
      expect(mockUpsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { key: "SCRAPER_JOB_RETENTION_DAYS" },
          update: { value: "25" },
          create: { key: "SCRAPER_JOB_RETENTION_DAYS", value: "25" },
        }),
      );
    });

    it("persists CLASSIFIER_CONCURRENCY for valid integers between 1 and 10", async () => {
      mockAuth.mockResolvedValue(ADMIN_SESSION);

      const res = await postJson({
        globalScrapeInterval: 360,
        maxConcurrency: 3,
        classifierConcurrency: 6,
        rateLimitDelay: 1000,
        maxExtractionRetries: 3,
        userAgent: "ApplyCopilot/1.0",
        jobRetentionDays: 15,
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ success: true });
      expect(mockUpsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { key: "CLASSIFIER_CONCURRENCY" },
          update: { value: "6" },
          create: { key: "CLASSIFIER_CONCURRENCY", value: "6" },
        }),
      );
    });

    it("persists canonical normalized integer for padded/leading-zero classifierConcurrency and trims userAgent", async () => {
      mockAuth.mockResolvedValue(ADMIN_SESSION);

      const res = await postJson({
        classifierConcurrency: " 05 ",
        userAgent: "  ApplyCopilot/2.0  ",
      });

      expect(res.status).toBe(200);
      expect(mockUpsert).toHaveBeenCalledWith({
        where: { key: "CLASSIFIER_CONCURRENCY" },
        update: { value: "5" },
        create: { key: "CLASSIFIER_CONCURRENCY", value: "5" },
      });
      expect(mockUpsert).toHaveBeenCalledWith({
        where: { key: "SCRAPER_USER_AGENT" },
        update: { value: "ApplyCopilot/2.0" },
        create: { key: "SCRAPER_USER_AGENT", value: "ApplyCopilot/2.0" },
      });
    });

    it("ignores unknown keys while persisting valid partial updates", async () => {
      mockAuth.mockResolvedValue(ADMIN_SESSION);

      const res = await postJson({
        maxConcurrency: 4,
        unexpectedSetting: "should-not-persist",
      });

      expect(res.status).toBe(200);
      expect(mockUpsert).toHaveBeenCalledTimes(1);
      expect(mockUpsert).toHaveBeenCalledWith({
        where: { key: "SCRAPER_MAX_CONCURRENCY" },
        update: { value: "4" },
        create: { key: "SCRAPER_MAX_CONCURRENCY", value: "4" },
      });
      expect(mockLoggerInfo).toHaveBeenCalledWith(
        "Global worker settings updated by admin",
        {
          userId: "admin-1",
          email: "admin@example.com",
          updatedKeys: ["SCRAPER_MAX_CONCURRENCY"],
        },
      );
    });

    it.each([0, 11, -2, 3.5, "abc", null, true])(
      "returns uniform 400 Validation failed when classifierConcurrency is invalid (%p)",
      async (invalidVal) => {
        mockAuth.mockResolvedValue(ADMIN_SESSION);

        const res = await postJson({
          globalScrapeInterval: 360,
          maxConcurrency: 3,
          classifierConcurrency: invalidVal,
          rateLimitDelay: 1000,
          maxExtractionRetries: 3,
          userAgent: "ApplyCopilot/1.0",
          jobRetentionDays: 15,
        });

        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({
          error: "Validation failed",
          details: [
            {
              field: "classifierConcurrency",
              message: GLOBAL_WORKER_SETTING_MESSAGES.classifierConcurrency,
            },
          ],
        });
        expect(mockTransaction).not.toHaveBeenCalled();
        expect(mockUpsert).not.toHaveBeenCalled();
        expect(mockLoggerInfo).not.toHaveBeenCalled();
      },
    );

    it.each([
      {
        payload: { maxExtractionRetries: 6 },
        field: "maxExtractionRetries",
        message: GLOBAL_WORKER_SETTING_MESSAGES.maxExtractionRetries,
      },
      {
        payload: { globalScrapeInterval: 4 },
        field: "globalScrapeInterval",
        message: GLOBAL_WORKER_SETTING_MESSAGES.globalScrapeInterval,
      },
      {
        payload: { rateLimitDelay: 99 },
        field: "rateLimitDelay",
        message: GLOBAL_WORKER_SETTING_MESSAGES.rateLimitDelay,
      },
      {
        payload: { maxConcurrency: 11 },
        field: "maxConcurrency",
        message: GLOBAL_WORKER_SETTING_MESSAGES.maxConcurrency,
      },
      {
        payload: { userAgent: "ApplyCopilot/1.0\r\nX-Injected: 1" },
        field: "userAgent",
        message: GLOBAL_WORKER_SETTING_MESSAGES.userAgent,
      },
      {
        payload: { userAgent: "A".repeat(501) },
        field: "userAgent",
        message: GLOBAL_WORKER_SETTING_MESSAGES.userAgent,
      },
    ])(
      "rejects invalid $field with uniform 400 Validation failed and zero writes",
      async ({ payload, field, message }) => {
        mockAuth.mockResolvedValue(ADMIN_SESSION);

        const res = await postJson(payload);
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({
          error: "Validation failed",
          details: [{ field, message }],
        });
        expect(mockTransaction).not.toHaveBeenCalled();
        expect(mockUpsert).not.toHaveBeenCalled();
        expect(mockLoggerInfo).not.toHaveBeenCalled();
      },
    );

    it("emits structured audit log with userId, email, and updatedKeys without logging setting values", async () => {
      mockAuth.mockResolvedValue(ADMIN_SESSION);
      const customUserAgent = "SensitiveCustomAgent/9.9-token-xyz";

      const res = await postJson({
        classifierConcurrency: 4,
        userAgent: customUserAgent,
      });

      expect(res.status).toBe(200);
      expect(mockLoggerInfo).toHaveBeenCalledTimes(1);
      expect(mockLoggerInfo).toHaveBeenCalledWith(
        "Global worker settings updated by admin",
        {
          userId: "admin-1",
          email: "admin@example.com",
          updatedKeys: ["CLASSIFIER_CONCURRENCY", "SCRAPER_USER_AGENT"],
        },
      );
      const serializedMeta = JSON.stringify(mockLoggerInfo.mock.calls[0][1]);
      expect(serializedMeta).not.toContain(customUserAgent);
      expect(serializedMeta).not.toContain('"4"');
    });

    it("returns sanitized 500, logs full error, and does not emit audit log when transaction fails", async () => {
      mockAuth.mockResolvedValue(ADMIN_SESSION);
      const dbError = new Error(
        "PrismaClientKnownRequestError P2034: Transaction failed on postgres://secret-host",
      );
      mockTransaction.mockRejectedValue(dbError);

      const res = await postJson({
        maxConcurrency: 5,
        classifierConcurrency: 4,
      });

      expect(res.status).toBe(500);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({
        error: "Failed to update global worker settings",
      });
      expect(text).not.toContain("P2034");
      expect(text).not.toContain("postgres://");
      expect(text).not.toContain("secret-host");
      expect(mockLoggerError).toHaveBeenCalledWith(
        "Failed to update global worker settings",
        { error: dbError, userId: "admin-1" },
      );
      expect(mockLoggerInfo).not.toHaveBeenCalled();
    });
  });
});
