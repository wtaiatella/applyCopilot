"use client";

import React from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Divider, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import {
  Ban,
  CheckCircle2,
  Lightbulb,
  ListChecks,
  SlidersHorizontal,
} from "lucide-react";
import { formatMoney, formatSalary } from "@/lib/salary/format";
import type { MatchBreakdown } from "@/types/matching";
import type { UserPreferencesDTO } from "@/types/profile";
import type { JobFactsSummary } from "./JobList";

const { Title } = Typography;

const SENIORITY_ORDER: Record<string, number> = {
  junior: 0,
  mid: 1,
  senior: 2,
  lead: 3,
  principal: 4,
};

interface ComparisonRow {
  key: string;
  criterion: string;
  jobValue: React.ReactNode;
  prefValue: React.ReactNode;
  evaluation: React.ReactNode;
}

const COMPARISON_COLUMNS: ColumnsType<ComparisonRow> = [
  {
    title: "Criterion",
    dataIndex: "criterion",
    key: "criterion",
    width: "24%",
    render: (value: string) => (
      <span className="text-xs font-medium text-zinc-200">{value}</span>
    ),
  },
  {
    title: "Job Listing",
    dataIndex: "jobValue",
    key: "jobValue",
    width: "25%",
    render: (value: React.ReactNode) => (
      <span className="text-xs text-zinc-300">{value}</span>
    ),
  },
  {
    title: "Candidate Preference",
    dataIndex: "prefValue",
    key: "prefValue",
    width: "25%",
    render: (value: React.ReactNode) => (
      <span className="text-xs text-zinc-300">{value}</span>
    ),
  },
  {
    title: "Evaluation / Impact",
    dataIndex: "evaluation",
    key: "evaluation",
    width: "26%",
    render: (value: React.ReactNode) => (
      <span className="text-xs text-zinc-300">{value}</span>
    ),
  },
];

function formatBoolean(value: boolean | null | undefined): string {
  if (value === null || value === undefined) return "Not specified";
  return value ? "Yes" : "No";
}

function formatTriStatePref(
  value: boolean | null | undefined,
  trueLabel = "Required",
  falseLabel = "Not required",
): string {
  if (value === true) return trueLabel;
  if (value === false) return falseLabel;
  return "Indifferent";
}

function getScoreBadgeClass(score: number): string {
  if (score >= 80) {
    return "bg-emerald-950/50 border-emerald-800/60 text-emerald-300";
  }
  if (score >= 50) {
    return "bg-amber-950/50 border-amber-800/60 text-amber-300";
  }
  return "bg-rose-950/50 border-rose-800/60 text-rose-300";
}

function DimensionHeader({
  title,
  score,
  weight,
  action,
}: {
  title: string;
  score: number;
  weight: number;
  action?: React.ReactNode;
}) {
  const weightPct = Math.round(weight * 100);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
      <div className="flex items-center gap-2">
        <span className="text-xs font-bold uppercase tracking-wider text-zinc-200">
          {title}
        </span>
        <span className="text-[11px] font-medium text-zinc-400">
          ({weightPct}% weight)
        </span>
        <Tag
          className={`m-0 border text-xs font-semibold ${getScoreBadgeClass(score)}`}
        >
          {score}%
        </Tag>
      </div>
      {action}
    </div>
  );
}

function evaluateSeniorityLevel(
  jobSeniority: string | null,
  prefSeniority: string | null,
): string {
  if (!jobSeniority || !prefSeniority) return "Neutral (unstated)";
  const jobOrd = SENIORITY_ORDER[jobSeniority];
  const prefOrd = SENIORITY_ORDER[prefSeniority];
  if (jobOrd === undefined || prefOrd === undefined) return "Neutral";
  const diff = prefOrd - jobOrd;
  if (diff === 0) return "Exact match (100%)";
  if (diff === 1) return "Above target (90%)";
  if (diff > 1) return "Overqualified (75%)";
  if (diff === -1) return "Stretch (50%)";
  return "Below target (20%)";
}

function evaluateYearsExperience(
  jobYearsMin: number | null,
  prefYears: number | null,
): string {
  if (jobYearsMin === null || prefYears === null) return "Neutral (unstated)";
  if (jobYearsMin === 0 || prefYears >= jobYearsMin) {
    return "Meets requirement (100%)";
  }
  const pct = Math.max(0, Math.round((prefYears / jobYearsMin) * 90));
  return `Below requirement (${pct}%)`;
}

function formatWorkModePreference(
  workMode: string | null,
  prefs: UserPreferencesDTO | null | undefined,
): string {
  if (!prefs) return "Indifferent";
  if (workMode === "remote") {
    return formatTriStatePref(prefs.acceptsRemote, "Accepted", "Rejected");
  }
  if (workMode === "hybrid") {
    return formatTriStatePref(prefs.acceptsHybrid, "Accepted", "Rejected");
  }
  if (workMode === "onsite") {
    return formatTriStatePref(prefs.acceptsOnsite, "Accepted", "Rejected");
  }
  const rejected: string[] = [];
  if (prefs.acceptsRemote === false) rejected.push("No remote");
  if (prefs.acceptsHybrid === false) rejected.push("No hybrid");
  if (prefs.acceptsOnsite === false) rejected.push("No onsite");
  return rejected.length > 0 ? rejected.join(", ") : "Indifferent";
}

function evaluateWorkMode(
  workMode: string | null,
  prefs: UserPreferencesDTO | null | undefined,
): string {
  if (!workMode) return "Not specified (75%)";
  if (workMode === "remote") {
    return prefs?.acceptsRemote === false ? "Disqualified" : "Match (100%)";
  }
  if (workMode === "hybrid") {
    return prefs?.acceptsHybrid === false ? "Disqualified" : "Accepted (80%)";
  }
  if (workMode === "onsite") {
    return prefs?.acceptsOnsite === false ? "Disqualified" : "Accepted (70%)";
  }
  return "Neutral";
}

function formatEmploymentTypePreference(
  employmentType: string | null,
  prefs: UserPreferencesDTO | null | undefined,
): string {
  if (!prefs) return "All accepted";
  if (employmentType === "contract") {
    return formatTriStatePref(prefs.acceptsContract, "Accepted", "Rejected");
  }
  if (employmentType === "freelance") {
    return formatTriStatePref(prefs.acceptsFreelance, "Accepted", "Rejected");
  }
  const rejected: string[] = [];
  if (prefs.acceptsContract === false) rejected.push("No contract");
  if (prefs.acceptsFreelance === false) rejected.push("No freelance");
  return rejected.length > 0 ? rejected.join(", ") : "All accepted";
}

function evaluateEmploymentType(
  employmentType: string | null,
  prefs: UserPreferencesDTO | null | undefined,
): string {
  if (
    (employmentType === "contract" && prefs?.acceptsContract === false) ||
    (employmentType === "freelance" && prefs?.acceptsFreelance === false)
  ) {
    return "Disqualified";
  }
  return "Allowed (disqualification-only)";
}

function formatCandidateSalaryPreference(
  prefs: UserPreferencesDTO | null | undefined,
  family?: "HOURLY" | "ANNUAL",
): string {
  if (!prefs) return "Not set";

  const hasSalariedPref =
    typeof prefs.salaryMin === "number" &&
    prefs.salaryMin > 0 &&
    Boolean(prefs.salaryCurrency);
  const hasHourlyPref =
    typeof prefs.hourlyMin === "number" &&
    prefs.hourlyMin > 0 &&
    Boolean(prefs.hourlyCurrency);

  const salariedText = hasSalariedPref
    ? `${formatMoney(prefs.salaryMin!, prefs.salaryCurrency, "full")}${prefs.salaryPeriod === "MONTHLY" ? "/mo" : "/yr"}`
    : null;
  const hourlyText = hasHourlyPref
    ? `${formatMoney(prefs.hourlyMin!, prefs.hourlyCurrency, "full")}/hr`
    : null;

  if (family === "HOURLY") return hourlyText ?? "Not set";
  if (family === "ANNUAL") return salariedText ?? "Not set";

  if (salariedText && hourlyText) return `${salariedText} · ${hourlyText}`;
  return salariedText ?? hourlyText ?? "Not set";
}

export interface MatchComparisonCardProps {
  job: {
    matchedSkills?: string[];
    missingSkills?: string[];
    niceToHaveMatched?: string[];
    niceToHaveMissing?: string[];
    softSkillsMatched?: string[];
    softSkillsMissing?: string[];
    disqualified?: boolean;
    disqualifyReason?: string | null;
    jobFacts: JobFactsSummary;
    matchBreakdown: MatchBreakdown;
  };
  candidatePreferences?: UserPreferencesDTO | null;
}

export default function MatchComparisonCard({
  job,
  candidatePreferences,
}: MatchComparisonCardProps) {
  const router = useRouter();
  const { jobFacts, matchBreakdown } = job;
  const { weights, dimensions, salaryFit, matchedExcludeKeywords } =
    matchBreakdown;

  const seniorityRows: ComparisonRow[] = [
    {
      key: "seniority-level",
      criterion: "Seniority Level",
      jobValue: jobFacts.seniority ?? "Not specified",
      prefValue: candidatePreferences?.seniority ?? "Not set",
      evaluation: evaluateSeniorityLevel(
        jobFacts.seniority,
        candidatePreferences?.seniority ?? null,
      ),
    },
    {
      key: "years-experience",
      criterion: "Min. Years of Experience",
      jobValue:
        jobFacts.yearsExperienceMin !== null &&
        jobFacts.yearsExperienceMin !== undefined
          ? `${jobFacts.yearsExperienceMin} yrs`
          : "Not specified",
      prefValue:
        candidatePreferences?.totalYearsExperience !== null &&
        candidatePreferences?.totalYearsExperience !== undefined
          ? `${candidatePreferences.totalYearsExperience} yrs`
          : "Not set",
      evaluation: evaluateYearsExperience(
        jobFacts.yearsExperienceMin,
        candidatePreferences?.totalYearsExperience ?? null,
      ),
    },
  ];

  const conditionRows: ComparisonRow[] = [
    {
      key: "work-mode",
      criterion: "Work Mode",
      jobValue: jobFacts.workMode ?? "Not specified",
      prefValue: formatWorkModePreference(
        jobFacts.workMode,
        candidatePreferences,
      ),
      evaluation: evaluateWorkMode(jobFacts.workMode, candidatePreferences),
    },
    {
      key: "worldwide",
      criterion: "Worldwide Eligibility",
      jobValue: formatBoolean(jobFacts.isWorldwide),
      prefValue: formatTriStatePref(candidatePreferences?.onlyWorldwide),
      evaluation:
        candidatePreferences?.onlyWorldwide === true
          ? jobFacts.isWorldwide === true
            ? "Match (100%)"
            : jobFacts.isWorldwide === false
              ? "Disqualified"
              : "Not stated (70%)"
          : "Not evaluated (indifferent)",
    },
    {
      key: "us-work-auth",
      criterion: "US Work Authorization",
      jobValue:
        jobFacts.requiresUsWorkAuth === true
          ? "Required"
          : jobFacts.requiresUsWorkAuth === false
            ? "Not required"
            : "Not specified",
      prefValue: formatTriStatePref(
        candidatePreferences?.hasUsWorkAuth,
        "Authorized",
        "Not authorized",
      ),
      evaluation:
        candidatePreferences?.hasUsWorkAuth === false
          ? jobFacts.requiresUsWorkAuth === true
            ? "Disqualified"
            : jobFacts.requiresUsWorkAuth === false
              ? "Match (100%)"
              : "Not stated (70%)"
          : "Not evaluated (no blocker)",
    },
    {
      key: "visa-relocation",
      criterion: "Visa / Relocation Support",
      jobValue: formatBoolean(jobFacts.providesRelocationVisa),
      prefValue: formatTriStatePref(
        candidatePreferences?.requiresVisaRelocation,
      ),
      evaluation:
        candidatePreferences?.requiresVisaRelocation === true
          ? jobFacts.providesRelocationVisa === true
            ? "Match (100%)"
            : jobFacts.providesRelocationVisa === false
              ? "Conflict (0%)"
              : "Not stated (70%)"
          : "Not evaluated (indifferent)",
    },
    {
      key: "employment-type",
      criterion: "Employment Type",
      jobValue: jobFacts.employmentType ?? "Not specified",
      prefValue: formatEmploymentTypePreference(
        jobFacts.employmentType,
        candidatePreferences,
      ),
      evaluation: evaluateEmploymentType(
        jobFacts.employmentType,
        candidatePreferences,
      ),
    },
    {
      key: "exclude-keywords",
      criterion: "Excluded Keywords",
      jobValue:
        matchedExcludeKeywords.length > 0
          ? `Matched: ${matchedExcludeKeywords.join(", ")}`
          : "None matched",
      prefValue:
        candidatePreferences?.excludeKeywords &&
        candidatePreferences.excludeKeywords.length > 0
          ? candidatePreferences.excludeKeywords.join(", ")
          : "None configured",
      evaluation:
        matchedExcludeKeywords.length > 0
          ? "Disqualified (excluded keyword)"
          : candidatePreferences?.excludeKeywords &&
              candidatePreferences.excludeKeywords.length > 0
            ? "Clear (no match)"
            : "No exclusions",
    },
  ];

  const jobSalaryDisplay = formatSalary(jobFacts, "full") ?? "Not declared";
  const prefSalaryDisplay = formatCandidateSalaryPreference(
    candidatePreferences,
    salaryFit.family,
  );

  let salaryEvaluation = "";
  switch (salaryFit.reason) {
    case "NO_JOB_AMOUNT":
      salaryEvaluation = "100% (No penalty)";
      break;
    case "NO_PREFERENCE":
      salaryEvaluation = "100% (No preference set)";
      break;
    case "CURRENCY_MISMATCH":
      salaryEvaluation =
        "Non-comparable (currency mismatch) — 100% (No penalty)";
      break;
    case "INFERENCE_BLOCKED":
      salaryEvaluation =
        "Non-comparable (period inference blocked) — 100% (No penalty)";
      break;
    case "COMPARED":
    case "COMPARED_INFERRED":
      salaryEvaluation =
        dimensions.salary >= 100
          ? "100% (Meets preference)"
          : "50% (Below preference)";
      break;
  }

  const salaryRows: ComparisonRow[] = [
    {
      key: "salary",
      criterion: "Compensation",
      jobValue: (
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <span>{jobSalaryDisplay}</span>
          {(salaryFit.reason === "COMPARED_INFERRED" ||
            salaryFit.inferred) && (
            <Tag className="m-0 border-amber-800/60 bg-amber-950/40 text-amber-300 text-[11px]">
              Inferred period
            </Tag>
          )}
        </span>
      ),
      prefValue: prefSalaryDisplay,
      evaluation: salaryEvaluation,
    },
  ];

  const hasNiceToHave = jobFacts.niceToHave.length > 0;
  const hasSoftSkills = jobFacts.softSkills.length > 0;

  return (
    <Card
      data-testid="match-comparison"
      className="bg-zinc-900/60 border-zinc-800 p-2 rounded-xl"
    >
      <div className="flex justify-between items-center mb-4">
        <div className="flex items-center gap-2">
          <ListChecks size={18} className="text-blue-400" />
          <Title level={4} style={{ color: "#fff", margin: 0 }}>
            Match Comparison
          </Title>
        </div>
        {job.disqualified && (
          <Tag className="m-0 border uppercase font-bold text-xs bg-rose-950/40 border-rose-900/60 text-rose-400 flex items-center gap-1">
            <Ban size={12} />
            Disqualified
          </Tag>
        )}
      </div>

      {job.disqualified && job.disqualifyReason && (
        <div className="mb-4 p-3 rounded-lg border bg-rose-950/30 border-rose-900/60 text-rose-300 text-xs leading-relaxed">
          {job.disqualifyReason}
        </div>
      )}

      {/* 1. Must-Have Skills (45%) */}
      <div>
        <DimensionHeader
          title="Must-Have Skills"
          score={dimensions.mustHave}
          weight={weights.mustHave}
        />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-2">
            <div className="text-xs font-bold uppercase tracking-wider text-emerald-400 flex items-center gap-1">
              <CheckCircle2 size={12} />
              Matched Must-Have Skills
            </div>
            {job.matchedSkills && job.matchedSkills.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {job.matchedSkills.map((skill) => (
                  <Tag
                    key={skill}
                    className="m-0 border-0 bg-emerald-950/40 text-emerald-400 text-xs py-0.5 px-2 rounded font-medium"
                  >
                    {skill}
                  </Tag>
                ))}
              </div>
            ) : (
              <div className="text-xs text-zinc-500">None identified.</div>
            )}
          </div>

          <div className="space-y-2">
            <div className="text-xs font-bold uppercase tracking-wider text-amber-400 flex items-center gap-1">
              <Lightbulb size={12} />
              Missing Must-Have Skills
            </div>
            {job.missingSkills && job.missingSkills.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {job.missingSkills.map((skill) => (
                  <Tag
                    key={skill}
                    className="m-0 border-0 bg-amber-950/40 text-amber-400 text-xs py-0.5 px-2 rounded font-medium"
                  >
                    {skill}
                  </Tag>
                ))}
              </div>
            ) : (
              <div className="text-xs text-zinc-500">
                All must-have requirements matched.
              </div>
            )}
          </div>
        </div>
      </div>

      <Divider className="my-4 border-zinc-800" />

      {/* 2. Nice-to-Have Skills (15%) — always visible */}
      <div>
        <DimensionHeader
          title="Nice-to-Have Skills"
          score={dimensions.niceToHave}
          weight={weights.niceToHave}
        />
        {hasNiceToHave ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <div className="text-xs font-bold uppercase tracking-wider text-cyan-400 flex items-center gap-1">
                <CheckCircle2 size={12} />
                Matched Nice-to-Have Skills
              </div>
              {job.niceToHaveMatched && job.niceToHaveMatched.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {job.niceToHaveMatched.map((skill) => (
                    <Tag
                      key={skill}
                      className="m-0 border-0 bg-cyan-950/40 text-cyan-400 text-xs py-0.5 px-2 rounded font-medium"
                    >
                      {skill}
                    </Tag>
                  ))}
                </div>
              ) : (
                <div className="text-xs text-zinc-500">None identified.</div>
              )}
            </div>

            <div className="space-y-2">
              <div className="text-xs font-bold uppercase tracking-wider text-zinc-400 flex items-center gap-1">
                <Lightbulb size={12} />
                Missing Nice-to-Have Skills
              </div>
              {job.niceToHaveMissing && job.niceToHaveMissing.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {job.niceToHaveMissing.map((skill) => (
                    <Tag
                      key={skill}
                      className="m-0 border border-zinc-700 bg-transparent text-zinc-400 text-xs py-0.5 px-2 rounded font-medium"
                    >
                      {skill}
                    </Tag>
                  ))}
                </div>
              ) : (
                <div className="text-xs text-zinc-500">
                  All nice-to-have skills matched.
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="text-xs text-zinc-400">
            No nice-to-have skills required by this job.
          </div>
        )}
      </div>

      <Divider className="my-4 border-zinc-800" />

      {/* 3. Soft Skills (15%) — always visible */}
      <div>
        <DimensionHeader
          title="Soft Skills"
          score={dimensions.softSkills}
          weight={weights.softSkills}
        />
        {hasSoftSkills ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <div className="text-xs font-bold uppercase tracking-wider text-violet-400 flex items-center gap-1">
                <CheckCircle2 size={12} />
                Matched Soft Skills
              </div>
              {job.softSkillsMatched && job.softSkillsMatched.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {job.softSkillsMatched.map((skill) => (
                    <Tag
                      key={skill}
                      className="m-0 border-0 bg-violet-950/40 text-violet-400 text-xs py-0.5 px-2 rounded font-medium"
                    >
                      {skill}
                    </Tag>
                  ))}
                </div>
              ) : (
                <div className="text-xs text-zinc-500">None identified.</div>
              )}
            </div>

            <div className="space-y-2">
              <div className="text-xs font-bold uppercase tracking-wider text-zinc-400 flex items-center gap-1">
                <Lightbulb size={12} />
                Missing Soft Skills
              </div>
              {job.softSkillsMissing && job.softSkillsMissing.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {job.softSkillsMissing.map((skill) => (
                    <Tag
                      key={skill}
                      className="m-0 border border-zinc-700 bg-transparent text-zinc-400 text-xs py-0.5 px-2 rounded font-medium"
                    >
                      {skill}
                    </Tag>
                  ))}
                </div>
              ) : (
                <div className="text-xs text-zinc-500">
                  All soft skills matched.
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="text-xs text-zinc-400">
            No soft skills required by this job.
          </div>
        )}
      </div>

      <Divider className="my-4 border-zinc-800" />

      {/* 4. Seniority (15%) */}
      <div>
        <DimensionHeader
          title="Seniority"
          score={dimensions.seniority}
          weight={weights.seniority}
        />
        <Table<ComparisonRow>
          columns={COMPARISON_COLUMNS}
          dataSource={seniorityRows}
          pagination={false}
          size="small"
          className="bg-transparent"
        />
      </div>

      <Divider className="my-4 border-zinc-800" />

      {/* 5. Conditions & Preferences (5%) */}
      <div>
        <DimensionHeader
          title="Conditions & Preferences"
          score={dimensions.preferences}
          weight={weights.preferences}
          action={
            <Button
              size="small"
              icon={<SlidersHorizontal size={12} />}
              onClick={() => router.push("/profile?tab=preferences")}
              className="border-zinc-700 bg-zinc-900 text-zinc-200 hover:text-white text-xs"
            >
              Edit Preferences
            </Button>
          }
        />
        <Table<ComparisonRow>
          columns={COMPARISON_COLUMNS}
          dataSource={conditionRows}
          pagination={false}
          size="small"
          className="bg-transparent"
        />
      </div>

      <Divider className="my-4 border-zinc-800" />

      {/* 6. Salary (5%) */}
      <div>
        <DimensionHeader
          title="Salary"
          score={dimensions.salary}
          weight={weights.salary}
        />
        <Table<ComparisonRow>
          columns={COMPARISON_COLUMNS}
          dataSource={salaryRows}
          pagination={false}
          size="small"
          className="bg-transparent"
        />
      </div>
    </Card>
  );
}
