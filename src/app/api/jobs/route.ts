import { NextResponse } from "next/server";
import { auth } from "@/lib/auth/auth";
import { prisma } from "@/lib/db/prisma";
import { getJobsWithSimilarity, STAGE1_POOL_SIZE } from "@/lib/db/job-query";
import { computeMatchScore } from "@/services/matchScorer";
import {
  fetchSkillVectors,
  scoreMaxCosine,
  getMatchDisplayThreshold,
} from "@/services/skillVectorLookupService";
import { SkillKind, type JobOrigin } from "@prisma/client";
import type { ProfileFacts } from "@/lib/validation/profileFactsSchema";
import type { JobFacts } from "@/lib/validation/jobFactsSchema";
import type { UserPreferencesDTO } from "@/types/profile";
import type { MatchBreakdown } from "@/types/matching";
import { logger } from "@/lib/logging/logger";
import { parseDays } from "@/lib/jobs/parse-days";
import { compareScoredJobs } from "@/lib/jobs/ordering";
import { toPreferencePeriod, type SalaryFit } from "@/lib/salary/salary";
import { JobVisibilitySchema } from "@/lib/validation/applicationSchemas";

// Stage-1 SQL prefilter pool size (STAGE1_POOL_SIZE, imported from job-query) is intentionally
// decoupled from the client's requested page size (FR-12, spectech.md Architecture "Two-stage
// ranking" Technical Decision).

// Same all-null default shape as GET /api/profile/preferences (spectech.md Clarifications &
// Assumptions) — used whenever the user never saved preferences, so Stage 2 still runs with
// "no preferences set" semantics (computePreferencesFit/checkDisqualification treat every
// dimension as unset, i.e. non-blocking).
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

interface ScoredJob {
  id: string;
  portalId: string;
  externalJobId: string;
  origin: JobOrigin;
  sourcePortalName: string | null;
  title: string;
  company: string;
  location: string[];
  url: string | null;
  postedAt: Date | null;
  createdAt: Date;
  classificationStatus: string;
  classificationError: string | null;
  isFullDescriptionFetched: boolean;
  fullDescription: string | null;
  jobFacts: JobFacts | null;
  matchScore: number | null;
  matchedSkills: string[];
  missingSkills: string[];
  niceToHaveMatched: string[];
  niceToHaveMissing: string[];
  softSkillsMatched: string[];
  softSkillsMissing: string[];
  disqualified: boolean;
  disqualifyReason: string | null;
  matchBreakdown: MatchBreakdown | null;
  candidatePreferences: UserPreferencesDTO;
}

export async function GET(request: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const userId = session.user.id;

    // Parse query params
    const { searchParams } = new URL(request.url);
    const daysVal = searchParams.get("days");
    const limitVal = searchParams.get("limit");
    const minMatchVal = searchParams.get("minMatch");
    const visibilityVal = searchParams.get("visibility");

    const parsedVisibility = JobVisibilitySchema.safeParse(
      visibilityVal ?? undefined,
    );
    if (!parsedVisibility.success) {
      const details = parsedVisibility.error.issues.map((err) => ({
        field: err.path.join(".") || "visibility",
        message: err.message,
      }));
      return NextResponse.json(
        { error: "Validation failed", details },
        { status: 400 },
      );
    }
    const visibility = parsedVisibility.data;

    const days = parseDays(daysVal);
    const rawLimit = limitVal ? parseInt(limitVal, 10) : 50;
    // Clamp to [1, 100] regardless of requested value — out-of-range values are clamped, not
    // rejected, so no new error path is introduced for existing callers (REM-12, spectech.md
    // API Contracts). A non-numeric `limit` query param (e.g. `?limit=abc`) parses to NaN, which
    // must fall back to the default before clamping — Math.min/Math.max never resolve a NaN
    // input to a finite value, so an unguarded NaN would otherwise reach the slice below.
    const safeRawLimit = Number.isFinite(rawLimit) ? rawLimit : 50;
    const limit = Math.min(100, Math.max(1, safeRawLimit));
    const minMatch = minMatchVal ? parseFloat(minMatchVal) : null;

    // Load profile id/embedding/profileFacts in one raw query — embedding is an Unsupported
    // pgvector type Prisma's standard selectors omit; profileFacts is fetched alongside it so
    // Stage 2 needs no second profile round-trip.
    const profileResult = await prisma.$queryRaw<
      Array<{
        id: string;
        embeddingText: string | null;
        profileFacts: ProfileFacts | null;
      }>
    >`
      SELECT id, embedding::text as "embeddingText", "profileFacts"
      FROM "UserProfile" WHERE "userId" = ${userId} LIMIT 1
    `;
    const profileRow = profileResult[0] ?? null;

    let profileEmbedding: number[] | null = null;
    if (profileRow?.embeddingText) {
      try {
        profileEmbedding = JSON.parse(profileRow.embeddingText);
      } catch (err) {
        logger.error("Failed to parse user profile embedding vector from DB", {
          err,
        });
      }
    }

    // Stage 1 (SQL prefilter): fixed pool size, independent of the client's requested `limit`.
    const stage1Jobs = await getJobsWithSimilarity(
      profileEmbedding,
      days,
      STAGE1_POOL_SIZE,
      profileRow?.id ?? null,
      visibility,
    );

    let preferences: UserPreferencesDTO = DEFAULT_PREFERENCES;
    if (profileRow) {
      const prefsRow = await prisma.userPreferences.findUnique({
        where: { profileId: profileRow.id },
      });
      if (prefsRow) {
        preferences = {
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
              profileId: profileRow.id,
              salaryPeriod: original,
            }),
          ),
          hourlyMin: prefsRow.hourlyMin,
          hourlyCurrency: prefsRow.hourlyCurrency,
          excludeKeywords: prefsRow.excludeKeywords,
        };
      }
    }

    // Stage 2 (Node.js composite scorer): only runs when the profile has both an embedding and
    // extracted profileFacts — FR-17: no embedding means matchScore stays null for every job and
    // the client falls back to its existing "Sync Profile" badge state.
    const canScore =
      profileEmbedding !== null && profileRow?.profileFacts != null;
    const profileFacts = profileRow?.profileFacts ?? null;

    // Batch-fetch the Stage-1 pool's distinct mustHave/niceToHave/softSkills/profile-skill
    // vocabulary in ONE query per kind (spectech.md Technical Decisions), same call-site pattern
    // already used for `mustHaveSimilarity` — per-job max-cosine scoring below then runs in-memory
    // (no I/O) via `scoreMaxCosine`, never one query per job. HARD and SOFT skills are fetched
    // separately (kind-partitioned reads, mirroring the write path — 015 rework, FR-03 isolation)
    // so a skill string canonicalized under one kind can never be silently reused for the other.
    let hardSkillVectors = new Map<string, number[]>();
    let softSkillVectors = new Map<string, number[]>();
    let skillMatchThreshold = 83; // Default skill match threshold (scoring + classification); overwritten below
    if (canScore && profileFacts) {
      skillMatchThreshold = await getMatchDisplayThreshold();
      const distinctHardSkillTargets = new Set<string>(profileFacts.skills);
      const distinctSoftSkillTargets = new Set<string>(profileFacts.softSkills);
      for (const job of stage1Jobs) {
        if (job.jobFacts) {
          for (const skill of job.jobFacts.mustHave) {
            distinctHardSkillTargets.add(skill);
          }
          for (const skill of job.jobFacts.niceToHave) {
            distinctHardSkillTargets.add(skill);
          }
          for (const skill of job.jobFacts.softSkills) {
            distinctSoftSkillTargets.add(skill);
          }
        }
      }
      [hardSkillVectors, softSkillVectors] = await Promise.all([
        fetchSkillVectors(Array.from(distinctHardSkillTargets), SkillKind.HARD),
        fetchSkillVectors(Array.from(distinctSoftSkillTargets), SkillKind.SOFT),
      ]);
    }

    // Aggregated salary-comparison diagnostics (APC-44, Q8): one counter per SalaryFitReason.
    // "Evaluated" means a job that reached salary evaluation in computeMatchScore; jobs
    // disqualified early by the elimination rules never reach it and are intentionally not
    // counted, so the counters sum to the number of scored (non-disqualified) jobs.
    const salaryCounters = {
      compared: 0,
      inferred: 0,
      inferenceBlocked: 0,
      currencyMismatch: 0,
      noPreference: 0,
      noJobAmount: 0,
      salaryScore100: 0,
      salaryScore50: 0,
    };
    const collectSalaryFit = (fit: SalaryFit): void => {
      switch (fit.reason) {
        case "COMPARED":
          salaryCounters.compared++;
          break;
        case "COMPARED_INFERRED":
          salaryCounters.inferred++;
          break;
        case "INFERENCE_BLOCKED":
          salaryCounters.inferenceBlocked++;
          break;
        case "CURRENCY_MISMATCH":
          salaryCounters.currencyMismatch++;
          break;
        case "NO_PREFERENCE":
          salaryCounters.noPreference++;
          break;
        case "NO_JOB_AMOUNT":
          salaryCounters.noJobAmount++;
          break;
      }
    };

    // Aggregated PII-free skill-match scoring diagnostics (APC-50): counts only non-disqualified
    // scored jobs (consistent with `salaryCounters`).
    const skillScoringCounters = {
      scoredJobs: 0,
      penalizedMustHave: 0,
      penalizedNiceToHave: 0,
      penalizedSoftSkills: 0,
    };

    let scoredJobs: ScoredJob[] = stage1Jobs.map((job) => {
      if (canScore && job.jobFacts && job.mustHaveSimilarity !== null) {
        const mustHave = scoreMaxCosine(
          job.jobFacts.mustHave,
          (profileFacts as ProfileFacts).skills,
          hardSkillVectors,
          skillMatchThreshold,
        );
        const niceToHave = scoreMaxCosine(
          job.jobFacts.niceToHave,
          (profileFacts as ProfileFacts).skills,
          hardSkillVectors,
          skillMatchThreshold,
        );
        const softSkills = scoreMaxCosine(
          job.jobFacts.softSkills,
          (profileFacts as ProfileFacts).softSkills,
          softSkillVectors,
          skillMatchThreshold,
        );
        const result = computeMatchScore(
          {
            jobFacts: job.jobFacts,
            mustHaveScore: mustHave.score,
            mustHaveItemScores: mustHave.itemScores,
            niceToHaveScore: niceToHave.score,
            niceToHaveItemScores: niceToHave.itemScores,
            softSkillsScore: softSkills.score,
            softSkillsItemScores: softSkills.itemScores,
          },
          { profileFacts: profileFacts as ProfileFacts },
          preferences,
          skillMatchThreshold,
          collectSalaryFit,
        );
        if (!result.disqualified) {
          skillScoringCounters.scoredJobs++;
          skillScoringCounters.penalizedMustHave += result.missingSkills.length;
          skillScoringCounters.penalizedNiceToHave +=
            result.niceToHaveMissing.length;
          skillScoringCounters.penalizedSoftSkills +=
            result.softSkillsMissing.length;
          if (result.breakdown.dimensions.salary === 50) {
            salaryCounters.salaryScore50++;
          } else {
            salaryCounters.salaryScore100++;
          }
        }
        return {
          ...job,
          matchScore: result.score,
          matchedSkills: result.matchedSkills,
          missingSkills: result.missingSkills,
          niceToHaveMatched: result.niceToHaveMatched,
          niceToHaveMissing: result.niceToHaveMissing,
          softSkillsMatched: result.softSkillsMatched,
          softSkillsMissing: result.softSkillsMissing,
          disqualified: result.disqualified,
          disqualifyReason: result.disqualifyReason,
          matchBreakdown: result.breakdown,
          candidatePreferences: preferences,
        };
      }

      // Not yet classified (no jobFacts) or profile isn't scoreable — no composite score,
      // never disqualified (there's nothing to disqualify against).
      return {
        ...job,
        matchScore: null,
        matchedSkills: [],
        missingSkills: [],
        niceToHaveMatched: [],
        niceToHaveMissing: [],
        softSkillsMatched: [],
        softSkillsMissing: [],
        disqualified: false,
        disqualifyReason: null,
        matchBreakdown: null,
        candidatePreferences: preferences,
      };
    });

    logger.debug("Salary comparison summary", { ...salaryCounters });
    logger.debug("Skill match scoring summary", {
      threshold: skillMatchThreshold,
      ...skillScoringCounters,
    });

    // Sort: disqualified last, composite score DESC (null last), then newer effective date
    // first, then id for determinism (spectech D-8).
    scoredJobs.sort(compareScoredJobs);

    // Apply minMatch filter on the FINAL composite score, then slice to the client's requested/
    // clamped limit (1-100, unchanged) — the same minMatch/limit contract as before, now
    // operating on Stage 2's composite score instead of Stage 1's raw similarity.
    if (minMatch !== null && !isNaN(minMatch)) {
      scoredJobs = scoredJobs.filter(
        (job) => job.matchScore === null || job.matchScore >= minMatch,
      );
    }
    scoredJobs = scoredJobs.slice(0, limit);

    // One additional batched JobFavorite lookup (not per-row) merged into the ranked-jobs
    // response — two total queries for the whole page load, not one per job (US-7, FR-17).
    let favoritedJobIds = new Set<string>();
    if (profileRow && scoredJobs.length > 0) {
      const favorites = await prisma.jobFavorite.findMany({
        where: {
          profileId: profileRow.id,
          jobListingId: { in: scoredJobs.map((job) => job.id) },
        },
        select: { jobListingId: true },
      });
      favoritedJobIds = new Set(favorites.map((f) => f.jobListingId));
    }

    const response = scoredJobs.map((job) => ({
      id: job.id,
      portalId: job.portalId,
      externalJobId: job.externalJobId,
      origin: job.origin,
      sourcePortalName: job.sourcePortalName,
      title: job.title,
      company: job.company,
      location: job.location,
      url: job.url,
      postedAt: job.postedAt,
      createdAt: job.createdAt,
      classificationStatus: job.classificationStatus,
      classificationError: job.classificationError
        ? "Job classification failed. Please try again later."
        : null,
      isFullDescriptionFetched: job.isFullDescriptionFetched,
      fullDescription: job.fullDescription,
      matchScore: job.matchScore,
      matchedSkills: job.matchedSkills,
      missingSkills: job.missingSkills,
      niceToHaveMatched: job.niceToHaveMatched,
      niceToHaveMissing: job.niceToHaveMissing,
      softSkillsMatched: job.softSkillsMatched,
      softSkillsMissing: job.softSkillsMissing,
      disqualified: job.disqualified,
      disqualifyReason: job.disqualifyReason,
      matchBreakdown: job.matchBreakdown,
      candidatePreferences: job.candidatePreferences,
      favorite: favoritedJobIds.has(job.id),
      hidden: visibility === "hidden",
      jobFacts: job.jobFacts
        ? {
            niceToHave: job.jobFacts.niceToHave,
            softSkills: job.jobFacts.softSkills,
            seniority: job.jobFacts.seniority,
            yearsExperienceMin: job.jobFacts.yearsExperienceMin,
            workMode: job.jobFacts.workMode,
            isWorldwide: job.jobFacts.isWorldwide,
            requiresUsWorkAuth: job.jobFacts.requiresUsWorkAuth,
            providesRelocationVisa: job.jobFacts.providesRelocationVisa,
            employmentType: job.jobFacts.employmentType,
            salaryMin: job.jobFacts.salaryMin,
            salaryMax: job.jobFacts.salaryMax,
            // Tri-state passthrough: key omitted (legacy) vs null (unknown) vs stated value.
            ...("salaryPeriod" in job.jobFacts
              ? { salaryPeriod: job.jobFacts.salaryPeriod }
              : {}),
            currency: job.jobFacts.currency,
          }
        : null,
    }));

    return NextResponse.json(response);
  } catch (error) {
    logger.error("Error fetching ranked jobs", { error });
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
