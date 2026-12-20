import { randomUUID } from "node:crypto";
import { Prisma, SalaryPeriod, SkillKind } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { canonicalizeJobUrl } from "@/lib/jobs/urlNormalizer";
import { logger } from "@/lib/logging/logger";
import { generateEmbedding } from "@/lib/ai/vector-service";
import { toPreferencePeriod } from "@/lib/salary/salary";
import type { JobFacts } from "@/lib/validation/jobFactsSchema";
import type { ManualJobSaveInput } from "@/lib/validation/manualJobSchema";
import type { ProfileFacts } from "@/lib/validation/profileFactsSchema";
import type { ManualJobSaveResponse } from "@/types/application";
import type { UserPreferencesDTO } from "@/types/profile";
import { computeMatchScore } from "@/services/matchScorer";
import {
  fetchSkillVectors,
  getMatchDisplayThreshold,
  scoreMaxCosine,
} from "@/services/skillVectorLookupService";

export class ManualJobProfileNotFoundError extends Error {
  constructor(message = "User profile not found") {
    super(message);
    this.name = "ManualJobProfileNotFoundError";
  }
}

export class ManualJobNotFoundError extends Error {
  constructor(message = "Manual job listing not found") {
    super(message);
    this.name = "ManualJobNotFoundError";
  }
}

export class ManualJobForbiddenError extends Error {
  constructor(message = "You do not have permission to edit this job") {
    super(message);
    this.name = "ManualJobForbiddenError";
  }
}

export const EMPTY_JOB_FACTS: JobFacts = {
  mustHave: [],
  niceToHave: [],
  softSkills: [],
  seniority: null,
  yearsExperienceMin: null,
  employmentType: null,
  workMode: null,
  isWorldwide: null,
  requiresUsWorkAuth: null,
  providesRelocationVisa: null,
  location: null,
  salaryMin: null,
  salaryMax: null,
  currency: null,
  salaryPeriod: null,
};

const DEFAULT_PREFERENCES: UserPreferencesDTO = {
  seniority: null,
  totalYearsExperience: null,
  acceptsContract: null,
  acceptsFreelance: null,
  acceptsOnsite: null,
  acceptsHybrid: null,
  acceptsRemote: null,
  onlyWorldwide: null,
  hasUsWorkAuth: null,
  requiresVisaRelocation: null,
  salaryMin: null,
  salaryCurrency: null,
  salaryPeriod: "YEARLY",
  hourlyMin: null,
  hourlyCurrency: null,
  excludeKeywords: [],
};

export interface ProfileScoreContext {
  id: string;
  embeddingText: string | null;
  profileFacts: ProfileFacts | null;
}

export interface SingleJobScoreResult {
  matchScore: number | null;
  disqualified: boolean;
  disqualifyReason: string | null;
}

export function buildJobListingColumnsFromInput(
  input: ManualJobSaveInput,
  jobFacts: JobFacts,
) {
  const resolvedLocation =
    input.location.length > 0
      ? input.location
      : jobFacts.location
        ? [jobFacts.location]
        : [];

  return {
    origin: "MANUAL" as const,
    title: input.title,
    company: input.company,
    url: input.url ?? null,
    canonicalUrl: input.url ? canonicalizeJobUrl(input.url) : null,
    location: resolvedLocation,
    fullDescription: input.fullDescription ?? null,
    isFullDescriptionFetched: Boolean(input.fullDescription?.trim()),
    jobFacts: jobFacts as unknown as Prisma.InputJsonValue,
    classificationStatus: "COMPLETED" as const,
    locationType: jobFacts.workMode ?? null,
    countries: jobFacts.isWorldwide ? ["Worldwide"] : [],
    jobType: jobFacts.employmentType ?? null,
    experienceLevel: jobFacts.seniority ?? null,
    salaryMin: jobFacts.salaryMin ?? null,
    salaryMax: jobFacts.salaryMax ?? null,
    currency: jobFacts.currency ?? null,
    salaryPeriod:
      (jobFacts.salaryPeriod as SalaryPeriod | null | undefined) ?? null,
  };
}

export async function loadProfileScoreContext(
  userId: string,
): Promise<ProfileScoreContext | null> {
  const rows = await prisma.$queryRaw<ProfileScoreContext[]>`
    SELECT id, embedding::text as "embeddingText", "profileFacts"
    FROM "UserProfile"
    WHERE "userId" = ${userId}
    LIMIT 1
  `;
  return rows[0] ?? null;
}

export async function loadUserPreferences(
  profileId: string,
): Promise<UserPreferencesDTO> {
  const prefsRow = await prisma.userPreferences.findUnique({
    where: { profileId },
  });
  if (!prefsRow) {
    return DEFAULT_PREFERENCES;
  }

  return {
    seniority: prefsRow.seniority as UserPreferencesDTO["seniority"],
    totalYearsExperience: prefsRow.totalYearsExperience,
    acceptsContract: prefsRow.acceptsContract,
    acceptsFreelance: prefsRow.acceptsFreelance,
    acceptsOnsite: prefsRow.acceptsOnsite,
    acceptsHybrid: prefsRow.acceptsHybrid,
    acceptsRemote: prefsRow.acceptsRemote,
    onlyWorldwide: prefsRow.onlyWorldwide,
    hasUsWorkAuth: prefsRow.hasUsWorkAuth,
    requiresVisaRelocation: prefsRow.requiresVisaRelocation,
    salaryMin: prefsRow.salaryMin,
    salaryCurrency: prefsRow.salaryCurrency,
    salaryPeriod: toPreferencePeriod(prefsRow.salaryPeriod, (original) =>
      logger.warn("Collapsed unsupported stored salaryPeriod to YEARLY", {
        profileId,
        salaryPeriod: original,
      }),
    ),
    hourlyMin: prefsRow.hourlyMin,
    hourlyCurrency: prefsRow.hourlyCurrency,
    excludeKeywords: prefsRow.excludeKeywords,
  };
}

export async function syncManualJobEmbedding(
  userId: string,
  jobId: string,
  mustHave: string[],
): Promise<void> {
  if (mustHave.length === 0) {
    try {
      await prisma.$executeRaw`
        UPDATE "JobListing"
        SET "embedding" = NULL, "updatedAt" = NOW()
        WHERE "id" = ${jobId}
      `;
    } catch (err) {
      logger.warn("manual_job_embedding_clear_failed", {
        userId,
        jobId,
        errorCategory: err instanceof Error ? err.name : "UnknownError",
      });
    }
    return;
  }

  try {
    const embeddingVector = await generateEmbedding(mustHave.join(" "));
    const vectorString = `[${embeddingVector.join(",")}]`;
    await prisma.$executeRaw`
      UPDATE "JobListing"
      SET "embedding" = ${vectorString}::vector, "updatedAt" = NOW()
      WHERE "id" = ${jobId}
    `;
  } catch (err) {
    // Graceful degradation: LiteLLM outage must never block manual job persistence.
    logger.warn("manual_job_embedding_failed", {
      userId,
      jobId,
      errorCategory: err instanceof Error ? err.name : "UnknownError",
    });
  }
}

/**
 * Computes Stage-2 composite match score for a single job using the exact same
 * `fetchSkillVectors`, `scoreMaxCosine`, and `computeMatchScore` pipeline as `GET /api/jobs`.
 * Returns `matchScore: null` when the user profile has not been synced yet.
 */
export async function computeSingleJobMatchScore(
  profile: ProfileScoreContext,
  jobFacts: JobFacts,
): Promise<SingleJobScoreResult> {
  if (!profile.embeddingText || !profile.profileFacts) {
    return {
      matchScore: null,
      disqualified: false,
      disqualifyReason: null,
    };
  }

  const profileFacts = profile.profileFacts;
  const [preferences, skillMatchThreshold] = await Promise.all([
    loadUserPreferences(profile.id),
    getMatchDisplayThreshold(),
  ]);

  const distinctHardSkills = Array.from(
    new Set([
      ...profileFacts.skills,
      ...jobFacts.mustHave,
      ...jobFacts.niceToHave,
    ]),
  );
  const distinctSoftSkills = Array.from(
    new Set([...profileFacts.softSkills, ...jobFacts.softSkills]),
  );

  const [hardSkillVectors, softSkillVectors] = await Promise.all([
    fetchSkillVectors(distinctHardSkills, SkillKind.HARD),
    fetchSkillVectors(distinctSoftSkills, SkillKind.SOFT),
  ]);

  const mustHave = scoreMaxCosine(
    jobFacts.mustHave,
    profileFacts.skills,
    hardSkillVectors,
    skillMatchThreshold,
  );
  const niceToHave = scoreMaxCosine(
    jobFacts.niceToHave,
    profileFacts.skills,
    hardSkillVectors,
    skillMatchThreshold,
  );
  const softSkills = scoreMaxCosine(
    jobFacts.softSkills,
    profileFacts.softSkills,
    softSkillVectors,
    skillMatchThreshold,
  );

  const result = computeMatchScore(
    {
      jobFacts,
      mustHaveScore: mustHave.score,
      mustHaveItemScores: mustHave.itemScores,
      niceToHaveScore: niceToHave.score,
      niceToHaveItemScores: niceToHave.itemScores,
      softSkillsScore: softSkills.score,
      softSkillsItemScores: softSkills.itemScores,
    },
    { profileFacts },
    preferences,
    skillMatchThreshold,
  );

  return {
    matchScore: result.score,
    disqualified: result.disqualified,
    disqualifyReason: result.disqualifyReason,
  };
}

/**
 * Atomically creates a manual `JobListing` (`portalId: "manual"`, `createdByProfileId`)
 * and `JobFavorite` for the authenticated user, optionally generates its `mustHave`
 * embedding, and returns the synchronously calculated Stage-2 match score.
 */
export async function createManualJob(
  userId: string,
  input: ManualJobSaveInput,
): Promise<ManualJobSaveResponse> {
  const profile = await loadProfileScoreContext(userId);
  if (!profile) {
    throw new ManualJobProfileNotFoundError();
  }

  const jobFacts: JobFacts = input.jobFacts ?? EMPTY_JOB_FACTS;
  const columns = buildJobListingColumnsFromInput(input, jobFacts);

  const jobId = await prisma.$transaction(async (tx) => {
    const created = await tx.jobListing.create({
      data: {
        portalId: "manual",
        externalJobId: `manual-${randomUUID()}`,
        createdByProfileId: profile.id,
        ...columns,
      },
      select: { id: true },
    });

    await tx.jobFavorite.upsert({
      where: {
        profileId_jobListingId: {
          profileId: profile.id,
          jobListingId: created.id,
        },
      },
      create: {
        profileId: profile.id,
        jobListingId: created.id,
      },
      update: {},
    });

    return created.id;
  });

  await syncManualJobEmbedding(userId, jobId, jobFacts.mustHave);

  const scoreResult = await computeSingleJobMatchScore(profile, jobFacts);

  logger.info("manual_job_created", {
    userId,
    profileId: profile.id,
    jobId,
    hasUrl: Boolean(input.url),
    hasJobFacts: Boolean(input.jobFacts),
    matchScore: scoreResult.matchScore,
  });

  return {
    jobId,
    favorite: true,
    matchScore: scoreResult.matchScore,
    disqualified: scoreResult.disqualified,
    disqualifyReason: scoreResult.disqualifyReason,
  };
}

/**
 * Updates an existing manual `JobListing` owned by the authenticated user
 * (`portalId === "manual"` and `createdByProfileId === profile.id`), refreshes
 * its `mustHave` embedding, and recalculates the Stage-2 match score.
 */
export async function updateManualJob(
  userId: string,
  jobId: string,
  input: ManualJobSaveInput,
): Promise<ManualJobSaveResponse> {
  const profile = await loadProfileScoreContext(userId);
  if (!profile) {
    throw new ManualJobProfileNotFoundError();
  }

  const existing = await prisma.jobListing.findUnique({
    where: { id: jobId },
    select: {
      id: true,
      portalId: true,
      createdByProfileId: true,
    },
  });

  if (!existing) {
    throw new ManualJobNotFoundError();
  }

  if (
    existing.portalId !== "manual" ||
    existing.createdByProfileId !== profile.id
  ) {
    throw new ManualJobForbiddenError();
  }

  const jobFacts: JobFacts = input.jobFacts ?? EMPTY_JOB_FACTS;
  const columns = buildJobListingColumnsFromInput(input, jobFacts);

  await prisma.jobListing.update({
    where: { id: jobId },
    data: columns,
  });

  await syncManualJobEmbedding(userId, jobId, jobFacts.mustHave);

  const scoreResult = await computeSingleJobMatchScore(profile, jobFacts);

  logger.info("manual_job_updated", {
    userId,
    profileId: profile.id,
    jobId,
    matchScore: scoreResult.matchScore,
  });

  return {
    jobId,
    favorite: true,
    matchScore: scoreResult.matchScore,
    disqualified: scoreResult.disqualified,
    disqualifyReason: scoreResult.disqualifyReason,
  };
}
