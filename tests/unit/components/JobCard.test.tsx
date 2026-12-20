/**
 * @jest-environment jsdom
 */
import "@testing-library/jest-dom";
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import JobCard, { type JobCardProps } from "@/components/jobs/JobCard";

const baseJob: JobCardProps["job"] = {
  id: "job-1",
  title: "Senior Frontend Engineer",
  company: "Acme Corp",
  location: ["Remote"],
  postedAt: "2026-08-01T00:00:00.000Z",
  createdAt: "2026-08-01T00:00:00.000Z",
  matchScore: 88,
  matchedSkills: ["React", "TypeScript", "GraphQL", "Node.js", "AWS"],
};

describe("JobCard", () => {
  it("renders at most 4 matched-skill tags even when more are provided (FR-15, Cenário 3)", () => {
    render(<JobCard job={baseJob} isSelected={false} onClick={() => {}} />);

    // 5 matchedSkills provided — only the first 4 should render as tags.
    expect(screen.getByText("React")).toBeInTheDocument();
    expect(screen.getByText("TypeScript")).toBeInTheDocument();
    expect(screen.getByText("GraphQL")).toBeInTheDocument();
    expect(screen.getByText("Node.js")).toBeInTheDocument();
    expect(screen.queryByText("AWS")).not.toBeInTheDocument();
  });

  it("renders the numeric match badge and no skill tags when disqualified is not set", () => {
    render(
      <JobCard
        job={{ ...baseJob, matchedSkills: [] }}
        isSelected={false}
        onClick={() => {}}
      />,
    );
    expect(screen.getByText("88% Match")).toBeInTheDocument();
  });

  it("applies muted styling and shows the Disqualified badge instead of skill tags when disqualified", () => {
    const { container } = render(
      <JobCard
        job={{
          ...baseJob,
          matchScore: 0,
          disqualified: true,
          disqualifyReason: "Requires US work authorization",
        }}
        isSelected={false}
        onClick={() => {}}
      />,
    );

    expect(screen.getByText("Disqualified")).toBeInTheDocument();
    // Matched-skill tags are suppressed for disqualified jobs.
    expect(screen.queryByText("React")).not.toBeInTheDocument();

    // Muted card styling applied (opacity/grayscale classes).
    const card = container.querySelector(".ant-card");
    expect(card).not.toBeNull();
    expect(card!.className).toEqual(expect.stringContaining("opacity-60"));
  });

  it("shows the 'Sync Profile' fallback badge when matchScore is null (FR-17)", () => {
    render(
      <JobCard
        job={{ ...baseJob, matchScore: null, matchedSkills: [] }}
        isSelected={false}
        onClick={() => {}}
      />,
    );
    expect(screen.getByText("Sync Profile")).toBeInTheDocument();
  });

  it("renders high-contrast active border, accent indicator, and ARIA semantics when selected", () => {
    const { container, rerender } = render(
      <JobCard job={baseJob} isSelected={false} onClick={() => {}} />,
    );

    const unselectedCard = container.querySelector(".ant-card");
    expect(unselectedCard).not.toBeNull();
    expect(unselectedCard).toHaveAttribute("aria-selected", "false");
    expect(unselectedCard).not.toHaveAttribute("aria-current");
    expect(
      screen.queryByTestId("job-card-active-indicator"),
    ).not.toBeInTheDocument();

    rerender(<JobCard job={baseJob} isSelected={true} onClick={() => {}} />);

    const selectedCard = container.querySelector(".ant-card");
    expect(selectedCard).not.toBeNull();
    expect(selectedCard).toHaveAttribute("aria-selected", "true");
    expect(selectedCard).toHaveAttribute("aria-current", "true");
    expect(selectedCard!.className).toEqual(
      expect.stringContaining("border-blue-400"),
    );
    expect(selectedCard!.className).toEqual(expect.stringContaining("ring-2"));
    expect(selectedCard!.className).toEqual(
      expect.stringContaining("bg-blue-950/40"),
    );
    expect(screen.getByTestId("job-card-active-indicator")).toBeInTheDocument();
  });

  it("keeps full outer opacity on selected disqualified cards and moves muting to inner wrapper", () => {
    const { container } = render(
      <JobCard
        job={{
          ...baseJob,
          matchScore: 0,
          disqualified: true,
          disqualifyReason: "Requires US work authorization",
        }}
        isSelected={true}
        onClick={() => {}}
      />,
    );

    const card = container.querySelector(".ant-card");
    expect(card).not.toBeNull();
    expect(card).toHaveAttribute("aria-selected", "true");
    expect(card!.className).toEqual(expect.stringContaining("border-blue-400"));
    expect(card!.className).not.toEqual(expect.stringContaining("opacity-60"));
    expect(card!.className).not.toEqual(expect.stringContaining("grayscale"));
    expect(screen.getByTestId("job-card-active-indicator")).toBeInTheDocument();

    const innerMutedWrapper = card!.querySelector(".opacity-75");
    expect(innerMutedWrapper).not.toBeNull();
  });

  it("supports keyboard Enter and Space selection on the card without hijacking inner buttons", () => {
    const handleClick = jest.fn();
    const { container } = render(
      <JobCard job={baseJob} isSelected={false} onClick={handleClick} />,
    );

    const card = container.querySelector(".ant-card")!;
    expect(card).toHaveAttribute("tabindex", "0");

    fireEvent.keyDown(card, { key: "Enter" });
    expect(handleClick).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(card, { key: " " });
    expect(handleClick).toHaveBeenCalledTimes(2);

    const favoriteBtn = screen.getByRole("button", {
      name: "Add to favorites",
    });
    fireEvent.keyDown(favoriteBtn, { key: "Enter" });
    expect(handleClick).toHaveBeenCalledTimes(2);
  });
});

describe("JobCard - compact salary line (APC-44)", () => {
  const facts = { salaryMin: 40, salaryMax: 60, currency: "USD" };

  it("shows /hr for an hourly salary (AC-1)", () => {
    render(
      <JobCard
        job={{ ...baseJob, jobFacts: { ...facts, salaryPeriod: "HOURLY" } }}
        isSelected={false}
        onClick={() => {}}
      />,
    );
    expect(screen.getByText("US$40 - US$60/hr")).toBeInTheDocument();
  });

  it("shows /mo for a monthly salary", () => {
    render(
      <JobCard
        job={{
          ...baseJob,
          jobFacts: {
            salaryMin: 5000,
            salaryMax: 8000,
            currency: "USD",
            salaryPeriod: "MONTHLY",
          },
        }}
        isSelected={false}
        onClick={() => {}}
      />,
    );
    expect(screen.getByText("US$5k - US$8k/mo")).toBeInTheDocument();
  });

  it("renders /yr when the salaryPeriod key is absent (legacy fact)", () => {
    render(
      <JobCard
        job={{
          ...baseJob,
          jobFacts: { salaryMin: 120000, salaryMax: 160000, currency: "USD" },
        }}
        isSelected={false}
        onClick={() => {}}
      />,
    );
    expect(screen.getByText("US$120k - US$160k/yr")).toBeInTheDocument();
  });

  it("renders no suffix when salaryPeriod is null", () => {
    render(
      <JobCard
        job={{ ...baseJob, jobFacts: { ...facts, salaryPeriod: null } }}
        isSelected={false}
        onClick={() => {}}
      />,
    );
    expect(screen.getByText("US$40 - US$60")).toBeInTheDocument();
  });

  it("omits the salary line when there is no salary (AC-7)", () => {
    const { container } = render(
      <JobCard
        job={{
          ...baseJob,
          jobFacts: { salaryMin: null, salaryMax: null, currency: null },
        }}
        isSelected={false}
        onClick={() => {}}
      />,
    );
    expect(container.textContent).not.toMatch(/\/(hr|mo|yr)/);
    expect(container.textContent).not.toMatch(/US\$/);
    expect(container.querySelector("[title*='US$']")).toBeNull();
  });

  it("omits the salary line when jobFacts is absent", () => {
    const { container } = render(
      <JobCard job={baseJob} isSelected={false} onClick={() => {}} />,
    );
    expect(container.textContent).not.toMatch(/US\$/);
    expect(container.querySelector("[title*='US$']")).toBeNull();
  });
});

describe("JobCard - Hide/Unhide action (APC-55)", () => {
  it("renders Hide button by default and calls onHideToggle(id, true) without triggering card selection", () => {
    const onSelect = jest.fn();
    const onHideToggle = jest.fn();
    render(
      <JobCard
        job={baseJob}
        isSelected={false}
        onClick={onSelect}
        onHideToggle={onHideToggle}
      />,
    );

    const hideBtn = screen.getByRole("button", { name: "Hide job" });
    fireEvent.click(hideBtn);

    expect(onHideToggle).toHaveBeenCalledTimes(1);
    expect(onHideToggle).toHaveBeenCalledWith("job-1", true);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("renders Unhide button when job.hidden is true and calls onHideToggle(id, false)", () => {
    const onHideToggle = jest.fn();
    render(
      <JobCard
        job={{ ...baseJob, hidden: true }}
        isSelected={false}
        onClick={() => {}}
        onHideToggle={onHideToggle}
      />,
    );

    const unhideBtn = screen.getByRole("button", { name: "Unhide job" });
    fireEvent.click(unhideBtn);

    expect(onHideToggle).toHaveBeenCalledTimes(1);
    expect(onHideToggle).toHaveBeenCalledWith("job-1", false);
  });

  it("disables Hide/Unhide button while mutation is in-flight", () => {
    const onHideToggle = jest.fn();
    render(
      <JobCard
        job={baseJob}
        isSelected={false}
        onClick={() => {}}
        onHideToggle={onHideToggle}
        isHiding={true}
      />,
    );

    const hideBtn = screen.getByRole("button", { name: "Hide job" });
    expect(hideBtn).toBeDisabled();
    fireEvent.click(hideBtn);
    expect(onHideToggle).not.toHaveBeenCalled();
  });

  it("uses controlled job.favorite and onToggleFavorite when provided", () => {
    const onSelect = jest.fn();
    const onToggleFavorite = jest.fn();
    const { rerender } = render(
      <JobCard
        job={{ ...baseJob, favorite: false }}
        isSelected={false}
        onClick={onSelect}
        onToggleFavorite={onToggleFavorite}
      />,
    );

    const favBtn = screen.getByRole("button", { name: "Add to favorites" });
    expect(favBtn).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(favBtn);

    expect(onToggleFavorite).toHaveBeenCalledTimes(1);
    expect(onToggleFavorite).toHaveBeenCalledWith("job-1", true);
    expect(onSelect).not.toHaveBeenCalled();

    rerender(
      <JobCard
        job={{ ...baseJob, favorite: true }}
        isSelected={false}
        onClick={onSelect}
        onToggleFavorite={onToggleFavorite}
        isTogglingFavorite={true}
      />,
    );

    const unfavBtn = screen.getByRole("button", {
      name: "Remove from favorites",
    });
    expect(unfavBtn).toHaveAttribute("aria-pressed", "true");
    expect(unfavBtn).toBeDisabled();
  });
});

describe("JobCard - Origin & Processing Status (APC-59)", () => {
  it("renders External Import badge, sourcePortalName, and PENDING/COMPLETED/FAILED status", () => {
    const { rerender } = render(
      <JobCard
        job={{
          ...baseJob,
          origin: "EXTERNAL",
          sourcePortalName: "LinkedIn",
          classificationStatus: "PENDING",
        }}
        isSelected={false}
        onClick={() => {}}
      />,
    );

    expect(screen.getByText("External Import")).toBeInTheDocument();
    expect(screen.getByText("LinkedIn")).toBeInTheDocument();
    expect(screen.getByText("PENDING")).toBeInTheDocument();

    rerender(
      <JobCard
        job={{
          ...baseJob,
          origin: "EXTERNAL",
          sourcePortalName: "Wellfound",
          classificationStatus: "FAILED",
          classificationError: "LLM timeout",
        }}
        isSelected={false}
        onClick={() => {}}
      />,
    );

    expect(screen.getByText("External Import")).toBeInTheDocument();
    expect(screen.getByText("Wellfound")).toBeInTheDocument();
    const failedTag = screen.getByText("FAILED");
    expect(failedTag).toBeInTheDocument();
    expect(failedTag).toHaveAttribute("title", "LLM timeout");
  });

  it("renders Portal Scraped badge for SCRAPED jobs", () => {
    render(
      <JobCard
        job={{
          ...baseJob,
          origin: "SCRAPED",
          classificationStatus: "COMPLETED",
        }}
        isSelected={false}
        onClick={() => {}}
      />,
    );

    expect(screen.getByText("Portal Scraped")).toBeInTheDocument();
    expect(screen.queryByText("External Import")).not.toBeInTheDocument();
  });
});
