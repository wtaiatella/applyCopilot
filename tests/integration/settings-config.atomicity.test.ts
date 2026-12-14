/**
 * @jest-environment node
 */
import "dotenv/config";
import { NextRequest } from "next/server";
import { GET, POST } from "@/app/api/settings/config/route";
import { prisma, pool } from "@/lib/db/prisma";
import { auth } from "@/lib/auth/auth";

jest.mock("@/lib/auth/auth", () => ({
  auth: jest.fn(),
}));

const MANAGED_KEYS = [
  "SCRAPER_GLOBAL_INTERVAL",
  "SCRAPER_MAX_CONCURRENCY",
  "CLASSIFIER_CONCURRENCY",
  "SCRAPER_RATE_LIMIT_DELAY",
  "SCRAPER_MAX_RETRIES",
  "SCRAPER_USER_AGENT",
  "SCRAPER_JOB_RETENTION_DAYS",
] as const;

const ADMIN_SESSION = {
  user: {
    id: "admin-atomicity-1",
    email: "admin-atomicity@example.com",
    role: "ADMIN",
  },
  expires: "2099-01-01T00:00:00.000Z",
};

const postConfig = (body: unknown) =>
  POST(
    new NextRequest("http://localhost:3100/api/settings/config", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  );

describe("Settings Config Real-DB Atomicity & Persistence (APC-56)", () => {
  const mockAuth = auth as unknown as jest.Mock;
  let initialSnapshot = new Map<string, string>();

  const restoreSnapshot = async () => {
    await prisma.$transaction(async (tx) => {
      for (const key of MANAGED_KEYS) {
        const originalValue = initialSnapshot.get(key);
        if (originalValue !== undefined) {
          await tx.systemConfig.upsert({
            where: { key },
            update: { value: originalValue },
            create: { key, value: originalValue },
          });
        } else {
          await tx.systemConfig.deleteMany({ where: { key } });
        }
      }
    });
  };

  beforeAll(async () => {
    const existing = await prisma.systemConfig.findMany({
      where: { key: { in: [...MANAGED_KEYS] } },
    });
    initialSnapshot = new Map(existing.map((row) => [row.key, row.value]));
  });

  beforeEach(() => {
    jest.restoreAllMocks();
    mockAuth.mockResolvedValue(ADMIN_SESSION);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await restoreSnapshot();
  });

  afterAll(async () => {
    await restoreSnapshot();
    await prisma.$disconnect();
    await pool.end();
  });

  it("persists multiple settings and returns them on GET round-trip", async () => {
    const postRes = await postConfig({
      globalScrapeInterval: 120,
      maxConcurrency: 5,
      classifierConcurrency: 4,
      rateLimitDelay: 1500,
      maxExtractionRetries: 4,
      userAgent: "ApplyCopilotTest/2.0",
      jobRetentionDays: 30,
    });
    expect(postRes.status).toBe(200);
    expect(await postRes.json()).toEqual({ success: true });

    const getRes = await GET();
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toEqual({
      globalScrapeInterval: 120,
      maxConcurrency: 5,
      classifierConcurrency: 4,
      rateLimitDelay: 1500,
      maxExtractionRetries: 4,
      userAgent: "ApplyCopilotTest/2.0",
      jobRetentionDays: 30,
    });
  });

  it("preserves omitted SystemConfig keys during a partial update", async () => {
    await postConfig({
      maxConcurrency: 2,
      jobRetentionDays: 45,
      userAgent: "InitialAgent/1.0",
    });

    const partialRes = await postConfig({
      maxConcurrency: 7,
    });
    expect(partialRes.status).toBe(200);

    const rows = await prisma.systemConfig.findMany({
      where: {
        key: {
          in: [
            "SCRAPER_MAX_CONCURRENCY",
            "SCRAPER_JOB_RETENTION_DAYS",
            "SCRAPER_USER_AGENT",
          ],
        },
      },
    });
    const map = new Map(rows.map((r) => [r.key, r.value]));
    expect(map.get("SCRAPER_MAX_CONCURRENCY")).toBe("7");
    expect(map.get("SCRAPER_JOB_RETENTION_DAYS")).toBe("45");
    expect(map.get("SCRAPER_USER_AGENT")).toBe("InitialAgent/1.0");
  });

  it("stores canonical integer representation for padded/leading-zero classifierConcurrency", async () => {
    const res = await postConfig({
      classifierConcurrency: " 04 ",
    });
    expect(res.status).toBe(200);

    const row = await prisma.systemConfig.findUnique({
      where: { key: "CLASSIFIER_CONCURRENCY" },
    });
    expect(row?.value).toBe("4");
  });

  it("rolls back the entire PostgreSQL transaction and returns sanitized 500 if a subsequent upsert fails", async () => {
    await postConfig({
      maxConcurrency: 2,
      classifierConcurrency: 2,
    });

    const originalTransaction = prisma.$transaction.bind(prisma);
    let upsertCalls = 0;

    jest
      .spyOn(prisma, "$transaction")
      .mockImplementation((async (fn: unknown, options?: unknown) => {
        if (typeof fn !== "function") {
          return (originalTransaction as (...args: unknown[]) => unknown)(
            fn,
            options,
          );
        }

        return originalTransaction(async (tx) => {
          const proxiedTx = new Proxy(tx, {
            get(target, prop, receiver) {
              if (prop === "systemConfig") {
                return new Proxy(target.systemConfig, {
                  get(scTarget, scProp, scReceiver) {
                    if (scProp === "upsert") {
                      return (args: Parameters<typeof target.systemConfig.upsert>[0]) => {
                        upsertCalls += 1;
                        if (upsertCalls === 2) {
                          throw new Error(
                            "Simulated DB failure P2034 on postgres://internal-db",
                          );
                        }
                        return scTarget.upsert(args);
                      };
                    }
                    return Reflect.get(scTarget, scProp, scReceiver);
                  },
                });
              }
              return Reflect.get(target, prop, receiver);
            },
          });

          return (fn as (txClient: typeof tx) => Promise<unknown>)(proxiedTx);
        });
      }) as typeof prisma.$transaction);

    const res = await postConfig({
      maxConcurrency: 9,
      classifierConcurrency: 8,
    });

    expect(upsertCalls).toBe(2);
    expect(res.status).toBe(500);
    const bodyText = await res.text();
    expect(JSON.parse(bodyText)).toEqual({
      error: "Failed to update global worker settings",
    });
    expect(bodyText).not.toContain("P2034");
    expect(bodyText).not.toContain("postgres://");

    const rows = await prisma.systemConfig.findMany({
      where: {
        key: { in: ["SCRAPER_MAX_CONCURRENCY", "CLASSIFIER_CONCURRENCY"] },
      },
    });
    const map = new Map(rows.map((r) => [r.key, r.value]));
    expect(map.get("SCRAPER_MAX_CONCURRENCY")).toBe("2");
    expect(map.get("CLASSIFIER_CONCURRENCY")).toBe("2");
  });
});
