/**
 * @jest-environment node
 */
import { PATCH } from "@/app/api/jobs/manual/[id]/route";
import { GET } from "@/app/api/jobs/[id]/route";
import { auth } from "@/lib/auth/auth";
import { prisma } from "@/lib/db/prisma";
import {
  ManualJobForbiddenError,
  ManualJobNotFoundError,
  updateManualJob,
} from "@/services/manualJobService";

jest.mock("@/lib/auth/auth", () => ({
  auth: jest.fn(),
}));

jest.mock("@/lib/db/prisma", () => ({
  prisma: {
    jobListing: {
      findUnique: jest.fn(),
    },
    userProfile: {
      findUnique: jest.fn(),
    },
  },
}));

jest.mock("@/services/manualJobService", () => {
  const actual = jest.requireActual("@/services/manualJobService");
  return {
    ...actual,
    updateManualJob: jest.fn(),
  };
});

jest.mock("@/lib/logging/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

const mockedAuth = auth as jest.MockedFunction<typeof auth>;
const mockedUpdateManualJob = updateManualJob as jest.MockedFunction<
  typeof updateManualJob
>;

describe("PATCH /api/jobs/manual/[id]", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns 401 when unauthenticated", async () => {
    mockedAuth.mockResolvedValueOnce(null as never);

    const req = new Request("http://localhost/api/jobs/manual/job-1", {
      method: "PATCH",
      body: JSON.stringify({ title: "Engineer", company: "Acme" }),
    });
    const res = await PATCH(req, { params: Promise.resolve({ id: "job-1" }) });
    expect(res.status).toBe(401);
  });

  it("returns 400 when payload fails Zod validation", async () => {
    mockedAuth.mockResolvedValueOnce({ user: { id: "user-1" } } as never);

    const req = new Request("http://localhost/api/jobs/manual/job-1", {
      method: "PATCH",
      body: JSON.stringify({ title: "", company: "Acme" }),
    });
    const res = await PATCH(req, { params: Promise.resolve({ id: "job-1" }) });
    expect(res.status).toBe(400);
  });

  it("returns 403 when updateManualJob throws ManualJobForbiddenError", async () => {
    mockedAuth.mockResolvedValueOnce({ user: { id: "user-1" } } as never);
    mockedUpdateManualJob.mockRejectedValueOnce(new ManualJobForbiddenError());

    const req = new Request("http://localhost/api/jobs/manual/job-1", {
      method: "PATCH",
      body: JSON.stringify({ title: "Engineer", company: "Acme" }),
    });
    const res = await PATCH(req, { params: Promise.resolve({ id: "job-1" }) });
    expect(res.status).toBe(403);
  });

  it("returns 404 when updateManualJob throws ManualJobNotFoundError", async () => {
    mockedAuth.mockResolvedValueOnce({ user: { id: "user-1" } } as never);
    mockedUpdateManualJob.mockRejectedValueOnce(new ManualJobNotFoundError());

    const req = new Request("http://localhost/api/jobs/manual/job-missing", {
      method: "PATCH",
      body: JSON.stringify({ title: "Engineer", company: "Acme" }),
    });
    const res = await PATCH(req, {
      params: Promise.resolve({ id: "job-missing" }),
    });
    expect(res.status).toBe(404);
  });

  it("returns 200 with updated match score for owner", async () => {
    mockedAuth.mockResolvedValueOnce({ user: { id: "user-1" } } as never);
    mockedUpdateManualJob.mockResolvedValueOnce({
      jobId: "job-1",
      favorite: true,
      matchScore: 87,
      disqualified: false,
      disqualifyReason: null,
    });

    const req = new Request("http://localhost/api/jobs/manual/job-1", {
      method: "PATCH",
      body: JSON.stringify({ title: "Staff Engineer", company: "Acme" }),
    });
    const res = await PATCH(req, { params: Promise.resolve({ id: "job-1" }) });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      jobId: "job-1",
      favorite: true,
      matchScore: 87,
      disqualified: false,
      disqualifyReason: null,
    });
  });
});

describe("GET /api/jobs/[id]", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns 401 when unauthenticated", async () => {
    mockedAuth.mockResolvedValueOnce(null as never);

    const req = new Request("http://localhost/api/jobs/job-1");
    const res = await GET(req, { params: Promise.resolve({ id: "job-1" }) });
    expect(res.status).toBe(401);
  });

  it("returns 403 when another user tries to read a private manual job", async () => {
    mockedAuth.mockResolvedValueOnce({ user: { id: "user-2" } } as never);
    (prisma.jobListing.findUnique as jest.Mock).mockResolvedValueOnce({
      id: "manual-1",
      portalId: "manual",
      createdByProfileId: "profile-1",
      title: "Private Manual Job",
      company: "Secret Co",
      location: [],
      url: null,
      fullDescription: "Private",
      isFullDescriptionFetched: true,
      jobFacts: null,
      locationType: null,
      countries: [],
      jobType: null,
      experienceLevel: null,
      postedAt: null,
      salaryMin: null,
      salaryMax: null,
      currency: null,
      salaryPeriod: null,
    });
    (prisma.userProfile.findUnique as jest.Mock).mockResolvedValueOnce({
      id: "profile-2",
    });

    const req = new Request("http://localhost/api/jobs/manual-1");
    const res = await GET(req, { params: Promise.resolve({ id: "manual-1" }) });
    expect(res.status).toBe(403);
  });

  it("returns full ManualJobDTO with isOwner: true for the manual job creator", async () => {
    mockedAuth.mockResolvedValueOnce({ user: { id: "user-1" } } as never);
    (prisma.jobListing.findUnique as jest.Mock).mockResolvedValueOnce({
      id: "manual-1",
      portalId: "manual",
      createdByProfileId: "profile-1",
      title: "Senior Engineer",
      company: "Acme",
      location: ["Remote"],
      url: "https://acme.com/jobs/1",
      fullDescription: "Build great things.",
      isFullDescriptionFetched: true,
      jobFacts: {
        mustHave: ["TypeScript"],
        niceToHave: [],
        softSkills: [],
        seniority: "senior",
        yearsExperienceMin: 5,
        employmentType: "permanent",
        workMode: "remote",
        isWorldwide: true,
        requiresUsWorkAuth: false,
        providesRelocationVisa: false,
        location: "Remote",
        salaryMin: 120000,
        salaryMax: 160000,
        currency: "USD",
        salaryPeriod: "YEARLY",
      },
      locationType: "remote",
      countries: ["Worldwide"],
      jobType: "permanent",
      experienceLevel: "senior",
      postedAt: null,
      salaryMin: 120000,
      salaryMax: 160000,
      currency: "USD",
      salaryPeriod: "YEARLY",
    });
    (prisma.userProfile.findUnique as jest.Mock).mockResolvedValueOnce({
      id: "profile-1",
    });

    const req = new Request("http://localhost/api/jobs/manual-1");
    const res = await GET(req, { params: Promise.resolve({ id: "manual-1" }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.isOwner).toBe(true);
    expect(body.portalId).toBe("manual");
    expect(body.jobFacts.mustHave).toEqual(["TypeScript"]);
    expect(body.salaryMin).toBe(120000);
  });

  it("returns scraped job with isOwner: false for any authenticated user", async () => {
    mockedAuth.mockResolvedValueOnce({ user: { id: "user-2" } } as never);
    (prisma.jobListing.findUnique as jest.Mock).mockResolvedValueOnce({
      id: "scraped-1",
      portalId: "remotive",
      createdByProfileId: null,
      title: "Scraped Role",
      company: "Public Co",
      location: ["Remote"],
      url: "https://remotive.com/jobs/1",
      fullDescription: "Public job",
      isFullDescriptionFetched: true,
      jobFacts: null,
      locationType: "remote",
      countries: [],
      jobType: null,
      experienceLevel: null,
      postedAt: null,
      salaryMin: null,
      salaryMax: null,
      currency: null,
      salaryPeriod: null,
    });
    (prisma.userProfile.findUnique as jest.Mock).mockResolvedValueOnce({
      id: "profile-2",
    });

    const req = new Request("http://localhost/api/jobs/scraped-1");
    const res = await GET(req, {
      params: Promise.resolve({ id: "scraped-1" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.isOwner).toBe(false);
    expect(body.portalId).toBe("remotive");
  });
});
