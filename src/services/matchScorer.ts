import type { JobFacts } from "@/lib/validation/jobFactsSchema";
import type { ProfileFacts } from "@/lib/validation/profileFactsSchema";
import type { UserPreferencesDTO } from "@/types/profile";
import { evaluateSalaryFit, type SalaryFit } from "@/lib/salary/salary";
import {
  MATCH_WEIGHTS,
  type JobSalaryFitDTO,
  type MatchBreakdown,
  type MatchDimensions,
} from "@/types/matching";

/**
 * Pure Stage-2 composite scorer (spectech.md Architecture, Technical Decisions) — no
 * Prisma/fetch/network calls. All I/O for the scoring path lives in `job-query.ts` (Stage-1 SQL)
 * and `jobs/route.ts` (DB reads); this module only combines already-fetched
 * `JobFacts`/`ProfileFacts`/`UserPreferences` into a deterministic 0-100 match score.
 *
 * Mirrors `match-score-architecture.md` §3.5/§3.6's reference implementation exactly (weights,
 * tri-state sub-scores, disqualification rules); the exact `computeSeniorityFit` curve is a
 * documented technical default (spectech.md Clarifications & Assumptions — only the 0.20 weight
 * and its two inputs are pinned, not the curve shape).
 */

const SENIORITY_ORDER: Record<string, number> = {
  junior: 0,
  mid: 1,
  senior: 2,
  lead: 3,
  principal: 4,
};

export interface DisqualificationResult {
  disqualified: boolean;
  reason?: string;
}

/**
 * Hard eliminatories — reserved for explicit, confirmed blockers only (never for merely
 * unstated/omitted job facts, which the tri-state `computePreferencesFit` handles instead).
 */
export function checkDisqualification(
  jobFacts: JobFacts,
  prefs: UserPreferencesDTO,
): DisqualificationResult {
  if (prefs.hasUsWorkAuth === false && jobFacts.requiresUsWorkAuth === true) {
    return {
      disqualified: true,
      reason: "Requires US work authorization, which you do not have",
    };
  }

  if (prefs.onlyWorldwide === true && jobFacts.isWorldwide === false) {
    return {
      disqualified: true,
      reason:
        "Job is explicitly geo-restricted; you require worldwide-eligible roles",
    };
  }

  if (
    jobFacts.employmentType === "contract" &&
    prefs.acceptsContract === false
  ) {
    return {
      disqualified: true,
      reason: "Contract employment type rejected in your preferences",
    };
  }
  if (
    jobFacts.employmentType === "freelance" &&
    prefs.acceptsFreelance === false
  ) {
    return {
      disqualified: true,
      reason: "Freelance employment type rejected in your preferences",
    };
  }

  if (jobFacts.workMode === "onsite" && prefs.acceptsOnsite === false) {
    return {
      disqualified: true,
      reason: "Onsite work mode rejected in your preferences",
    };
  }
  if (jobFacts.workMode === "remote" && prefs.acceptsRemote === false) {
    return {
      disqualified: true,
      reason: "Remote work mode rejected in your preferences",
    };
  }
  if (jobFacts.workMode === "hybrid" && prefs.acceptsHybrid === false) {
    return {
      disqualified: true,
      reason: "Hybrid work mode rejected in your preferences",
    };
  }

  const description =
    `${jobFacts.mustHave.join(" ")} ${jobFacts.niceToHave.join(" ")}`.toLowerCase();
  const matchedKeyword = prefs.excludeKeywords.find((keyword) =>
    description.includes(keyword.toLowerCase()),
  );
  if (matchedKeyword) {
    return {
      disqualified: true,
      reason: `Contains excluded keyword: "${matchedKeyword}"`,
    };
  }

  return { disqualified: false };
}

/**
 * Deterministic ordinal + years-ratio blend comparing the job's required seniority/years
 * against the candidate's own *declared preferences* (`UserPreferences.seniority`/
 * `totalYearsExperience` — not `profileFacts`, per `match-score-architecture.md` §3.5's
 * `computeSeniorityFit(job.jobFacts.seniority, preferences.seniority, ...)` signature).
 * Unstated dimensions on either side fall back to a neutral score rather than penalizing.
 */
export function computeSeniorityFit(
  jobSeniority: JobFacts["seniority"],
  prefSeniority: UserPreferencesDTO["seniority"],
  jobYearsMin: number | null,
  prefYears: number | null,
): number {
  let ordinalScore: number | null = null;
  if (jobSeniority !== null && prefSeniority !== null) {
    const diff = SENIORITY_ORDER[prefSeniority] - SENIORITY_ORDER[jobSeniority];
    if (diff === 0) ordinalScore = 100;
    else if (diff === 1)
      ordinalScore = 90; // one level above target — still a great fit
    else if (diff > 1)
      ordinalScore = 75; // overqualified
    else if (diff === -1)
      ordinalScore = 50; // one level below target — possible stretch
    else ordinalScore = 20; // significantly under the required seniority
  }

  let yearsScore: number | null = null;
  if (jobYearsMin !== null && prefYears !== null) {
    if (jobYearsMin === 0 || prefYears >= jobYearsMin) {
      yearsScore = 100;
    } else {
      const ratio = prefYears / jobYearsMin;
      yearsScore = Math.max(0, Math.round(ratio * 90));
    }
  }

  const scores = [ordinalScore, yearsScore].filter(
    (s): s is number => s !== null,
  );
  if (scores.length === 0) return 70; // both dimensions unstated on at least one side — neutral
  return Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
}

/**
 * Tri-state preference evaluation (Explicit Match=100 / Not Stated=70 / Explicit Conflict=0)
 * across 4 dimensions: worldwide, US work auth, visa/relocation, work mode (decoupled from
 * salary, which is scored independently by `computeSalaryFitScore`). A dimension is only scored
 * when the user has actually expressed a preference for it; if the user has no preferences set
 * at all, returns 100 (nothing to evaluate against).
 */
export function computePreferencesFit(
  jobFacts: JobFacts,
  prefs: UserPreferencesDTO,
): number {
  const subScores: number[] = [];

  if (prefs.onlyWorldwide === true) {
    if (jobFacts.isWorldwide === true) subScores.push(100);
    else if (jobFacts.isWorldwide === null) subScores.push(70);
    else subScores.push(0);
  }

  if (prefs.hasUsWorkAuth === false) {
    if (jobFacts.requiresUsWorkAuth === false) subScores.push(100);
    else if (jobFacts.requiresUsWorkAuth === null) subScores.push(70);
    else subScores.push(0);
  }

  if (prefs.requiresVisaRelocation === true) {
    if (jobFacts.providesRelocationVisa === true) subScores.push(100);
    else if (jobFacts.providesRelocationVisa === null) subScores.push(70);
    else subScores.push(0);
  }

  if (jobFacts.workMode) {
    if (jobFacts.workMode === "remote" && prefs.acceptsRemote !== false) {
      subScores.push(100);
    } else if (
      jobFacts.workMode === "hybrid" &&
      prefs.acceptsHybrid !== false
    ) {
      subScores.push(80);
    } else if (
      jobFacts.workMode === "onsite" &&
      prefs.acceptsOnsite !== false
    ) {
      subScores.push(70);
    } else {
      subScores.push(0);
    }
  } else {
    subScores.push(75); // unstated work mode
  }

  if (subScores.length === 0) return 100; // user has no specific preferences set
  return Math.round(subScores.reduce((a, b) => a + b, 0) / subScores.length);
}

function evaluateJobSalaryFit(
  jobFacts: JobFacts,
  prefs: UserPreferencesDTO,
): SalaryFit {
  return evaluateSalaryFit(
    {
      salaryMin: jobFacts.salaryMin ?? null,
      salaryMax: jobFacts.salaryMax ?? null,
      currency: jobFacts.currency ?? null,
      salaryPeriod: jobFacts.salaryPeriod,
    },
    {
      salaryMin: prefs.salaryMin || null,
      salaryCurrency: prefs.salaryCurrency ?? null,
      salaryPeriod: prefs.salaryPeriod ?? "YEARLY",
      hourlyMin: prefs.hourlyMin || null,
      hourlyCurrency: prefs.hourlyCurrency ?? null,
    },
  );
}

function salaryScoreFromFit(fit: SalaryFit): number {
  if (
    fit.comparable &&
    fit.jobAmount !== undefined &&
    fit.prefAmount !== undefined &&
    fit.jobAmount < fit.prefAmount
  ) {
    return 50;
  }
  return 100;
}

/**
 * Non-penalizing Salary dimension score (APC-54): returns 100 when salary is unstated,
 * non-comparable (missing preference / currency mismatch / blocked inference), or >= preference;
 * returns 50 when comparable and < preference.
 */
export function computeSalaryFitScore(
  jobFacts: JobFacts,
  prefs: UserPreferencesDTO,
  onSalaryFit?: (fit: SalaryFit) => void,
): number {
  const fit = evaluateJobSalaryFit(jobFacts, prefs);
  onSalaryFit?.(fit);
  return salaryScoreFromFit(fit);
}

export interface MatchScoreResult {
  score: number;
  matchedSkills: string[];
  missingSkills: string[];
  niceToHaveMatched: string[];
  niceToHaveMissing: string[];
  softSkillsMatched: string[];
  softSkillsMissing: string[];
  disqualified: boolean;
  disqualifyReason: string | null;
  breakdown: MatchBreakdown;
}

/**
 * Stage-2 composite score for one Stage-1 candidate: weighted sum of must-have max-cosine
 * (0.45), nice-to-have max-cosine (0.15), soft-skills max-cosine (0.15), seniority fit (0.15),
 * conditions & preferences fit (0.05), and salary fit (0.05) — unless `checkDisqualification`
 * short-circuits to a hard 0 (APC-54, `MATCH_WEIGHTS`). Even when disqualified, `breakdown`
 * and skill arrays are populated for UI auditability.
 */
export function computeMatchScore(
  job: {
    jobFacts: JobFacts;
    mustHaveScore: number;
    mustHaveItemScores: Record<string, number>;
    niceToHaveScore: number;
    niceToHaveItemScores: Record<string, number>;
    softSkillsScore: number;
    softSkillsItemScores: Record<string, number>;
  },
  profile: { profileFacts: ProfileFacts },
  preferences: UserPreferencesDTO,
  skillMatchThreshold: number,
  onSalaryFit?: (fit: SalaryFit) => void,
): MatchScoreResult {
  const elimination = checkDisqualification(job.jobFacts, preferences);

  const mustHaveScore = job.mustHaveScore;
  const niceToHaveScore = job.niceToHaveScore;
  const softSkillsScore = job.softSkillsScore;
  const seniorityScore = computeSeniorityFit(
    job.jobFacts.seniority,
    preferences.seniority,
    job.jobFacts.yearsExperienceMin,
    preferences.totalYearsExperience,
  );
  const preferencesScore = computePreferencesFit(job.jobFacts, preferences);
  const salaryFit = evaluateJobSalaryFit(job.jobFacts, preferences);
  const salaryScore = salaryScoreFromFit(salaryFit);

  if (!elimination.disqualified) {
    onSalaryFit?.(salaryFit);
  }

  const skillsText =
    `${job.jobFacts.mustHave.join(" ")} ${job.jobFacts.niceToHave.join(" ")}`.toLowerCase();
  const matchedExcludeKeywords = preferences.excludeKeywords.filter(
    (keyword) => keyword.length > 0 && skillsText.includes(keyword.toLowerCase()),
  );

  const dimensions: MatchDimensions = {
    mustHave: mustHaveScore,
    niceToHave: niceToHaveScore,
    softSkills: softSkillsScore,
    seniority: seniorityScore,
    preferences: preferencesScore,
    salary: salaryScore,
  };

  const salaryFitDTO: JobSalaryFitDTO = {
    comparable: salaryFit.comparable,
    inferred: salaryFit.inferred,
    reason: salaryFit.reason,
    ...(salaryFit.family !== undefined ? { family: salaryFit.family } : {}),
    ...(salaryFit.jobAmount !== undefined
      ? { jobAmount: salaryFit.jobAmount }
      : {}),
    ...(salaryFit.prefAmount !== undefined
      ? { prefAmount: salaryFit.prefAmount }
      : {}),
  };

  const breakdown: MatchBreakdown = {
    weights: MATCH_WEIGHTS,
    dimensions,
    salaryFit: salaryFitDTO,
    matchedExcludeKeywords,
  };

  // FR-17: an item counts as "matched" when its max-cosine similarity (already computed
  // per-item by the caller) reaches the shared FR-13 threshold, and "missing" otherwise —
  // replaces the former case-insensitive exact-string overlap check.
  const matchedSkills = job.jobFacts.mustHave.filter(
    (skill) => (job.mustHaveItemScores[skill] ?? 0) >= skillMatchThreshold,
  );
  const missingSkills = job.jobFacts.mustHave.filter(
    (skill) => (job.mustHaveItemScores[skill] ?? 0) < skillMatchThreshold,
  );
  const niceToHaveMatched = job.jobFacts.niceToHave.filter(
    (skill) => (job.niceToHaveItemScores[skill] ?? 0) >= skillMatchThreshold,
  );
  const niceToHaveMissing = job.jobFacts.niceToHave.filter(
    (skill) => (job.niceToHaveItemScores[skill] ?? 0) < skillMatchThreshold,
  );
  const softSkillsMatched = job.jobFacts.softSkills.filter(
    (skill) => (job.softSkillsItemScores[skill] ?? 0) >= skillMatchThreshold,
  );
  const softSkillsMissing = job.jobFacts.softSkills.filter(
    (skill) => (job.softSkillsItemScores[skill] ?? 0) < skillMatchThreshold,
  );

  if (elimination.disqualified) {
    return {
      score: 0,
      matchedSkills,
      missingSkills,
      niceToHaveMatched,
      niceToHaveMissing,
      softSkillsMatched,
      softSkillsMissing,
      disqualified: true,
      disqualifyReason: elimination.reason ?? null,
      breakdown,
    };
  }

  const score =
    mustHaveScore * MATCH_WEIGHTS.mustHave +
    niceToHaveScore * MATCH_WEIGHTS.niceToHave +
    softSkillsScore * MATCH_WEIGHTS.softSkills +
    seniorityScore * MATCH_WEIGHTS.seniority +
    preferencesScore * MATCH_WEIGHTS.preferences +
    salaryScore * MATCH_WEIGHTS.salary;

  return {
    score: Math.round(score),
    matchedSkills,
    missingSkills,
    niceToHaveMatched,
    niceToHaveMissing,
    softSkillsMatched,
    softSkillsMissing,
    disqualified: false,
    disqualifyReason: null,
    breakdown,
  };
}
