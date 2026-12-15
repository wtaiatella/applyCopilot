/**
 * @jest-environment node
 */
import { POST } from "@/app/api/jobs/manual/extract/route";
import { AIServiceUnavailableError } from "@/lib/ai/aiClient";
import {
  AiRateLimitExceededError,
  assertAiRateLimit,
} from "@/lib/ai/aiRateLimit";
import { auth } from "@/lib/auth/auth";
import { extractManualJobDetails } from "@/services/manualJobExtractService";

jest.mock("@/lib/auth/auth", () => ({
  auth: jest.fn(),
}));

jest.mock("@/lib/ai/aiRateLimit", () => {
  const actual = jest.requireActual("@/lib/ai/aiRateLimit");
  return {
    ...actual,
    assertAiRateLimit: jest.fn(),
  };
});

jest.mock("@/services/manualJobExtractService", () => ({
  extractManualJobDetails: jest.fn(),
}));

const mockedAuth = auth as jest.MockedFunction<typeof auth>;
const mockedAssertAiRateLimit = assertAiRateLimit as jest.MockedFunction<
  typeof assertAiRateLimit
>;
const mockedExtractManualJobDetails =
  extractManualJobDetails as jest.MockedFunction<
    typeof extractManualJobDetails
  >;

describe("POST /api/jobs/manual/extract", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedAssertAiRateLimit.mockResolvedValue(undefined);
  });

  it("returns 429 when daily AI rate limit is exceeded", async () => {
    mockedAuth.mockResolvedValueOnce({ user: { id: "user-1" } } as never);
    mockedAssertAiRateLimit.mockRejectedValueOnce(
      new AiRateLimitExceededError("manual_job_extract", 30),
    );

    const req = new Request("http://localhost/api/jobs/manual/extract", {
      method: "POST",
      body: JSON.stringify({
        fullDescription:
          "We are looking for a Senior Backend Engineer with TypeScript and PostgreSQL.",
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(429);
    expect(mockedAssertAiRateLimit).toHaveBeenCalledWith(
      "user-1",
      "manual_job_extract",
      30,
    );
    expect(mockedExtractManualJobDetails).not.toHaveBeenCalled();
  });

  it("returns 401 when unauthenticated", async () => {
    mockedAuth.mockResolvedValueOnce(null as never);

    const req = new Request("http://localhost/api/jobs/manual/extract", {
      method: "POST",
      body: JSON.stringify({
        fullDescription: "A detailed job description with more than 20 chars.",
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  it("returns 400 on invalid JSON", async () => {
    mockedAuth.mockResolvedValueOnce({ user: { id: "user-1" } } as never);

    const req = new Request("http://localhost/api/jobs/manual/extract", {
      method: "POST",
      body: "{bad json",
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it("returns 400 when fullDescription fails Zod validation", async () => {
    mockedAuth.mockResolvedValueOnce({ user: { id: "user-1" } } as never);

    const req = new Request("http://localhost/api/jobs/manual/extract", {
      method: "POST",
      body: JSON.stringify({ fullDescription: "Too short" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toBe("Validation failed");
  });

  it("returns sanitized 503 when AIServiceUnavailableError is thrown", async () => {
    mockedAuth.mockResolvedValueOnce({ user: { id: "user-1" } } as never);
    mockedExtractManualJobDetails.mockRejectedValueOnce(
      new AIServiceUnavailableError(),
    );

    const req = new Request("http://localhost/api/jobs/manual/extract", {
      method: "POST",
      body: JSON.stringify({
        fullDescription:
          "We are looking for a Senior Backend Engineer with TypeScript and PostgreSQL.",
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(503);
    const data = await res.json();
    expect(data.error).toBe(
      "AI service temporarily unavailable. Please try again later.",
    );
  });

  it("returns 500 when an unexpected error is thrown", async () => {
    mockedAuth.mockResolvedValueOnce({ user: { id: "user-1" } } as never);
    mockedExtractManualJobDetails.mockRejectedValueOnce(
      new Error("Unexpected internal failure"),
    );

    const req = new Request("http://localhost/api/jobs/manual/extract", {
      method: "POST",
      body: JSON.stringify({
        fullDescription:
          "We are looking for a Senior Backend Engineer with TypeScript and PostgreSQL.",
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(500);
    const data = await res.json();
    expect(data.error).toBe("Internal server error");
  });

  it("returns 200 with extracted jobFacts and optional suggestions on success", async () => {
    mockedAuth.mockResolvedValueOnce({ user: { id: "user-1" } } as never);
    mockedExtractManualJobDetails.mockResolvedValueOnce({
      jobFacts: {
        mustHave: ["TypeScript", "PostgreSQL"],
        niceToHave: ["Docker"],
        softSkills: ["Communication"],
        seniority: "senior",
        yearsExperienceMin: 5,
        employmentType: "permanent",
        workMode: "remote",
        isWorldwide: null,
        requiresUsWorkAuth: null,
        providesRelocationVisa: null,
        location: "Remote",
        salaryMin: 120000,
        salaryMax: 150000,
        currency: "USD",
        salaryPeriod: "YEARLY",
      },
      suggestedTitle: "Senior Backend Engineer",
      suggestedCompany: "Acme Corp",
    });

    const req = new Request("http://localhost/api/jobs/manual/extract", {
      method: "POST",
      body: JSON.stringify({
        fullDescription:
          "We are looking for a Senior Backend Engineer with TypeScript and PostgreSQL.",
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.jobFacts.mustHave).toEqual(["TypeScript", "PostgreSQL"]);
    expect(data.suggestedTitle).toBe("Senior Backend Engineer");
    expect(data.suggestedCompany).toBe("Acme Corp");
  });
});
