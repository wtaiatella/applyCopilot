import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import ManualJobDrawer from "@/components/application-tracker/ManualJobDrawer";

describe("ManualJobDrawer", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders empty form fields with Save and Done buttons when opened", () => {
    render(
      <ManualJobDrawer open={true} onClose={jest.fn()} onSaved={jest.fn()} />,
    );

    expect(screen.getByText("Add Manual Job")).toBeInTheDocument();
    expect(screen.getByLabelText("Job Title")).toHaveValue("");
    expect(screen.getByLabelText("Company")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument();
  });

  it("keeps drawer open on Save, displays MatchBadge, notifies parent, and switches subsequent Save to PATCH", async () => {
    const onClose = jest.fn();
    const onSaved = jest.fn();

    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          jobId: "manual-job-1",
          favorite: true,
          matchScore: 88,
          disqualified: false,
          disqualifyReason: null,
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          jobId: "manual-job-1",
          favorite: true,
          matchScore: 91,
          disqualified: false,
          disqualifyReason: null,
        }),
      });

    render(<ManualJobDrawer open={true} onClose={onClose} onSaved={onSaved} />);

    fireEvent.change(screen.getByLabelText("Job Title"), {
      target: { value: "Senior Engineer" },
    });
    fireEvent.change(screen.getByLabelText("Company"), {
      target: { value: "Acme Corp" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(screen.getAllByText("88% Match").length).toBeGreaterThan(0);
    });

    expect(global.fetch).toHaveBeenNthCalledWith(
      1,
      "/api/jobs/manual",
      expect.objectContaining({ method: "POST" }),
    );
    expect(onSaved).toHaveBeenCalledWith({
      jobId: "manual-job-1",
      favorite: true,
      matchScore: 88,
      disqualified: false,
      disqualifyReason: null,
    });
    // Drawer stays open on Save
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText("Edit Manual Job")).toBeInTheDocument();

    // Second Save before Done uses PATCH instead of creating duplicate
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(screen.getAllByText("91% Match").length).toBeGreaterThan(0);
    });
    expect(global.fetch).toHaveBeenNthCalledWith(
      2,
      "/api/jobs/manual/manual-job-1",
      expect.objectContaining({ method: "PATCH" }),
    );

    // Clicking Done closes the drawer
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("displays an error alert without clearing form values when Save fails", async () => {
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: "Validation failed" }),
    });

    render(
      <ManualJobDrawer open={true} onClose={jest.fn()} onSaved={jest.fn()} />,
    );

    fireEvent.change(screen.getByLabelText("Job Title"), {
      target: { value: "Backend Engineer" },
    });
    fireEvent.change(screen.getByLabelText("Company"), {
      target: { value: "Acme Corp" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(screen.getByText("Validation failed")).toBeInTheDocument();
    });

    expect(screen.getByLabelText("Job Title")).toHaveValue("Backend Engineer");
    expect(screen.getByLabelText("Company")).toHaveValue("Acme Corp");
  });

  it("populates form fields from Extract from URL without saving", async () => {
    const onSaved = jest.fn();
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        ok: true,
        data: {
          title: "Principal Architect",
          company: "Initech",
          location: ["Remote"],
          fullDescription: "Design distributed systems.",
        },
      }),
    });

    render(
      <ManualJobDrawer open={true} onClose={jest.fn()} onSaved={onSaved} />,
    );

    const extractBtn = screen.getByRole("button", {
      name: "Extract from URL",
    });

    fireEvent.change(screen.getByLabelText("Job Posting URL (optional)"), {
      target: { value: "https://initech.example.com/jobs/42" },
    });

    fireEvent.click(extractBtn);

    await waitFor(() => {
      expect(screen.getByLabelText("Job Title")).toHaveValue(
        "Principal Architect",
      );
    });

    expect(screen.getByLabelText("Company")).toHaveValue("Initech");
    expect(screen.getByLabelText("Full Job Description")).toHaveValue(
      "Design distributed systems.",
    );
    expect(global.fetch).toHaveBeenCalledWith(
      "/api/jobs/manual/scrape",
      expect.objectContaining({ method: "POST" }),
    );
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("shows fallback warning and preserves existing form inputs when URL scraping is blocked", async () => {
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        ok: false,
        reason: "HTTP_BLOCKED",
        message:
          "This site blocks automated scraping. Please paste the job description below or fill in the fields manually.",
      }),
    });

    render(
      <ManualJobDrawer open={true} onClose={jest.fn()} onSaved={jest.fn()} />,
    );

    fireEvent.change(screen.getByLabelText("Job Title"), {
      target: { value: "Existing Title" },
    });
    fireEvent.change(screen.getByLabelText("Job Posting URL (optional)"), {
      target: { value: "https://blocked.example.com/jobs/1" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Extract from URL" }));

    await waitFor(() => {
      expect(
        screen.getByText(/This site blocks automated scraping/i),
      ).toBeInTheDocument();
    });

    expect(screen.getByLabelText("Job Title")).toHaveValue("Existing Title");
  });

  it("populates structured fields from Analyze with AI without saving", async () => {
    const onSaved = jest.fn();
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        suggestedTitle: "Staff Platform Engineer",
        suggestedCompany: "Beta Systems",
        jobFacts: {
          mustHave: ["TypeScript", "PostgreSQL"],
          niceToHave: ["Docker"],
          softSkills: ["Leadership"],
          seniority: "lead",
          yearsExperienceMin: 7,
          employmentType: "permanent",
          workMode: "remote",
          isWorldwide: true,
          requiresUsWorkAuth: false,
          providesRelocationVisa: false,
          location: "Remote",
          salaryMin: 140000,
          salaryMax: 180000,
          currency: "USD",
          salaryPeriod: "YEARLY",
        },
      }),
    });

    render(
      <ManualJobDrawer open={true} onClose={jest.fn()} onSaved={onSaved} />,
    );

    fireEvent.change(screen.getByLabelText("Full Job Description"), {
      target: {
        value:
          "Seeking a Staff Platform Engineer experienced in TypeScript and PostgreSQL.",
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "Analyze with AI" }));

    await waitFor(() => {
      expect(screen.getByLabelText("Job Title")).toHaveValue(
        "Staff Platform Engineer",
      );
    });

    expect(screen.getByLabelText("Company")).toHaveValue("Beta Systems");
    expect(screen.getByLabelText("Currency")).toHaveValue("USD");
    expect(screen.getByText("TypeScript")).toBeInTheDocument();
    expect(screen.getByText("PostgreSQL")).toBeInTheDocument();
    expect(global.fetch).toHaveBeenCalledWith(
      "/api/jobs/manual/extract",
      expect.objectContaining({ method: "POST" }),
    );
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("shows sanitized 503 error alert and preserves user inputs when Analyze with AI fails", async () => {
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: false,
      status: 503,
      json: async () => ({
        error: "AI service temporarily unavailable. Please try again later.",
      }),
    });

    render(
      <ManualJobDrawer open={true} onClose={jest.fn()} onSaved={jest.fn()} />,
    );

    fireEvent.change(screen.getByLabelText("Job Title"), {
      target: { value: "My Custom Title" },
    });
    fireEvent.change(screen.getByLabelText("Full Job Description"), {
      target: {
        value:
          "Seeking a Staff Platform Engineer experienced in TypeScript and PostgreSQL.",
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "Analyze with AI" }));

    await waitFor(() => {
      expect(
        screen.getByText(
          "AI service temporarily unavailable. Please try again later.",
        ),
      ).toBeInTheDocument();
    });

    expect(screen.getByLabelText("Job Title")).toHaveValue("My Custom Title");
    expect(screen.getByLabelText("Full Job Description")).toHaveValue(
      "Seeking a Staff Platform Engineer experienced in TypeScript and PostgreSQL.",
    );
  });

  it("prefills form from GET /api/jobs/[id] in edit mode and submits PATCH without closing drawer", async () => {
    const onClose = jest.fn();
    const onSaved = jest.fn();

    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: "manual-job-99",
          portalId: "manual",
          title: "Lead Platform Engineer",
          company: "Orbital Labs",
          url: "https://orbital.example/jobs/99",
          location: ["Remote"],
          fullDescription: "Existing manual job description.",
          jobFacts: {
            mustHave: ["TypeScript", "Kubernetes"],
            niceToHave: [],
            softSkills: [],
            seniority: "lead",
            yearsExperienceMin: 7,
            employmentType: "full-time",
            workMode: "remote",
            isWorldwide: true,
            requiresUsWorkAuth: false,
            providesRelocationVisa: false,
            location: "Remote",
            salaryMin: 150000,
            salaryMax: 190000,
            currency: "USD",
            salaryPeriod: "YEARLY",
          },
          isOwner: true,
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          jobId: "manual-job-99",
          favorite: true,
          matchScore: 93,
          disqualified: false,
          disqualifyReason: null,
        }),
      });

    render(
      <ManualJobDrawer
        open={true}
        jobId="manual-job-99"
        onClose={onClose}
        onSaved={onSaved}
      />,
    );

    expect(screen.getByText("Edit Manual Job")).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByLabelText("Job Title")).toHaveValue(
        "Lead Platform Engineer",
      );
    });
    expect(screen.getByLabelText("Company")).toHaveValue("Orbital Labs");
    expect(screen.getByLabelText("Job Posting URL (optional)")).toHaveValue(
      "https://orbital.example/jobs/99",
    );

    fireEvent.change(screen.getByLabelText("Job Title"), {
      target: { value: "Principal Platform Engineer" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(screen.getAllByText("93% Match").length).toBeGreaterThan(0);
    });

    expect(global.fetch).toHaveBeenNthCalledWith(1, "/api/jobs/manual-job-99");
    expect(global.fetch).toHaveBeenNthCalledWith(
      2,
      "/api/jobs/manual/manual-job-99",
      expect.objectContaining({ method: "PATCH" }),
    );
    expect(onSaved).toHaveBeenCalledWith({
      jobId: "manual-job-99",
      favorite: true,
      matchScore: 93,
      disqualified: false,
      disqualifyReason: null,
    });
    expect(onClose).not.toHaveBeenCalled();
  });
});
