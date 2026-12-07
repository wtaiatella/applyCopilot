/**
 * @jest-environment node
 */

jest.mock("@/lib/auth/auth", () => ({ auth: jest.fn() }));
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
import { POST } from "@/app/api/settings/config/route";
import { NextRequest } from "next/server";

const mockAuth = auth as jest.Mock;
const mockTransaction = prisma.$transaction as jest.Mock;
const mockUpsert = prisma.systemConfig.upsert as jest.Mock;

const post = (body: unknown) =>
  POST(
    new NextRequest("http://localhost:3100/api/settings/config", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  );

describe("POST /api/settings/config jobRetentionDays validation (APC-53)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUpsert.mockResolvedValue({});
    mockTransaction.mockImplementation(
      async (cb: (tx: typeof prisma) => Promise<unknown>) => cb(prisma),
    );
  });

  it("persists a valid value (45)", async () => {
    mockAuth.mockResolvedValue({ user: { role: "ADMIN" } });
    const res = await post({ jobRetentionDays: 45 });
    expect(res.status).toBe(200);
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { key: "SCRAPER_JOB_RETENTION_DAYS" },
        update: { value: "45" },
      }),
    );
  });

  it.each([0, 366, 1.5, "abc"])(
    "rejects %p with 400 and writes nothing",
    async (bad) => {
      mockAuth.mockResolvedValue({ user: { role: "ADMIN" } });
      const res = await post({ jobRetentionDays: bad, userAgent: "x" });
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe("Validation failed");
      expect(json.details).toEqual([
        {
          field: "jobRetentionDays",
          message:
            "Retention must be a whole number of days between 1 and 365",
        },
      ]);
      expect(mockUpsert).not.toHaveBeenCalled();
    },
  );

  it("returns 401 and does not validate/write when unauthenticated", async () => {
    mockAuth.mockResolvedValue(null);
    const res = await post({ jobRetentionDays: 0 });
    expect(res.status).toBe(401);
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("returns 401 for non-admin", async () => {
    mockAuth.mockResolvedValue({ user: { role: "USER" } });
    const res = await post({ jobRetentionDays: 0 });
    expect(res.status).toBe(401);
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("keeps classifierConcurrency validation with uniform 400 payload", async () => {
    mockAuth.mockResolvedValue({ user: { role: "ADMIN" } });
    const res = await post({ classifierConcurrency: 99, jobRetentionDays: 20 });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "Validation failed",
      details: [
        {
          field: "classifierConcurrency",
          message:
            "Classification concurrency must be a whole number between 1 and 10",
        },
      ],
    });
    expect(mockUpsert).not.toHaveBeenCalled();
  });
});
