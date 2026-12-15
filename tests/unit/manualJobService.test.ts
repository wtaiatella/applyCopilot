import { SkillKind } from "@prisma/client";
import {
  createManualJob,
  updateManualJob,
  computeSingleJobMatchScore,
  EMPTY_JOB_FACTS,
  ManualJobForbiddenError,
  ManualJobNotFoundError,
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
    jobListing: {
      findUnique: jest.fn(),
      update: jest.fn(),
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

  describe("updateManualJob", () => {
    it("throws ManualJobNotFoundError when job does not exist", async () => {
      (prisma.$queryRaw as jest.Mock).mockResolvedValue([
        { id: "profile-1", embeddingText: null, profileFacts: null },
      ]);
      (prisma.jobListing.findUnique as jest.Mock).mockResolvedValue(null);

      await expect(
        updateManualJob("user-1", "missing-job", {
          title: "Backend Engineer",
          company: "Acme",
          location: [],
        }),
      ).rejects.toThrow(ManualJobNotFoundError);
    });

    it("throws ManualJobForbiddenError when job is a scraped job (portalId !== 'manual')", async () => {
      (prisma.$queryRaw as jest.Mock).mockResolvedValue([
        { id: "profile-1", embeddingText: null, profileFacts: null },
      ]);
      (prisma.jobListing.findUnique as jest.Mock).mockResolvedValue({
        id: "scraped-1",
        portalId: "remotive",
        createdByProfileId: null,
      });

      await expect(
        updateManualJob("user-1", "scraped-1", {
          title: "Backend Engineer",
          company: "Acme",
          location: [],
        }),
      ).rejects.toThrow(ManualJobForbiddenError);
    });

    it("throws ManualJobForbiddenError when manual job belongs to another profile", async () => {
      (prisma.$queryRaw as jest.Mock).mockResolvedValue([
        { id: "profile-1", embeddingText: null, profileFacts: null },
      ]);
      (prisma.jobListing.findUnique as jest.Mock).mockResolvedValue({
        id: "manual-other",
        portalId: "manual",
        createdByProfileId: "profile-other",
      });

      await expect(
        updateManualJob("user-1", "manual-other", {
          title: "Backend Engineer",
          company: "Acme",
          location: [],
        }),
      ).rejects.toThrow(ManualJobForbiddenError);
    });

    it("updates manual job, refreshes embedding, and recalculates match score for owner", async () => {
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
      (prisma.jobListing.findUnique as jest.Mock).mockResolvedValue({
        id: "job-123",
        portalId: "manual",
        createdByProfileId: "profile-1",
      });
      (prisma.jobListing.update as jest.Mock).mockResolvedValue({
        id: "job-123",
      });
      (generateEmbedding as jest.Mock).mockResolvedValue([0.7, 0.8]);
      (prisma.$executeRaw as jest.Mock).mockResolvedValue(1);
      (prisma.userPreferences.findUnique as jest.Mock).mockResolvedValue(null);
      (getMatchDisplayThreshold as jest.Mock).mockResolvedValue(83);
      (fetchSkillVectors as jest.Mock).mockResolvedValue(new Map());
      (scoreMaxCosine as jest.Mock).mockReturnValue({
        score: 90,
        itemScores: { TypeScript: 90 },
      });
      (computeMatchScore as jest.Mock).mockReturnValue({
        score: 91,
        disqualified: false,
        disqualifyReason: null,
      });

      const result = await updateManualJob("user-1", "job-123", {
        title: "Principal Backend Engineer",
        company: "Acme Corp",
        url: "https://acme.com/jobs/1",
        location: ["Remote"],
        fullDescription: "Updated description.",
        jobFacts: {
          ...EMPTY_JOB_FACTS,
          mustHave: ["TypeScript"],
          workMode: "remote",
          seniority: "senior",
        },
      });

      expect(prisma.jobListing.update).toHaveBeenCalledWith({
        where: { id: "job-123" },
        data: expect.objectContaining({
          title: "Principal Backend Engineer",
          company: "Acme Corp",
          classificationStatus: "COMPLETED",
          locationType: "remote",
          experienceLevel: "senior",
        }),
      });
      expect(generateEmbedding).toHaveBeenCalledWith("TypeScript");
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
      expect(result).toEqual({
        jobId: "job-123",
        favorite: true,
        matchScore: 91,
        disqualified: false,
        disqualifyReason: null,
      });
    });

    it("clears embedding to NULL when mustHave is empty on update", async () => {
      (prisma.$queryRaw as jest.Mock).mockResolvedValue([
        {
          id: "profile-1",
          embeddingText: null,
          profileFacts: null,
        },
      ]);
      (prisma.jobListing.findUnique as jest.Mock).mockResolvedValue({
        id: "job-123",
        portalId: "manual",
        createdByProfileId: "profile-1",
      });
      (prisma.jobListing.update as jest.Mock).mockResolvedValue({
        id: "job-123",
      });
      (prisma.$executeRaw as jest.Mock).mockResolvedValue(1);

      await updateManualJob("user-1", "job-123", {
        title: "Principal Backend Engineer",
        company: "Acme Corp",
        location: [],
        jobFacts: {
          ...EMPTY_JOB_FACTS,
          mustHave: [],
        },
      });

      expect(generateEmbedding).not.toHaveBeenCalled();
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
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
