import { SkillKind } from "@prisma/client";
import {
  createManualJob,
  computeSingleJobMatchScore,
  EMPTY_JOB_FACTS,
  ManualJobProfileNotFoundError,
} from "@/services/manualJobService";
import { prisma } from "@/lib/db/prisma";
import { generateEmbedding } from "@/lib/ai/vector-service";
import {
  fetchSkillVectors,
  getMatchDisplayThreshold,
  scoreMaxCosine,
} from "@/services/skillVectorLookupService";
import { computeMatchScore } from "@/services/matchScorer";

jest.mock("@/lib/db/prisma", () => ({
  prisma: {
    $queryRaw: jest.fn(),
    $executeRaw: jest.fn(),
    $transaction: jest.fn(),
    userPreferences: {
      findUnique: jest.fn(),
    },
  },
}));

jest.mock("@/lib/ai/vector-service", () => ({
  generateEmbedding: jest.fn(),
}));

jest.mock("@/services/skillVectorLookupService", () => ({
  fetchSkillVectors: jest.fn(),
  getMatchDisplayThreshold: jest.fn(),
  scoreMaxCosine: jest.fn(),
}));

jest.mock("@/services/matchScorer", () => ({
  computeMatchScore: jest.fn(),
}));

jest.mock("@/lib/logging/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

describe("manualJobService", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("createManualJob", () => {
    it("throws ManualJobProfileNotFoundError when user profile does not exist", async () => {
      (prisma.$queryRaw as jest.Mock).mockResolvedValue([]);

      await expect(
        createManualJob("user-missing", {
          title: "Backend Engineer",
          company: "Acme",
          location: [],
        }),
      ).rejects.toThrow(ManualJobProfileNotFoundError);
    });

    it("atomically creates manual JobListing + JobFavorite, generates embedding, and returns match score", async () => {
      const profileFacts = {
        skills: ["TypeScript", "PostgreSQL"],
        softSkills: ["Communication"],
        seniority: "senior",
        totalYearsExperience: 6,
      };
      (prisma.$queryRaw as jest.Mock).mockResolvedValue([
        {
          id: "profile-1",
          embeddingText: "[0.1,0.2]",
          profileFacts,
        },
      ]);

      const mockTx = {
        jobListing: {
          create: jest.fn().mockResolvedValue({ id: "job-123" }),
        },
        jobFavorite: {
          upsert: jest.fn().mockResolvedValue({ id: "fav-1" }),
        },
      };
      (prisma.$transaction as jest.Mock).mockImplementation(
        async (fn: (tx: typeof mockTx) => Promise<string>) => fn(mockTx),
      );
      (generateEmbedding as jest.Mock).mockResolvedValue([0.5, 0.6]);
      (prisma.$executeRaw as jest.Mock).mockResolvedValue(1);
      (prisma.userPreferences.findUnique as jest.Mock).mockResolvedValue(null);
      (getMatchDisplayThreshold as jest.Mock).mockResolvedValue(83);
      (fetchSkillVectors as jest.Mock).mockResolvedValue(new Map());
      (scoreMaxCosine as jest.Mock).mockReturnValue({
        score: 85,
        itemScores: { TypeScript: 85 },
      });
      (computeMatchScore as jest.Mock).mockReturnValue({
        score: 84,
        disqualified: false,
        disqualifyReason: null,
      });

      const result = await createManualJob("user-1", {
        title: "Senior Backend Engineer",
        company: "Acme Corp",
        url: "https://acme.com/jobs/1",
        location: ["Remote"],
        fullDescription: "Build APIs with TypeScript and PostgreSQL.",
        jobFacts: {
          ...EMPTY_JOB_FACTS,
          mustHave: ["TypeScript"],
          workMode: "remote",
          seniority: "senior",
          isWorldwide: true,
        },
      });

      expect(mockTx.jobListing.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            portalId: "manual",
            createdByProfileId: "profile-1",
            title: "Senior Backend Engineer",
            company: "Acme Corp",
            classificationStatus: "COMPLETED",
            locationType: "remote",
            countries: ["Worldwide"],
            experienceLevel: "senior",
          }),
        }),
      );
      expect(mockTx.jobFavorite.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            profileId_jobListingId: {
              profileId: "profile-1",
              jobListingId: "job-123",
            },
          },
        }),
      );
      expect(generateEmbedding).toHaveBeenCalledWith("TypeScript");
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
      expect(fetchSkillVectors).toHaveBeenCalledWith(
        ["TypeScript", "PostgreSQL"],
        SkillKind.HARD,
      );
      expect(result).toEqual({
        jobId: "job-123",
        favorite: true,
        matchScore: 84,
        disqualified: false,
        disqualifyReason: null,
      });
    });

    it("persists manual job even when generateEmbedding fails (graceful degradation)", async () => {
      (prisma.$queryRaw as jest.Mock).mockResolvedValue([
        {
          id: "profile-1",
          embeddingText: null,
          profileFacts: null,
        },
      ]);
      const mockTx = {
        jobListing: {
          create: jest.fn().mockResolvedValue({ id: "job-456" }),
        },
        jobFavorite: {
          upsert: jest.fn().mockResolvedValue({ id: "fav-2" }),
        },
      };
      (prisma.$transaction as jest.Mock).mockImplementation(
        async (fn: (tx: typeof mockTx) => Promise<string>) => fn(mockTx),
      );
      (generateEmbedding as jest.Mock).mockRejectedValue(
        new Error("LiteLLM offline"),
      );

      const result = await createManualJob("user-1", {
        title: "Staff Engineer",
        company: "Beta Inc",
        location: [],
        jobFacts: {
          ...EMPTY_JOB_FACTS,
          mustHave: ["Go"],
        },
      });

      expect(result).toEqual({
        jobId: "job-456",
        favorite: true,
        matchScore: null,
        disqualified: false,
        disqualifyReason: null,
      });
    });
  });

  describe("computeSingleJobMatchScore", () => {
    it("returns matchScore: null when profile is not synced", async () => {
      const score = await computeSingleJobMatchScore(
        { id: "profile-1", embeddingText: null, profileFacts: null },
        EMPTY_JOB_FACTS,
      );
      expect(score).toEqual({
        matchScore: null,
        disqualified: false,
        disqualifyReason: null,
      });
    });
  });
});
