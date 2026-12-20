/**
 * @jest-environment jsdom
 */
import "@testing-library/jest-dom";
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import JobDetailsPanel from "@/components/jobs/JobDetailsPanel";
import { MATCH_WEIGHTS, type MatchBreakdown } from "@/types/matching";
import type { UserPreferencesDTO } from "@/types/profile";

const mockPush = jest.fn();

jest.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mockPush,
    replace: jest.fn(),
    prefetch: jest.fn(),
    back: jest.fn(),
    forward: jest.fn(),
    refresh: jest.fn(),
  }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/jobs",
}));

const defaultPrefs: UserPreferencesDTO = {
  seniority: "senior",
  totalYearsExperience: 6,
  acceptsContract: false,
  acceptsFreelance: true,
  acceptsOnsite: false,
  acceptsHybrid: true,
  acceptsRemote: true,
  onlyWorldwide: true,
  hasUsWorkAuth: true,
  requiresVisaRelocation: false,
  salaryMin: 110_000,
  salaryCurrency: "USD",
  salaryPeriod: "YEARLY",
  hourlyMin: 55,
  hourlyCurrency: "USD",
  excludeKeywords: ["PHP", "COBOL"],
};

const baseBreakdown: MatchBreakdown = {
  weights: MATCH_WEIGHTS,
  dimensions: {
    mustHave: 85,
    niceToHave: 60,
    softSkills: 75,
    seniority: 100,
    preferences: 100,
    salary: 100,
  },
  salaryFit: {
    comparable: true,
    inferred: false,
    reason: "COMPARED",
    family: "ANNUAL",
    jobAmount: 120_000,
    prefAmount: 110_000,
  },
  matchedExcludeKeywords: [],
};

const baseJob = {
  id: "job-1",
  title: "Senior Backend Engineer",
  company: "Acme Corp",
  url: "https://example.com/job",
  isFullDescriptionFetched: true,
  fullDescription: "We are hiring...",
  matchedSkills: ["Node.js", "PostgreSQL"],
  missingSkills: ["Kubernetes"],
  niceToHaveMatched: ["GraphQL"],
  niceToHaveMissing: ["Redis"],
  softSkillsMatched: ["Communication"],
  softSkillsMissing: ["Leadership"],
  disqualified: false,
  disqualifyReason: null,
  matchBreakdown: baseBreakdown,
  candidatePreferences: defaultPrefs,
  jobFacts: {
    niceToHave: ["GraphQL", "Redis"],
    softSkills: ["Communication", "Leadership"],
    seniority: "senior",
    yearsExperienceMin: 5,
    workMode: "remote",
    isWorldwide: true,
    requiresUsWorkAuth: false,
    providesRelocationVisa: null,
    employmentType: "permanent",
    salaryMin: 120_000,
    salaryMax: 160_000,
    currency: "USD",
  },
};

beforeEach(() => {
  mockPush.mockClear();
  global.fetch = jest.fn().mockImplementation(() =>
    Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ cached: false }),
    }),
  ) as jest.Mock;
});

describe("JobDetailsPanel — 6-Dimension Match Comparison (APC-54)", () => {
  it("renders all 6 weighted dimension headers and full skill lists", async () => {
    render(<JobDetailsPanel job={baseJob} />);

    await waitFor(() => {
      expect(screen.getByTestId("match-comparison")).toBeInTheDocument();
    });

    expect(screen.getByText("Must-Have Skills")).toBeInTheDocument();
    expect(screen.getByText("(45% weight)")).toBeInTheDocument();
    expect(screen.getByText("85%")).toBeInTheDocument();

    expect(screen.getByText("Nice-to-Have Skills")).toBeInTheDocument();
    expect(screen.getByText("60%")).toBeInTheDocument();

    expect(screen.getByText("Soft Skills")).toBeInTheDocument();
    expect(screen.getByText("75%")).toBeInTheDocument();

    expect(screen.getByText("Seniority")).toBeInTheDocument();
    expect(screen.getByText("Conditions & Preferences")).toBeInTheDocument();
    expect(screen.getByText("Salary")).toBeInTheDocument();

    expect(screen.getAllByText("(15% weight)")).toHaveLength(3);
    expect(screen.getAllByText("(5% weight)")).toHaveLength(2);

    expect(screen.getByText("Node.js")).toBeInTheDocument();
    expect(screen.getByText("PostgreSQL")).toBeInTheDocument();
    expect(screen.getByText("Kubernetes")).toBeInTheDocument();
    expect(screen.getByText("GraphQL")).toBeInTheDocument();
    expect(screen.getByText("Redis")).toBeInTheDocument();
    expect(screen.getByText("Communication")).toBeInTheDocument();
    expect(screen.getByText("Leadership")).toBeInTheDocument();
  });

  it("keeps Nice-to-Have and Soft Skills visible at 100% when none are required", async () => {
    render(
      <JobDetailsPanel
        job={{
          ...baseJob,
          niceToHaveMatched: [],
          niceToHaveMissing: [],
          softSkillsMatched: [],
          softSkillsMissing: [],
          jobFacts: {
            ...baseJob.jobFacts,
            niceToHave: [],
            softSkills: [],
          },
          matchBreakdown: {
            ...baseBreakdown,
            dimensions: {
              ...baseBreakdown.dimensions,
              niceToHave: 100,
              softSkills: 100,
            },
          },
        }}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("match-comparison")).toBeInTheDocument();
    });

    expect(screen.getByText("Nice-to-Have Skills")).toBeInTheDocument();
    expect(
      screen.getByText("No nice-to-have skills required by this job."),
    ).toBeInTheDocument();
    expect(screen.getByText("Soft Skills")).toBeInTheDocument();
    expect(
      screen.getByText("No soft skills required by this job."),
    ).toBeInTheDocument();
    expect(screen.getAllByText("100%").length).toBeGreaterThanOrEqual(2);
  });

  it("renders Seniority and Conditions & Preferences comparative tables with Excluded Keywords and Edit Preferences navigation", async () => {
    render(<JobDetailsPanel job={baseJob} />);

    await waitFor(() => {
      expect(screen.getByTestId("match-comparison")).toBeInTheDocument();
    });

    expect(screen.getAllByText("Criterion").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("Job Listing").length).toBeGreaterThanOrEqual(2);
    expect(
      screen.getAllByText("Candidate Preference").length,
    ).toBeGreaterThanOrEqual(2);
    expect(
      screen.getAllByText("Evaluation / Impact").length,
    ).toBeGreaterThanOrEqual(2);

    expect(screen.getByText("Seniority Level")).toBeInTheDocument();
    expect(screen.getByText("Min. Years of Experience")).toBeInTheDocument();
    expect(screen.getByText("Exact match (100%)")).toBeInTheDocument();

    expect(screen.getByText("Work Mode")).toBeInTheDocument();
    expect(screen.getByText("Worldwide Eligibility")).toBeInTheDocument();
    expect(screen.getByText("US Work Authorization")).toBeInTheDocument();
    expect(screen.getByText("Visa / Relocation Support")).toBeInTheDocument();
    expect(screen.getByText("Employment Type")).toBeInTheDocument();
    expect(screen.getByText("Excluded Keywords")).toBeInTheDocument();
    expect(screen.getByText("PHP, COBOL")).toBeInTheDocument();
    expect(screen.getByText("Clear (no match)")).toBeInTheDocument();

    const editBtn = screen.getByRole("button", { name: /Edit Preferences/i });
    fireEvent.click(editBtn);
    expect(mockPush).toHaveBeenCalledWith("/profile?tab=preferences");
  });

  it("hides Match Comparison for unclassified jobs (no jobFacts or no matchBreakdown)", async () => {
    render(
      <JobDetailsPanel
        job={{
          ...baseJob,
          jobFacts: null,
          matchBreakdown: null,
        }}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("AI Candidacy Match")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("match-comparison")).not.toBeInTheDocument();
  });

  it("keeps the existing AI Deep-Analysis CTA present alongside Match Comparison", async () => {
    render(<JobDetailsPanel job={baseJob} />);

    await waitFor(() => {
      expect(screen.getByText("AI Candidacy Match")).toBeInTheDocument();
    });
    expect(
      screen.getByRole("button", { name: /Analyze with AI/i }),
    ).toBeInTheDocument();
  });

  it("shows the disqualification reason banner and matched excluded keyword when disqualified", async () => {
    render(
      <JobDetailsPanel
        job={{
          ...baseJob,
          disqualified: true,
          disqualifyReason: 'Contains excluded keyword: "PHP"',
          matchBreakdown: {
            ...baseBreakdown,
            matchedExcludeKeywords: ["PHP"],
          },
        }}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("Disqualified")).toBeInTheDocument();
    });
    expect(
      screen.getByText('Contains excluded keyword: "PHP"'),
    ).toBeInTheDocument();
    expect(screen.getByText("Matched: PHP")).toBeInTheDocument();
    expect(
      screen.getByText("Disqualified (excluded keyword)"),
    ).toBeInTheDocument();
  });
});

describe("JobDetailsPanel — Salary block & period display (APC-44 + APC-54)", () => {
  const withFactsAndSalary = (
    facts: Record<string, unknown>,
    salaryScore = 100,
    salaryFitOverride?: Partial<MatchBreakdown["salaryFit"]>,
  ) => ({
    ...baseJob,
    jobFacts: { ...baseJob.jobFacts, ...facts },
    matchBreakdown: {
      ...baseBreakdown,
      dimensions: { ...baseBreakdown.dimensions, salary: salaryScore },
      salaryFit: { ...baseBreakdown.salaryFit, ...salaryFitOverride },
    },
  });

  it("shows /yr for a legacy fact with the salaryPeriod key absent", async () => {
    render(<JobDetailsPanel job={baseJob} />);
    await waitFor(() => {
      expect(
        screen.getByText("US$120,000 - US$160,000/yr"),
      ).toBeInTheDocument();
    });
    expect(screen.getByText("100% (Meets preference)")).toBeInTheDocument();
  });

  it("shows /hr for an hourly salary", async () => {
    render(
      <JobDetailsPanel
        job={withFactsAndSalary(
          { salaryMin: 40, salaryMax: 60, salaryPeriod: "HOURLY" },
          50,
          { family: "HOURLY", jobAmount: 40, prefAmount: 55 },
        )}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("US$40 - US$60/hr")).toBeInTheDocument();
    });
    expect(screen.getByText("50% (Below preference)")).toBeInTheDocument();
  });

  it("shows the amount with Inferred period tag when COMPARED_INFERRED", async () => {
    render(
      <JobDetailsPanel
        job={withFactsAndSalary({ salaryPeriod: null }, 100, {
          inferred: true,
          reason: "COMPARED_INFERRED",
        })}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("US$120,000 - US$160,000")).toBeInTheDocument();
    });
    expect(screen.getByText("Inferred period")).toBeInTheDocument();
  });

  it("shows Not declared and 100% (No penalty) when there is no usable salary", async () => {
    render(
      <JobDetailsPanel
        job={withFactsAndSalary({ salaryMin: null, salaryMax: null }, 100, {
          comparable: false,
          reason: "NO_JOB_AMOUNT",
          family: undefined,
          jobAmount: undefined,
          prefAmount: undefined,
        })}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("Not declared")).toBeInTheDocument();
    });
    expect(screen.getByText("100% (No penalty)")).toBeInTheDocument();
  });

  it("shows non-comparable currency mismatch reason with 100% (No penalty)", async () => {
    render(
      <JobDetailsPanel
        job={withFactsAndSalary({ currency: "EUR" }, 100, {
          comparable: false,
          reason: "CURRENCY_MISMATCH",
        })}
      />,
    );
    await waitFor(() => {
      expect(
        screen.getByText(
          "Non-comparable (currency mismatch) — 100% (No penalty)",
        ),
      ).toBeInTheDocument();
    });
  });
});

describe("JobDetailsPanel — Hide/Unhide header action (APC-55)", () => {
  it("renders Hide button in header and calls onHideToggle(id, true) when clicked", async () => {
    const onHideToggle = jest.fn();
    render(<JobDetailsPanel job={baseJob} onHideToggle={onHideToggle} />);

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Hide job" }),
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Hide job" }));
    expect(onHideToggle).toHaveBeenCalledTimes(1);
    expect(onHideToggle).toHaveBeenCalledWith("job-1", true);
  });

  it("renders Unhide button when job.hidden is true and calls onHideToggle(id, false)", async () => {
    const onHideToggle = jest.fn();
    render(
      <JobDetailsPanel
        job={{ ...baseJob, hidden: true }}
        onHideToggle={onHideToggle}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Unhide job" }),
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Unhide job" }));
    expect(onHideToggle).toHaveBeenCalledTimes(1);
    expect(onHideToggle).toHaveBeenCalledWith("job-1", false);
  });

  it("disables Hide/Unhide button while mutation is in-flight", async () => {
    const onHideToggle = jest.fn();
    render(
      <JobDetailsPanel
        job={baseJob}
        onHideToggle={onHideToggle}
        isHiding={true}
      />,
    );

    const hideBtn = await screen.findByRole("button", { name: "Hide job" });
    expect(hideBtn).toBeDisabled();
    fireEvent.click(hideBtn);
    expect(onHideToggle).not.toHaveBeenCalled();
  });
});

describe("JobDetailsPanel — Origin, Portal Link & Processing Status (APC-59)", () => {
  it("renders External Import badge, sourcePortalName, clickable https link, and FAILED error", async () => {
    render(
      <JobDetailsPanel
        job={{
          ...baseJob,
          origin: "EXTERNAL",
          sourcePortalName: "LinkedIn",
          url: "https://www.linkedin.com/jobs/view/999",
          classificationStatus: "FAILED",
          classificationError: "AI gateway unavailable",
        }}
      />,
    );

    expect(await screen.findByText("External Import")).toBeInTheDocument();
    expect(screen.getByText("LinkedIn")).toBeInTheDocument();
    expect(screen.getByText("FAILED")).toBeInTheDocument();
    expect(screen.getByText("AI gateway unavailable")).toBeInTheDocument();

    const link = screen.getByRole("link", { name: "View Original Listing" });
    expect(link).toHaveAttribute(
      "href",
      "https://www.linkedin.com/jobs/view/999",
    );
  });

  it("does not render clickable link for non-http(s) URLs", async () => {
    render(
      <JobDetailsPanel
        job={{
          ...baseJob,
          origin: "EXTERNAL",
          url: "javascript:alert(1)",
          classificationStatus: "PENDING",
        }}
      />,
    );

    expect(await screen.findByText("External Import")).toBeInTheDocument();
    expect(screen.getByText("PENDING")).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "View Original Listing" }),
    ).not.toBeInTheDocument();
  });
});
