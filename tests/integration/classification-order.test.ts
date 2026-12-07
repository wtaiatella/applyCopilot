/**
 * @jest-environment node
 */
import "dotenv/config";

// APC-53 T023: the classification queue orders by effective date
// (COALESCE(postedAt, createdAt) DESC, createdAt DESC, id ASC) with undated
// rows interleaved, never first. The ordering SQL is exercised against the real
// dev DB; only the LLM/embedding services are mocked.
jest.mock("@/services/jobClassificationService", () => ({
  classifyJobListing: jest.fn(),
  canonicalizeJobFacts: jest.fn((facts: unknown) => Promise.resolve(facts)),
}));
jest.mock("@/lib/ai/vector-service", () => ({
  generateEmbedding: jest.fn(),
}));

import { prisma, pool } from "@/lib/db/prisma";
import { runClassificationWorker } from "@/lib/workers/classification-worker";
import { classifyJobListing } from "@/services/jobClassificationService";
import { generateEmbedding } from "@/lib/ai/vector-service";
import { assertSafeTestDb } from "./helpers/assert-safe-test-db";
import { safeCleanup } from "./helpers/test-fixtures";

const PORTAL = "apc53-classification-order";
const HOUR = 60 * 60 * 1000;
const RUN = `${Date.now()}`;
const ids: string[] = [];

function validFacts() {
  return {
    mustHave: ["React"],
    niceToHave: [],
    softSkills: [],
    seniority: "senior",
    yearsExperienceMin: 3,
    employmentType: "permanent",
    workMode: "remote",
    isWorldwide: null,
    requiresUsWorkAuth: null,
    providesRelocationVisa: null,
    location: null,
    salaryMin: null,
    salaryMax: null,
    currency: null,
  };
}

async function make(
  label: string,
  postedAt: Date | null,
  createdAt: Date,
): Promise<string> {
  const row = await prisma.jobListing.create({
    data: {
      portalId: PORTAL,
      externalJobId: `${RUN}-${label}`,
      title: label,
      company: "Order Co",
      url: `https://jobs.example.com/${RUN}/${label}`,
      isFullDescriptionFetched: true,
      fullDescription: `Description of ${label}`,
      classificationStatus: "PENDING",
      postedAt,
      createdAt,
    },
  });
  ids.push(row.id);
  return row.id;
}

beforeAll(() => {
  assertSafeTestDb();
});

afterAll(async () => {
  await safeCleanup("classification-order listings", () =>
    prisma.jobListing.deleteMany({ where: { id: { in: ids } } }),
  );
  await prisma.$disconnect();
  await pool.end();
});

describe("Classification queue order (APC-53, FR-13, AC-5)", () => {
  it("classifies by effective date desc, interleaving undated rows, ties by createdAt desc", async () => {
    const now = Date.now();
    // Fixtures sit ~100 days in the future so they outrank every real row (even real future-dated ones) in the shared dev DB.
    const A = await make("A-posted-5h", new Date(now + (100 * 24 + 5) * HOUR), new Date(now - 30 * 24 * HOUR));
    const U1 = await make("U1-undated-4h", null, new Date(now + (100 * 24 + 4) * HOUR));
    const B = await make("B-posted-3h", new Date(now + (100 * 24 + 3) * HOUR), new Date(now - 10 * 24 * HOUR));
    const U2 = await make("U2-undated-2h", null, new Date(now + (100 * 24 + 2) * HOUR));
    const tieSame = new Date(now + (100 * 24 + 1) * HOUR);
    const CEarly = await make("C-early", tieSame, new Date(now - 2 * 24 * HOUR));
    const CLate = await make("C-late", tieSame, new Date(now - 1 * HOUR));

    (classifyJobListing as jest.Mock).mockResolvedValue({ jobFacts: validFacts() });
    (generateEmbedding as jest.Mock).mockResolvedValue(new Array(1024).fill(0.5));

    // Real SQL runs; the result is narrowed to this test's fixtures so the worker
    // never touches real listings. Later drain iterations see an empty queue.
    const original = prisma.$queryRaw.bind(prisma);
    let calls = 0;
    // Worker concurrency makes classify() start order nondeterministic, so the
    // queue order is read from the rows the real SQL returned.
    let queueOrder: string[] = [];
    const spy = jest
      .spyOn(prisma, "$queryRaw")
      .mockImplementation(((...args: unknown[]) => {
        const result = (original as (...a: unknown[]) => Promise<unknown>)(...args);
        calls++;
        return calls === 1
          ? (result as Promise<{ id: string }[]>).then((rows) => {
              const mine = rows.filter((r) => ids.includes(r.id));
              queueOrder = mine.map((r) => r.id);
              return mine;
            })
          : Promise.resolve([]);
      }) as never);

    try {
      await runClassificationWorker({ sleepFn: async () => {} });
    } finally {
      spy.mockRestore();
    }

    expect(queueOrder).toEqual([A, U1, B, U2, CLate, CEarly]);
    expect(queueOrder[0]).not.toBe(U1); // undated is not first
    const classified = (classifyJobListing as jest.Mock).mock.calls.map(
      (c) => (c[0] as { id: string }).id,
    );
    expect([...classified].sort()).toEqual([...queueOrder].sort());
  });
});
