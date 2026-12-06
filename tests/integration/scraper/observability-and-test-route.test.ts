/**
 * @jest-environment node
 */
import "dotenv/config";

// Network and audit-file side effects are stubbed; retention is mocked so the
// test never writes the shared SystemConfig row (APC-53 FR-6, AC-12).
jest.mock("@/lib/scraper/engine", () => ({
  ...jest.requireActual("@/lib/scraper/engine"),
  fetchHtml: jest.fn(async () => "<html></html>"),
  saveAuditPayload: jest.fn(async () => undefined),
}));
jest.mock("@/services/jobCleanupService", () => ({
  ...jest.requireActual("@/services/jobCleanupService"),
  getRetentionDays: jest.fn(async () => 1),
}));

import { NextRequest } from "next/server";
import { POST as testHandler } from "@/app/api/scrape/test/route";
import { registerStrategy } from "@/lib/scraper/registry";
import { prisma, pool } from "@/lib/db/prisma";
import { getRetentionDays } from "@/services/jobCleanupService";

const PORTAL_ID = "apc53-test-route-portal";
const DAY = 24 * 60 * 60 * 1000;

afterAll(async () => {
  await prisma.$disconnect();
  await pool.end();
});

describe("POST /api/scrape/test stays unfiltered (APC-53 FR-6)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns raw extracted items even when older than the retention window, and stores nothing", async () => {
    const old = new Date(Date.now() - 400 * DAY);
    registerStrategy({
      portalId: PORTAL_ID,
      extractList: () => [
        {
          externalJobId: "apc53-route-old",
          title: "Very old",
          company: "Route Co",
          url: "https://jobs.example.com/apc53-route-old",
          postedAt: old,
        },
        {
          externalJobId: "apc53-route-undated",
          title: "Undated",
          company: "Route Co",
          url: "https://jobs.example.com/apc53-route-undated",
        },
      ],
      extractDeep: () => ({ fullDescription: "" }),
    });

    const res = await testHandler(
      new NextRequest("http://localhost/api/scrape/test", {
        method: "POST",
        body: JSON.stringify({
          url: "https://jobs.example.com/apc53-search",
          portalId: PORTAL_ID,
          type: "LIST",
        }),
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.type).toBe("LIST");
    expect(body.count).toBe(2);
    expect(
      body.data.map((d: { externalJobId: string }) => d.externalJobId),
    ).toEqual(["apc53-route-old", "apc53-route-undated"]);

    // The tester must not apply the retention window at all.
    expect(getRetentionDays).not.toHaveBeenCalled();

    // The tester never persists listings.
    expect(
      await prisma.jobListing.count({ where: { portalId: PORTAL_ID } }),
    ).toBe(0);
  });
});
