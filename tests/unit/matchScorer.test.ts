import {
  checkDisqualification,
  computeSeniorityFit,
  computePreferencesFit,
  computeSalaryFitScore,
  computeMatchScore,
} from "@/services/matchScorer";
import { MATCH_WEIGHTS } from "@/types/matching";
import type { JobFacts } from "@/lib/validation/jobFactsSchema";
import type { ProfileFacts } from "@/lib/validation/profileFactsSchema";
import type { UserPreferencesDTO } from "@/types/profile";
import type { SalaryFit } from "@/lib/salary/salary";

// Default FR-13 threshold used across fixtures unless a test overrides it.
const DEFAULT_THRESHOLD = 60;

/** Builds a flat item-score map (0-100) for every skill in `skills`, all set to `score`. Tests
 * that need per-skill differentiation build the map inline instead. */
function itemScores(skills: string[], score: number): Record<string, number> {
  return Object.fromEntries(skills.map((s) => [s, score]));
}

// --- Fixture factories -------------------------------------------------------------------

function makeJobFacts(overrides: Partial<JobFacts> = {}): JobFacts {
  return {
    mustHave: ["React", "TypeScript"],
    niceToHave: ["GraphQL"],
    softSkills: [],
    seniority: "mid",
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
    ...overrides,
  };
}

function makeProfileFacts(overrides: Partial<ProfileFacts> = {}): ProfileFacts {
  return {
    skills: ["React", "TypeScript"],
    softSkills: [],
    seniority: "mid",
    totalYearsExperience: 4,
    domains: [],
    ...overrides,
  };
}

function makePrefs(
  overrides: Partial<UserPreferencesDTO> = {},
): UserPreferencesDTO {
  return {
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
    ...overrides,
  };
}

// --- checkDisqualification ----------------------------------------------------------------

describe("checkDisqualification", () => {
  it("disqualifies when the user lacks US work auth and the job explicitly requires it", () => {
    const result = checkDisqualification(
      makeJobFacts({ requiresUsWorkAuth: true }),
      makePrefs({ hasUsWorkAuth: false }),
    );
    expect(result.disqualified).toBe(true);
    expect(result.reason).toMatch(/US work authorization/);
  });

  it("does NOT disqualify when US work auth is merely unstated (tri-state, not eliminatory)", () => {
    const result = checkDisqualification(
      makeJobFacts({ requiresUsWorkAuth: null }),
      makePrefs({ hasUsWorkAuth: false }),
    );
    expect(result.disqualified).toBe(false);
  });

  it("disqualifies when the user requires worldwide-only and the job is explicitly geo-restricted", () => {
    const result = checkDisqualification(
      makeJobFacts({ isWorldwide: false }),
      makePrefs({ onlyWorldwide: true }),
    );
    expect(result.disqualified).toBe(true);
    expect(result.reason).toMatch(/geo-restricted/);
  });

  it("does NOT disqualify when worldwide status is merely unstated", () => {
    const result = checkDisqualification(
      makeJobFacts({ isWorldwide: null }),
      makePrefs({ onlyWorldwide: true }),
    );
    expect(result.disqualified).toBe(false);
  });

  it("disqualifies contract jobs when the user rejects contract roles", () => {
    const result = checkDisqualification(
      makeJobFacts({ employmentType: "contract" }),
      makePrefs({ acceptsContract: false }),
    );
    expect(result.disqualified).toBe(true);
    expect(result.reason).toMatch(/Contract/);
  });

  it("disqualifies freelance jobs when the user rejects freelance roles", () => {
    const result = checkDisqualification(
      makeJobFacts({ employmentType: "freelance" }),
      makePrefs({ acceptsFreelance: false }),
    );
    expect(result.disqualified).toBe(true);
    expect(result.reason).toMatch(/Freelance/);
  });

  it("disqualifies onsite jobs when the user rejects onsite work", () => {
    const result = checkDisqualification(
      makeJobFacts({ workMode: "onsite" }),
      makePrefs({ acceptsOnsite: false }),
    );
    expect(result.disqualified).toBe(true);
    expect(result.reason).toMatch(/Onsite/);
  });

  it("disqualifies remote jobs when the user rejects remote work", () => {
    const result = checkDisqualification(
      makeJobFacts({ workMode: "remote" }),
      makePrefs({ acceptsRemote: false }),
    );
    expect(result.disqualified).toBe(true);
    expect(result.reason).toMatch(/Remote/);
  });

  it("disqualifies hybrid jobs when the user rejects hybrid work", () => {
    const result = checkDisqualification(
      makeJobFacts({ workMode: "hybrid" }),
      makePrefs({ acceptsHybrid: false }),
    );
    expect(result.disqualified).toBe(true);
    expect(result.reason).toMatch(/Hybrid/);
  });

  it("disqualifies when an excluded keyword appears in mustHave/niceToHave (case-insensitive)", () => {
    const result = checkDisqualification(
      makeJobFacts({ mustHave: ["Java", "COBOL"], niceToHave: [] }),
      makePrefs({ excludeKeywords: ["cobol"] }),
    );
    expect(result.disqualified).toBe(true);
    expect(result.reason).toMatch(/COBOL/i);
  });

  it("does not disqualify a job with no conflicts at all", () => {
    const result = checkDisqualification(makeJobFacts(), makePrefs());
    expect(result.disqualified).toBe(false);
    expect(result.reason).toBeUndefined();
  });
});

// --- computePreferencesFit (tri-state × 4 dimensions, decoupled from salary) ---------------

describe("computePreferencesFit", () => {
  // worldwide/US-work-auth/visa are *optional* dimensions — only scored when the user has
  // actually expressed that preference. work-mode is an *always-active* dimension (it
  // contributes a neutral 75 even when unstated). Salary is scored independently by
  // `computeSalaryFitScore`.
  function isolatedJobFacts(overrides: Partial<JobFacts> = {}): JobFacts {
    return makeJobFacts({ workMode: null, salaryMin: null, ...overrides });
  }
  function isolatedPrefs(
    overrides: Partial<UserPreferencesDTO> = {},
  ): UserPreferencesDTO {
    return makePrefs({ salaryMin: null, ...overrides });
  }

  describe("worldwide dimension (tri-state, isolated)", () => {
    it("explicit match scores higher than unstated, which scores higher than explicit conflict", () => {
      const match = computePreferencesFit(
        isolatedJobFacts({ isWorldwide: true }),
        isolatedPrefs({ onlyWorldwide: true }),
      );
      const unstated = computePreferencesFit(
        isolatedJobFacts({ isWorldwide: null }),
        isolatedPrefs({ onlyWorldwide: true }),
      );
      const conflict = computePreferencesFit(
        isolatedJobFacts({ isWorldwide: false }),
        isolatedPrefs({ onlyWorldwide: true }),
      );
      expect(match).toBeGreaterThan(unstated);
      expect(unstated).toBeGreaterThan(conflict);
      expect(conflict).toBe(38); // round((0 + 75) / 2)
      expect(unstated).toBe(73); // round((70 + 75) / 2)
      expect(match).toBe(88); // round((100 + 75) / 2)
    });
  });

  describe("US work-auth dimension (tri-state, isolated)", () => {
    it("explicit match scores higher than unstated, which scores higher than explicit conflict", () => {
      const match = computePreferencesFit(
        isolatedJobFacts({ requiresUsWorkAuth: false }),
        isolatedPrefs({ hasUsWorkAuth: false }),
      );
      const unstated = computePreferencesFit(
        isolatedJobFacts({ requiresUsWorkAuth: null }),
        isolatedPrefs({ hasUsWorkAuth: false }),
      );
      const conflict = computePreferencesFit(
        isolatedJobFacts({ requiresUsWorkAuth: true }),
        isolatedPrefs({ hasUsWorkAuth: false }),
      );
      expect(match).toBeGreaterThan(unstated);
      expect(unstated).toBeGreaterThan(conflict);
      expect(conflict).toBe(38);
      expect(unstated).toBe(73);
      expect(match).toBe(88);
    });
  });

  describe("visa/relocation dimension (tri-state, isolated)", () => {
    it("explicit match scores higher than unstated, which scores higher than explicit conflict", () => {
      const match = computePreferencesFit(
        isolatedJobFacts({ providesRelocationVisa: true }),
        isolatedPrefs({ requiresVisaRelocation: true }),
      );
      const unstated = computePreferencesFit(
        isolatedJobFacts({ providesRelocationVisa: null }),
        isolatedPrefs({ requiresVisaRelocation: true }),
      );
      const conflict = computePreferencesFit(
        isolatedJobFacts({ providesRelocationVisa: false }),
        isolatedPrefs({ requiresVisaRelocation: true }),
      );
      expect(match).toBeGreaterThan(unstated);
      expect(unstated).toBeGreaterThan(conflict);
      expect(conflict).toBe(38);
      expect(unstated).toBe(73);
      expect(match).toBe(88);
    });
  });

  // work-mode is the only always-active dimension in computePreferencesFit (decoupled from salary).
  describe("work-mode dimension (always active)", () => {
    it("scores 100 for remote when accepted", () => {
      const score = computePreferencesFit(
        makeJobFacts({ workMode: "remote", salaryMin: null }),
        makePrefs({ acceptsRemote: true, salaryMin: null }),
      );
      expect(score).toBe(100);
    });
    it("scores 80 for hybrid when accepted", () => {
      const score = computePreferencesFit(
        makeJobFacts({ workMode: "hybrid", salaryMin: null }),
        makePrefs({ acceptsHybrid: true, salaryMin: null }),
      );
      expect(score).toBe(80);
    });
    it("scores 70 for onsite when accepted", () => {
      const score = computePreferencesFit(
        makeJobFacts({ workMode: "onsite", salaryMin: null }),
        makePrefs({ acceptsOnsite: true, salaryMin: null }),
      );
      expect(score).toBe(70);
    });
    it("scores 75 when work-mode is unstated", () => {
      const score = computePreferencesFit(
        makeJobFacts({ workMode: null, salaryMin: null }),
        makePrefs({ salaryMin: null }),
      );
      expect(score).toBe(75);
    });
    it("scores 0 when the job's work mode is explicitly rejected", () => {
      const score = computePreferencesFit(
        makeJobFacts({ workMode: "onsite", salaryMin: null }),
        makePrefs({ acceptsOnsite: false, salaryMin: null }),
      );
      expect(score).toBe(0);
    });
  });

  it("is unaffected by salary differences (salary is decoupled into computeSalaryFitScore)", () => {
    const lowSalary = computePreferencesFit(
      makeJobFacts({ workMode: "remote", salaryMin: 10_000, currency: "USD" }),
      makePrefs({ acceptsRemote: true, salaryMin: 200_000, salaryCurrency: "USD" }),
    );
    const noSalary = computePreferencesFit(
      makeJobFacts({ workMode: "remote", salaryMin: null }),
      makePrefs({ acceptsRemote: true, salaryMin: 200_000, salaryCurrency: "USD" }),
    );
    expect(lowSalary).toBe(100);
    expect(noSalary).toBe(100);
  });

  it("returns a fully neutral 75 when the user has no preferences set at all", () => {
    const score = computePreferencesFit(
      makeJobFacts({ workMode: null, salaryMin: null }),
      makePrefs(),
    );
    expect(score).toBe(75);
  });
});

// --- computeSalaryFitScore (APC-54 non-penalizing 100/50 rule + APC-44 period/currency) ---

describe("computeSalaryFitScore", () => {
  const run = (
    job: Partial<JobFacts>,
    prefs: Partial<UserPreferencesDTO>,
  ) => {
    const fits: SalaryFit[] = [];
    const score = computeSalaryFitScore(
      makeJobFacts({ workMode: null, ...job }),
      makePrefs(prefs),
      (f) => fits.push(f),
    );
    return { score, fits };
  };

  it("scores 100 when job salaryMin meets/exceeds the user's minimum", () => {
    const r = run(
      { salaryMin: 120_000, currency: "USD" },
      { salaryMin: 100_000, salaryCurrency: "USD" },
    );
    expect(r.score).toBe(100);
    expect(r.fits[0].reason).toBe("COMPARED");
  });

  it("scores 100 (non-penalizing) when salary is unstated on either side", () => {
    const noJob = run(
      { salaryMin: null, salaryMax: null },
      { salaryMin: 100_000, salaryCurrency: "USD" },
    );
    expect(noJob.score).toBe(100);
    expect(noJob.fits[0].reason).toBe("NO_JOB_AMOUNT");

    const noPref = run(
      { salaryMin: 120_000, currency: "USD" },
      { salaryMin: null, salaryCurrency: null },
    );
    expect(noPref.score).toBe(100);
    expect(noPref.fits[0].reason).toBe("NO_PREFERENCE");
  });

  it("scores 50 when comparable job salary is below the user's minimum", () => {
    const r = run(
      { salaryMin: 50_000, currency: "USD" },
      { salaryMin: 100_000, salaryCurrency: "USD" },
    );
    expect(r.score).toBe(50);
    expect(r.fits[0].reason).toBe("COMPARED");
  });

  it("compares hourly job vs hourly preference (AC-4)", () => {
    const hit = run(
      { salaryMin: 60, salaryPeriod: "HOURLY", currency: "USD" },
      { hourlyMin: 50, hourlyCurrency: "USD" },
    );
    expect(hit.score).toBe(100);
    expect(hit.fits[0].reason).toBe("COMPARED");

    const miss = run(
      { salaryMin: 25, salaryPeriod: "HOURLY", currency: "USD" },
      { hourlyMin: 50, hourlyCurrency: "USD" },
    );
    expect(miss.score).toBe(50);
    expect(miss.fits[0].reason).toBe("COMPARED");
  });

  it("scores 100 for hourly job with only an annual preference (NO_PREFERENCE)", () => {
    const r = run(
      { salaryMin: 60, salaryPeriod: "HOURLY", currency: "USD" },
      { salaryMin: 100_000, salaryCurrency: "USD" },
    );
    expect(r.score).toBe(100);
    expect(r.fits[0].reason).toBe("NO_PREFERENCE");
  });

  it("scores 100 for yearly/monthly job with only an hourly preference (NO_PREFERENCE)", () => {
    for (const salaryPeriod of ["YEARLY", "MONTHLY"] as const) {
      const r = run(
        { salaryMin: 5000, salaryPeriod, currency: "USD" },
        { hourlyMin: 50, hourlyCurrency: "USD" },
      );
      expect(r.score).toBe(100);
      expect(r.fits[0].reason).toBe("NO_PREFERENCE");
    }
  });

  it("converts monthly job vs yearly preference", () => {
    expect(
      run(
        { salaryMin: 5000, salaryPeriod: "MONTHLY", currency: "USD" },
        { salaryMin: 50_000, salaryCurrency: "USD" },
      ).score,
    ).toBe(100); // 60,000 >= 50,000
    expect(
      run(
        { salaryMin: 3000, salaryPeriod: "MONTHLY", currency: "USD" },
        { salaryMin: 72_000, salaryCurrency: "USD" },
      ).score,
    ).toBe(50); // 36,000 < 72,000
  });

  it("converts yearly job vs monthly preference", () => {
    expect(
      run(
        { salaryMin: 60_000, salaryPeriod: "YEARLY", currency: "USD" },
        { salaryMin: 4000, salaryPeriod: "MONTHLY", salaryCurrency: "USD" },
      ).score,
    ).toBe(100); // 60,000 >= 48,000
    expect(
      run(
        { salaryMin: 24_000, salaryPeriod: "YEARLY", currency: "USD" },
        { salaryMin: 4000, salaryPeriod: "MONTHLY", salaryCurrency: "USD" },
      ).score,
    ).toBe(50); // 24,000 < 48,000
  });

  it("compares with an inferred period when salaryPeriod is null", () => {
    const yearly = run(
      { salaryMin: 120_000, salaryPeriod: null, currency: "USD" },
      { salaryMin: 100_000, salaryCurrency: "USD" },
    );
    expect(yearly.score).toBe(100);
    expect(yearly.fits[0]).toMatchObject({ reason: "COMPARED_INFERRED", inferred: true });

    const monthly = run(
      { salaryMin: 6000, salaryPeriod: null, currency: "USD" },
      { salaryMin: 60_000, salaryCurrency: "USD" },
    );
    expect(monthly.score).toBe(100); // inferred MONTHLY -> 72,000 >= 60,000
    expect(monthly.fits[0].reason).toBe("COMPARED_INFERRED");

    const hourly = run(
      { salaryMin: 40, salaryPeriod: null, currency: "USD" },
      { hourlyMin: 50, hourlyCurrency: "USD" },
    );
    expect(hourly.score).toBe(50); // 40 < 50
    expect(hourly.fits[0].reason).toBe("COMPARED_INFERRED");
  });

  it("scores 100 and blocks inference when currency does not match (INFERENCE_BLOCKED)", () => {
    const r = run(
      { salaryMin: 120_000, salaryPeriod: null, currency: null },
      { salaryMin: 100_000, salaryCurrency: "USD" },
    );
    expect(r.score).toBe(100);
    expect(r.fits[0].reason).toBe("INFERENCE_BLOCKED");
  });

  it("lets a stated period win over magnitude", () => {
    const yearly = run(
      { salaryMin: 40, salaryPeriod: "YEARLY", currency: "USD" },
      { salaryMin: 100_000, salaryCurrency: "USD" },
    );
    expect(yearly.fits[0]).toMatchObject({ family: "ANNUAL", inferred: false });
    expect(yearly.score).toBe(50);

    const monthly = run(
      { salaryMin: 30_000, salaryPeriod: "MONTHLY", currency: "USD" },
      { salaryMin: 100_000, salaryCurrency: "USD" },
    );
    expect(monthly.fits[0]).toMatchObject({ jobAmount: 360_000, inferred: false });
    expect(monthly.score).toBe(100);

    const hourly = run(
      { salaryMin: 100_000, salaryPeriod: "HOURLY", currency: "USD" },
      { hourlyMin: 50, hourlyCurrency: "USD" },
    );
    expect(hourly.fits[0].family).toBe("HOURLY");
    expect(hourly.score).toBe(100);
  });

  it("scores 100 on currency mismatch or missing currency (CURRENCY_MISMATCH)", () => {
    const mismatch = run(
      { salaryMin: 120_000, currency: "EUR" },
      { salaryMin: 100_000, salaryCurrency: "USD" },
    );
    expect(mismatch.score).toBe(100);
    expect(mismatch.fits[0].reason).toBe("CURRENCY_MISMATCH");

    const jobMissing = run(
      { salaryMin: 120_000, currency: null },
      { salaryMin: 100_000, salaryCurrency: "USD" },
    );
    expect(jobMissing.score).toBe(100);
    expect(jobMissing.fits[0].reason).toBe("CURRENCY_MISMATCH");

    const prefMissing = run(
      { salaryMin: 120_000, currency: "USD" },
      { salaryMin: 100_000, salaryCurrency: null },
    );
    expect(prefMissing.score).toBe(100);
    expect(prefMissing.fits[0].reason).toBe("CURRENCY_MISMATCH");
  });

  it("treats a falsy preference amount as unset", () => {
    const r = run(
      { salaryMin: 120_000, currency: "USD" },
      { salaryMin: 0, salaryCurrency: "USD" },
    );
    expect(r.score).toBe(100);
    expect(r.fits[0].reason).toBe("NO_PREFERENCE");
  });

  it("precedence: unset preference + inferred period reports NO_PREFERENCE, not INFERENCE_BLOCKED", () => {
    const r = run(
      { salaryMin: 120_000, salaryPeriod: null, currency: null },
      { salaryMin: null, salaryCurrency: null },
    );
    expect(r.fits[0].reason).toBe("NO_PREFERENCE");
  });

  it("precedence: inferred period + currency problem is INFERENCE_BLOCKED; stated/legacy is CURRENCY_MISMATCH", () => {
    const prefs = { salaryMin: 100_000, salaryCurrency: "USD" };
    expect(
      run({ salaryMin: 120_000, salaryPeriod: null, currency: "EUR" }, prefs).fits[0].reason,
    ).toBe("INFERENCE_BLOCKED");
    expect(
      run({ salaryMin: 120_000, salaryPeriod: "YEARLY", currency: "EUR" }, prefs).fits[0].reason,
    ).toBe("CURRENCY_MISMATCH");
    expect(run({ salaryMin: 120_000, currency: "EUR" }, prefs).fits[0].reason).toBe(
      "CURRENCY_MISMATCH",
    );
  });
});

// --- computeSeniorityFit --------------------------------------------------------------------

describe("computeSeniorityFit", () => {
  it("scores 100 when candidate seniority matches the job's required seniority exactly", () => {
    expect(computeSeniorityFit("mid", "mid", null, null)).toBe(100);
  });

  it("scores 90 when candidate is one level above the required seniority", () => {
    expect(computeSeniorityFit("mid", "senior", null, null)).toBe(90);
  });

  it("scores 75 when candidate is significantly overqualified (2+ levels above)", () => {
    expect(computeSeniorityFit("junior", "principal", null, null)).toBe(75);
  });

  it("scores 50 when candidate is one level below the required seniority", () => {
    expect(computeSeniorityFit("senior", "mid", null, null)).toBe(50);
  });

  it("scores 20 when candidate is significantly underqualified (2+ levels below)", () => {
    expect(computeSeniorityFit("principal", "junior", null, null)).toBe(20);
  });

  it("scores 100 on years when candidate meets/exceeds the job's minimum years", () => {
    expect(computeSeniorityFit(null, null, 3, 5)).toBe(100);
  });

  it("scores 100 on years when the job's minimum years is 0", () => {
    expect(computeSeniorityFit(null, null, 0, 0)).toBe(100);
  });

  it("scores a partial ratio-based value when candidate years fall short", () => {
    // ratio = 2/4 = 0.5 * 90 = 45
    expect(computeSeniorityFit(null, null, 4, 2)).toBe(45);
  });

  it("blends ordinal and years sub-scores when both dimensions are stated", () => {
    // ordinal exact match = 100, years exceeds = 100 -> average 100
    expect(computeSeniorityFit("mid", "mid", 2, 5)).toBe(100);
  });

  it("returns a neutral 70 when both seniority and years are unstated on at least one side", () => {
    expect(computeSeniorityFit(null, null, null, null)).toBe(70);
  });
});

// --- computeMatchScore (end-to-end weighting + matched/missing) ------------------------------

describe("computeMatchScore", () => {
  it("short-circuits to a 0 score when disqualified while populating breakdown and skills for auditability", () => {
    const result = computeMatchScore(
      {
        jobFacts: makeJobFacts({
          mustHave: ["React", "TypeScript"],
          niceToHave: ["GraphQL"],
          softSkills: [],
          requiresUsWorkAuth: true,
        }),
        mustHaveScore: 95,
        mustHaveItemScores: { React: 100, TypeScript: 90 },
        niceToHaveScore: 100,
        niceToHaveItemScores: { GraphQL: 100 },
        softSkillsScore: 100,
        softSkillsItemScores: {},
      },
      { profileFacts: makeProfileFacts() },
      makePrefs({ hasUsWorkAuth: false }),
      DEFAULT_THRESHOLD,
    );
    expect(result.score).toBe(0);
    expect(result.disqualified).toBe(true);
    expect(result.disqualifyReason).toMatch(/US work authorization/);
    expect(result.matchedSkills).toEqual(["React", "TypeScript"]);
    expect(result.niceToHaveMatched).toEqual(["GraphQL"]);
    expect(result.breakdown.weights).toEqual(MATCH_WEIGHTS);
    expect(result.breakdown.dimensions.mustHave).toBe(95);
    expect(result.breakdown.dimensions.niceToHave).toBe(100);
    expect(result.breakdown.dimensions.softSkills).toBe(100);
    expect(result.breakdown.dimensions.salary).toBe(100);
    expect(result.breakdown.salaryFit.reason).toBe("NO_JOB_AMOUNT");
    expect(result.breakdown.matchedExcludeKeywords).toEqual([]);
  });

  it("populates matchedExcludeKeywords in breakdown when disqualified by excluded keyword", () => {
    const result = computeMatchScore(
      {
        jobFacts: makeJobFacts({
          mustHave: ["Java", "COBOL"],
          niceToHave: ["Delphi"],
        }),
        mustHaveScore: 50,
        mustHaveItemScores: { Java: 100, COBOL: 0 },
        niceToHaveScore: 0,
        niceToHaveItemScores: { Delphi: 0 },
        softSkillsScore: 100,
        softSkillsItemScores: {},
      },
      { profileFacts: makeProfileFacts() },
      makePrefs({ excludeKeywords: ["cobol", "delphi", "php"] }),
      DEFAULT_THRESHOLD,
    );
    expect(result.score).toBe(0);
    expect(result.disqualified).toBe(true);
    expect(result.breakdown.matchedExcludeKeywords).toEqual(["cobol", "delphi"]);
  });

  it("computes the 6-dimension weighted sum (0.45/0.15/0.15/0.15/0.05/0.05) when not disqualified", () => {
    // mustHaveScore=100 (0.45), niceToHaveScore=100 (0.15), softSkillsScore=100 (0.15),
    // seniority exact match, unstated years -> 100 (0.15), work-mode unstated -> 75 (0.05),
    // salary unstated -> 100 (0.05)
    const result = computeMatchScore(
      {
        jobFacts: makeJobFacts({
          mustHave: ["React"],
          niceToHave: ["GraphQL"],
          softSkills: ["Communication"],
          seniority: "mid",
          yearsExperienceMin: null,
          workMode: null,
        }),
        mustHaveScore: 100,
        mustHaveItemScores: itemScores(["React"], 100),
        niceToHaveScore: 100,
        niceToHaveItemScores: itemScores(["GraphQL"], 100),
        softSkillsScore: 100,
        softSkillsItemScores: itemScores(["Communication"], 100),
      },
      {
        profileFacts: makeProfileFacts({
          skills: ["React", "GraphQL"],
          softSkills: ["Communication"],
        }),
      },
      makePrefs({ seniority: "mid" }),
      DEFAULT_THRESHOLD,
    );

    // 100*0.45 + 100*0.15 + 100*0.15 + 100*0.15 + 75*0.05 + 100*0.05 = 98.75 -> 99
    expect(result.score).toBe(99);
    expect(result.disqualified).toBe(false);
    expect(result.matchedSkills).toEqual(["React"]);
    expect(result.missingSkills).toEqual([]);
    expect(result.niceToHaveMatched).toEqual(["GraphQL"]);
    expect(result.breakdown).toEqual({
      weights: MATCH_WEIGHTS,
      dimensions: {
        mustHave: 100,
        niceToHave: 100,
        softSkills: 100,
        seniority: 100,
        preferences: 75,
        salary: 100,
      },
      salaryFit: {
        comparable: false,
        inferred: false,
        reason: "NO_JOB_AMOUNT",
      },
      matchedExcludeKeywords: [],
    });
  });

  it("softSkillsScore is computed (not fixed at 0/100) and participates with weight 0.15 (T017)", () => {
    const base = {
      jobFacts: makeJobFacts({
        mustHave: ["React"],
        niceToHave: ["GraphQL"],
        softSkills: ["Communication"],
        seniority: "mid" as const,
        yearsExperienceMin: null,
        workMode: null,
      }),
      mustHaveScore: 100,
      mustHaveItemScores: itemScores(["React"], 100),
      niceToHaveScore: 100,
      niceToHaveItemScores: itemScores(["GraphQL"], 100),
    };
    const profile = {
      profileFacts: makeProfileFacts({
        skills: ["React", "GraphQL"],
        softSkills: ["Communication"],
      }),
    };
    const prefs = makePrefs({ seniority: "mid" });

    const low = computeMatchScore(
      {
        ...base,
        softSkillsScore: 20,
        softSkillsItemScores: itemScores(["Communication"], 20),
      },
      profile,
      prefs,
      DEFAULT_THRESHOLD,
    );
    const high = computeMatchScore(
      {
        ...base,
        softSkillsScore: 90,
        softSkillsItemScores: itemScores(["Communication"], 90),
      },
      profile,
      prefs,
      DEFAULT_THRESHOLD,
    );

    // softSkillsScore is not a fixed 0/100 contributor — varying it alone moves the composite.
    expect(high.score).toBeGreaterThan(low.score);
    // Weight is exactly 0.15: a delta of 70 in softSkillsScore should move the composite by
    // round(70 * 0.15) = 10.5 -> the two rounded composite scores differ by ~10-11 points.
    expect(high.score - low.score).toBeGreaterThanOrEqual(10);
    expect(high.score - low.score).toBeLessThanOrEqual(11);
  });

  it("computes matchedSkills/missingSkills using the FR-13/FR-17 shared threshold, not string-exact overlap", () => {
    const result = computeMatchScore(
      {
        jobFacts: makeJobFacts({
          mustHave: ["React", "TypeScript", "Node.js"],
          niceToHave: [],
        }),
        mustHaveScore: 50,
        mustHaveItemScores: {
          React: 100,
          TypeScript: 100,
          "Node.js": 30, // below the 60 threshold -> missing
        },
        niceToHaveScore: 100,
        niceToHaveItemScores: {},
        softSkillsScore: 100,
        softSkillsItemScores: {},
      },
      { profileFacts: makeProfileFacts({ skills: ["React", "TypeScript"] }) },
      makePrefs(),
      DEFAULT_THRESHOLD,
    );

    expect(result.matchedSkills.sort()).toEqual(["React", "TypeScript"].sort());
    expect(result.missingSkills).toEqual(["Node.js"]);
  });

  it("AC-5: an alias-resolved pair below 100 but at/above the threshold counts as matched, not missing (partial credit)", () => {
    // "kubernetes" profile vs "K8s" mustHave — different strings, same canonical vector once
    // resolved by skillCanonicalizationService, so their max-cosine similarity is high (e.g. 92)
    // even though the strings never matched exactly under the old computeOverlap.
    const result = computeMatchScore(
      {
        jobFacts: makeJobFacts({ mustHave: ["K8s"], niceToHave: [] }),
        mustHaveScore: 92,
        mustHaveItemScores: { K8s: 92 },
        niceToHaveScore: 100,
        niceToHaveItemScores: {},
        softSkillsScore: 100,
        softSkillsItemScores: {},
      },
      { profileFacts: makeProfileFacts({ skills: ["kubernetes"] }) },
      makePrefs(),
      DEFAULT_THRESHOLD,
    );

    expect(result.matchedSkills).toEqual(["K8s"]);
    expect(result.missingSkills).toEqual([]);
  });

  it("classifies an item exactly at the threshold as matched (>=, not >)", () => {
    const result = computeMatchScore(
      {
        jobFacts: makeJobFacts({ mustHave: ["Rust"], niceToHave: [] }),
        mustHaveScore: 60,
        mustHaveItemScores: { Rust: 60 },
        niceToHaveScore: 100,
        niceToHaveItemScores: {},
        softSkillsScore: 100,
        softSkillsItemScores: {},
      },
      { profileFacts: makeProfileFacts({ skills: [] }) },
      makePrefs(),
      DEFAULT_THRESHOLD,
    );

    expect(result.matchedSkills).toEqual(["Rust"]);
  });

  it("classifies an item one point below the threshold as missing", () => {
    const result = computeMatchScore(
      {
        jobFacts: makeJobFacts({ mustHave: ["Rust"], niceToHave: [] }),
        mustHaveScore: 59,
        mustHaveItemScores: { Rust: 59 },
        niceToHaveScore: 100,
        niceToHaveItemScores: {},
        softSkillsScore: 100,
        softSkillsItemScores: {},
      },
      { profileFacts: makeProfileFacts({ skills: [] }) },
      makePrefs(),
      DEFAULT_THRESHOLD,
    );

    expect(result.missingSkills).toEqual(["Rust"]);
  });

  it("APC-54: 6-dimension weights (0.45/0.15/0.15/0.15/0.05/0.05) sum to 1.00", () => {
    const weights = Object.values(MATCH_WEIGHTS);
    const sum = weights.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1.0, 10);

    const allHundred = computeMatchScore(
      {
        jobFacts: makeJobFacts({
          mustHave: ["React"],
          niceToHave: ["GraphQL"],
          softSkills: ["Communication"],
          seniority: "mid",
          yearsExperienceMin: null,
          workMode: null,
        }),
        mustHaveScore: 100,
        mustHaveItemScores: itemScores(["React"], 100),
        niceToHaveScore: 100,
        niceToHaveItemScores: itemScores(["GraphQL"], 100),
        softSkillsScore: 100,
        softSkillsItemScores: itemScores(["Communication"], 100),
      },
      {
        profileFacts: makeProfileFacts({
          skills: ["React", "GraphQL"],
          softSkills: ["Communication"],
        }),
      },
      makePrefs({ seniority: "mid" }),
      DEFAULT_THRESHOLD,
    );
    // 100*(0.45+0.15+0.15+0.15) + 75*0.05 + 100*0.05 = 90 + 3.75 + 5 = 98.75 -> 99
    expect(allHundred.score).toBe(99);
  });

  it("APC-54: checkDisqualification and preferencesScore (Tri-State) remain consistent without salary coupling", () => {
    const disqualification = checkDisqualification(
      makeJobFacts({ requiresUsWorkAuth: true }),
      makePrefs({ hasUsWorkAuth: false }),
    );
    expect(disqualification).toEqual({
      disqualified: true,
      reason: "Requires US work authorization, which you do not have",
    });

    expect(
      computePreferencesFit(
        makeJobFacts({ isWorldwide: true, workMode: null, salaryMin: null }),
        makePrefs({ onlyWorldwide: true, salaryMin: null }),
      ),
    ).toBe(88);
    expect(
      computePreferencesFit(
        makeJobFacts({ isWorldwide: null, workMode: null, salaryMin: null }),
        makePrefs({ onlyWorldwide: true, salaryMin: null }),
      ),
    ).toBe(73);
    expect(
      computePreferencesFit(
        makeJobFacts({ isWorldwide: false, workMode: null, salaryMin: null }),
        makePrefs({ onlyWorldwide: true, salaryMin: null }),
      ),
    ).toBe(38);
  });

  it("APC-50: classifies niceToHave items at threshold as niceToHaveMatched and threshold - 1 as niceToHaveMissing", () => {
    const threshold = 83;
    const result = computeMatchScore(
      {
        jobFacts: makeJobFacts({
          mustHave: [],
          niceToHave: ["GraphQL", "Docker", "Terraform"],
          softSkills: [],
        }),
        mustHaveScore: 100,
        mustHaveItemScores: {},
        niceToHaveScore: 28,
        niceToHaveItemScores: {
          GraphQL: threshold, // exact boundary -> matched (>=)
          Docker: threshold - 1, // one point below -> missing (<)
          // Terraform omitted -> defaults to 0 -> missing
        },
        softSkillsScore: 100,
        softSkillsItemScores: {},
      },
      { profileFacts: makeProfileFacts({ skills: [] }) },
      makePrefs(),
      threshold,
    );

    expect(result.niceToHaveMatched).toEqual(["GraphQL"]);
    expect(result.niceToHaveMissing).toEqual(["Docker", "Terraform"]);
  });

  it("APC-50: classifies softSkills items at threshold as softSkillsMatched and threshold - 1 as softSkillsMissing", () => {
    const threshold = 83;
    const result = computeMatchScore(
      {
        jobFacts: makeJobFacts({
          mustHave: [],
          niceToHave: [],
          softSkills: ["Communication", "Leadership", "Mentorship"],
        }),
        mustHaveScore: 100,
        mustHaveItemScores: {},
        niceToHaveScore: 100,
        niceToHaveItemScores: {},
        softSkillsScore: 28,
        softSkillsItemScores: {
          Communication: threshold, // exact boundary -> matched (>=)
          Leadership: threshold - 1, // one point below -> missing (<)
          // Mentorship omitted -> defaults to 0 -> missing
        },
      },
      { profileFacts: makeProfileFacts({ softSkills: [] }) },
      makePrefs(),
      threshold,
    );

    expect(result.softSkillsMatched).toEqual(["Communication"]);
    expect(result.softSkillsMissing).toEqual(["Leadership", "Mentorship"]);
  });

  it("APC-50: preserves 6-dimension composite weights with threshold-penalized skill sub-scores", () => {
    const threshold = 83;
    // mustHaveScore=50, niceToHaveScore=0, softSkillsScore=45, seniority=100,
    // preferences=100 (remote accepted), salary=100 (unstated)
    const result = computeMatchScore(
      {
        jobFacts: makeJobFacts({
          mustHave: ["React", "Go"],
          niceToHave: ["GraphQL"],
          softSkills: ["Communication", "Leadership"],
          seniority: "mid",
          yearsExperienceMin: null,
          workMode: "remote",
          salaryMin: null,
        }),
        mustHaveScore: 50,
        mustHaveItemScores: { React: 100, Go: 71 },
        niceToHaveScore: 0,
        niceToHaveItemScores: { GraphQL: threshold - 1 },
        softSkillsScore: 45,
        softSkillsItemScores: { Communication: 90, Leadership: 70 },
      },
      {
        profileFacts: makeProfileFacts({
          skills: ["React"],
          softSkills: ["Communication"],
        }),
      },
      makePrefs({ seniority: "mid", acceptsRemote: true }),
      threshold,
    );

    // 50*0.45 + 0*0.15 + 45*0.15 + 100*0.15 + 100*0.05 + 100*0.05 = 22.5 + 0 + 6.75 + 15 + 5 + 5 = 54.25 -> 54
    expect(result.score).toBe(54);
    expect(result.disqualified).toBe(false);
    expect(result.matchedSkills).toEqual(["React"]);
    expect(result.missingSkills).toEqual(["Go"]);
    expect(result.niceToHaveMatched).toEqual([]);
    expect(result.niceToHaveMissing).toEqual(["GraphQL"]);
    expect(result.softSkillsMatched).toEqual(["Communication"]);
    expect(result.softSkillsMissing).toEqual(["Leadership"]);
  });

  it("APC-50: keeps disqualification, seniority fit, preferences fit, and salary fit invariant across skillMatchThreshold values", () => {
    const thresholds = [0, 83, 100];

    // Disqualification short-circuit remains identical regardless of skillMatchThreshold
    for (const threshold of thresholds) {
      const disqualified = computeMatchScore(
        {
          jobFacts: makeJobFacts({
            requiresUsWorkAuth: true,
            mustHave: ["React"],
            niceToHave: ["GraphQL"],
            softSkills: ["Communication"],
          }),
          mustHaveScore: 100,
          mustHaveItemScores: { React: 100 },
          niceToHaveScore: 100,
          niceToHaveItemScores: { GraphQL: 100 },
          softSkillsScore: 100,
          softSkillsItemScores: { Communication: 100 },
        },
        { profileFacts: makeProfileFacts() },
        makePrefs({ hasUsWorkAuth: false }),
        threshold,
      );
      expect(disqualified.score).toBe(0);
      expect(disqualified.disqualified).toBe(true);
      expect(disqualified.disqualifyReason).toBe(
        "Requires US work authorization, which you do not have",
      );
      expect(disqualified.breakdown.dimensions.mustHave).toBe(100);
    }

    // Non-skill components (seniority 0.15 + preferences 0.05 + salary 0.05) remain invariant across thresholds
    const jobFacts = makeJobFacts({
      mustHave: [],
      niceToHave: [],
      softSkills: [],
      seniority: "senior",
      yearsExperienceMin: 4,
      isWorldwide: true,
      workMode: "hybrid",
      salaryMin: 120_000,
      currency: "USD",
    });
    const prefs = makePrefs({
      seniority: "mid",
      totalYearsExperience: 2,
      onlyWorldwide: true,
      acceptsHybrid: true,
      salaryMin: 100_000,
      salaryCurrency: "USD",
    });

    // Seniority: ordinal(-1)=50, years(2/4 * 90)=45 -> round((50+45)/2) = 48
    expect(computeSeniorityFit("senior", "mid", 4, 2)).toBe(48);
    // Preferences: worldwide(100), hybrid(80) -> round((100+80)/2) = 90
    expect(computePreferencesFit(jobFacts, prefs)).toBe(90);
    // Salary: 120,000 >= 100,000 -> 100
    expect(computeSalaryFitScore(jobFacts, prefs)).toBe(100);

    // With all skill sub-scores at 0, composite = 48*0.15 + 90*0.05 + 100*0.05 = 7.2 + 4.5 + 5 = 16.7 -> 17
    for (const threshold of thresholds) {
      const result = computeMatchScore(
        {
          jobFacts,
          mustHaveScore: 0,
          mustHaveItemScores: {},
          niceToHaveScore: 0,
          niceToHaveItemScores: {},
          softSkillsScore: 0,
          softSkillsItemScores: {},
        },
        { profileFacts: makeProfileFacts() },
        prefs,
        threshold,
      );
      expect(result.disqualified).toBe(false);
      expect(result.score).toBe(17);
      expect(result.breakdown.dimensions.salary).toBe(100);
    }
  });

  it("APC-54: scores salary at 50 when below preference and 100 when empty niceToHave/softSkills", () => {
    const result = computeMatchScore(
      {
        jobFacts: makeJobFacts({
          mustHave: ["React"],
          niceToHave: [],
          softSkills: [],
          seniority: "mid",
          yearsExperienceMin: 3,
          workMode: "remote",
          salaryMin: 70_000,
          currency: "USD",
        }),
        mustHaveScore: 100,
        mustHaveItemScores: { React: 100 },
        niceToHaveScore: 100,
        niceToHaveItemScores: {},
        softSkillsScore: 100,
        softSkillsItemScores: {},
      },
      { profileFacts: makeProfileFacts({ skills: ["React"] }) },
      makePrefs({
        seniority: "mid",
        totalYearsExperience: 4,
        acceptsRemote: true,
        salaryMin: 100_000,
        salaryCurrency: "USD",
      }),
      DEFAULT_THRESHOLD,
    );

    // 100*0.45 + 100*0.15 + 100*0.15 + 100*0.15 + 100*0.05 + 50*0.05 = 97.5 -> 98
    expect(result.score).toBe(98);
    expect(result.breakdown.dimensions).toEqual({
      mustHave: 100,
      niceToHave: 100,
      softSkills: 100,
      seniority: 100,
      preferences: 100,
      salary: 50,
    });
    expect(result.breakdown.salaryFit).toEqual({
      comparable: true,
      inferred: false,
      reason: "COMPARED",
      family: "ANNUAL",
      jobAmount: 70_000,
      prefAmount: 100_000,
    });
  });
});

// --- SC-01: 100-fixture matrix, ≥60 percentage-point score spread ---------------------------

describe("computeMatchScore fixture matrix (SC-01, ≥60pp score spread)", () => {
  const SENIORITIES = ["junior", "mid", "senior", "lead", "principal"] as const;
  const WORK_MODES = ["remote", "hybrid", "onsite"] as const;

  it("produces at least a 60 percentage-point spread across 100 varied fixtures", () => {
    const scores: number[] = [];

    for (let i = 0; i < 100; i++) {
      const seniority = SENIORITIES[i % SENIORITIES.length];
      const candidateSeniority =
        SENIORITIES[(i + Math.floor(i / 5)) % SENIORITIES.length];
      const workMode = WORK_MODES[i % WORK_MODES.length];
      // Max-cosine score spans the full 0-100 range across the fixture set.
      const mustHaveScore = (i * 97) % 101;
      // Alternate profile skill coverage between none, partial, and full.
      const jobMustHave = ["React", "TypeScript", "Node.js"];
      const profileSkills =
        i % 3 === 0
          ? []
          : i % 3 === 1
            ? ["React"]
            : ["React", "TypeScript", "Node.js"];
      // "GraphQL" is never in profileSkills — mirrors the old computeOverlap-based variability
      // (0 when niceToHave=["GraphQL"], 100/empty-target-convention when niceToHave=[]).
      const jobNiceToHave = i % 2 === 0 ? ["GraphQL"] : [];
      const niceToHaveScore = jobNiceToHave.length === 0 ? 100 : 0;

      const result = computeMatchScore(
        {
          jobFacts: makeJobFacts({
            mustHave: jobMustHave,
            niceToHave: jobNiceToHave,
            seniority,
            yearsExperienceMin: i % 4,
            workMode,
            employmentType: "permanent",
          }),
          mustHaveScore,
          mustHaveItemScores: itemScores(jobMustHave, mustHaveScore),
          niceToHaveScore,
          niceToHaveItemScores: itemScores(jobNiceToHave, niceToHaveScore),
          softSkillsScore: 100,
          softSkillsItemScores: {},
        },
        {
          profileFacts: makeProfileFacts({
            skills: profileSkills,
            seniority: "mid",
            totalYearsExperience: i % 6,
          }),
        },
        makePrefs({
          seniority: candidateSeniority,
          totalYearsExperience: i % 6,
          acceptsRemote: true,
          acceptsHybrid: true,
          acceptsOnsite: true,
        }),
        DEFAULT_THRESHOLD,
      );

      scores.push(result.score);
    }

    expect(scores).toHaveLength(100);
    const max = Math.max(...scores);
    const min = Math.min(...scores);
    expect(max - min).toBeGreaterThanOrEqual(60);
  });
});
