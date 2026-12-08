import type { SalaryFitReason } from "@/lib/salary/salary";

/**
 * Canonical 6-dimension weights for Stage-2 job matching (APC-54).
 * Sum = 1.00 (45% + 15% + 15% + 15% + 5% + 5%).
 */
export const MATCH_WEIGHTS = {
  mustHave: 0.45,
  niceToHave: 0.15,
  softSkills: 0.15,
  seniority: 0.15,
  preferences: 0.05,
  salary: 0.05,
} as const;

export interface MatchDimensions {
  mustHave: number; // 0-100
  niceToHave: number; // 0-100 (100 when job.niceToHave is empty)
  softSkills: number; // 0-100 (100 when job.softSkills is empty)
  seniority: number; // 0-100
  preferences: number; // 0-100 (decoupled from salary)
  salary: number; // 100 (unstated/non-comparable/>= pref) or 50 (< pref)
}

export interface JobSalaryFitDTO {
  comparable: boolean;
  inferred: boolean;
  reason: SalaryFitReason;
  family?: "HOURLY" | "ANNUAL";
  jobAmount?: number; // normalized (yearly for ANNUAL, hourly for HOURLY)
  prefAmount?: number; // normalized (yearly for ANNUAL, hourly for HOURLY)
}

export interface MatchBreakdown {
  weights: typeof MATCH_WEIGHTS;
  dimensions: MatchDimensions;
  salaryFit: JobSalaryFitDTO;
  matchedExcludeKeywords: string[];
}
