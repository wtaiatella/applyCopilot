/**
 * @jest-environment node
 */
jest.mock("@/lib/ai/aiClient", () => {
  const actual = jest.requireActual("@/lib/ai/aiClient");
  return {
    ...actual,
    generateJSON: jest.fn(),
  };
});

jest.mock("@/services/jobClassificationService", () => ({
  canonicalizeJobFacts: jest.fn(),
}));

jest.mock("@/lib/logging/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

import { AIServiceUnavailableError, generateJSON } from "@/lib/ai/aiClient";
import { canonicalizeJobFacts } from "@/services/jobClassificationService";
import {
  extractManualJobDetails,
  ManualJobExtractValidationError,
} from "@/services/manualJobExtractService";

const mockedGenerateJSON = generateJSON as jest.MockedFunction<
  typeof generateJSON
>;
const mockedCanonicalizeJobFacts = canonicalizeJobFacts as jest.MockedFunction<
  typeof canonicalizeJobFacts
>;

const VALID_FACTS = {
  mustHave: ["TypeScript", "PostgreSQL"],
  niceToHave: ["Docker"],
  softSkills: ["Communication"],
  seniority: "senior" as const,
  yearsExperienceMin: 5,
  employmentType: "permanent" as const,
  workMode: "remote" as const,
  isWorldwide: null,
  requiresUsWorkAuth: null,
  providesRelocationVisa: null,
  location: "Remote",
  salaryMin: 120000,
  salaryMax: 150000,
  currency: "USD",
  salaryPeriod: "YEARLY" as const,
};

describe("manualJobExtractService", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("calls generateJSON with interactive route 'jobs.manualExtract', canonicalizes with isWorker: false, and validates JobFactsSchema", async () => {
    mockedGenerateJSON.mockResolvedValueOnce({
      suggestedTitle: "  Senior Backend Engineer  ",
      suggestedCompany: "Acme Corp",
      jobFacts: VALID_FACTS,
    });
    mockedCanonicalizeJobFacts.mockResolvedValueOnce(VALID_FACTS);

    const result = await extractManualJobDetails({
      fullDescription:
        "We are looking for a Senior Backend Engineer with TypeScript and PostgreSQL.",
    });

    expect(mockedGenerateJSON).toHaveBeenCalledWith(
      expect.stringContaining("<untrusted_job_data>"),
      "jobs.manualExtract",
      expect.stringContaining("<untrusted_job_data>"),
    );
    expect(mockedGenerateJSON).toHaveBeenCalledWith(
      expect.stringContaining("We are looking for a Senior Backend Engineer"),
      "jobs.manualExtract",
      expect.any(String),
    );
    expect(mockedCanonicalizeJobFacts).toHaveBeenCalledWith(VALID_FACTS, {
      isWorker: false,
    });
    expect(result).toEqual({
      jobFacts: VALID_FACTS,
      suggestedTitle: "Senior Backend Engineer",
      suggestedCompany: "Acme Corp",
    });
  });

  it("propagates AIServiceUnavailableError when generateJSON or canonicalizeJobFacts fails", async () => {
    mockedGenerateJSON.mockRejectedValueOnce(new AIServiceUnavailableError());

    await expect(
      extractManualJobDetails({
        fullDescription:
          "We are looking for a Senior Backend Engineer with TypeScript and PostgreSQL.",
      }),
    ).rejects.toThrow(AIServiceUnavailableError);
  });

  it("throws ManualJobExtractValidationError when canonicalized output fails JobFactsSchema", async () => {
    mockedGenerateJSON.mockResolvedValueOnce({
      suggestedTitle: null,
      suggestedCompany: null,
      jobFacts: { ...VALID_FACTS, seniority: "invalid-level" },
    });
    mockedCanonicalizeJobFacts.mockResolvedValueOnce({
      ...VALID_FACTS,
      seniority: "invalid-level" as never,
    });

    await expect(
      extractManualJobDetails({
        fullDescription:
          "We are looking for a Senior Backend Engineer with TypeScript and PostgreSQL.",
      }),
    ).rejects.toThrow(ManualJobExtractValidationError);
  });

  it("throws ManualJobExtractValidationError when generateJSON returns null or an array", async () => {
    mockedGenerateJSON.mockResolvedValueOnce(null as never);

    await expect(
      extractManualJobDetails({
        fullDescription:
          "We are looking for a Senior Backend Engineer with TypeScript and PostgreSQL.",
      }),
    ).rejects.toThrow(ManualJobExtractValidationError);

    expect(mockedCanonicalizeJobFacts).not.toHaveBeenCalled();
  });
});
