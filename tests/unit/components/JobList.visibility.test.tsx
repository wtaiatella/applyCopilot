/**
 * @jest-environment jsdom
 */
import "@testing-library/jest-dom";
import React from "react";
import {
  render,
  screen,
  waitFor,
  fireEvent,
  within,
} from "@testing-library/react";
import { App } from "antd";
import JobList, { type Job } from "@/components/jobs/JobList";

let mockLastSyncedAt: number | null = null;
jest.mock("@/contexts/ProfileContext", () => ({
  useProfileContext: () => ({ lastSyncedAt: mockLastSyncedAt }),
}));

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn() }),
}));

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: jest.fn().mockImplementation((query) => ({
    matches: false,
    media: query,
    addListener: jest.fn(),
    removeListener: jest.fn(),
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    dispatchEvent: jest.fn(),
  })),
});

const makeJob = (
  id: string,
  title: string,
  company: string,
  hidden = false,
): Job => ({
  id,
  portalId: "portal-1",
  externalJobId: `ext-${id}`,
  title,
  company,
  location: ["Remote"],
  url: `https://example.com/jobs/${id}`,
  isFullDescriptionFetched: true,
  fullDescription: `Description for ${title}`,
  postedAt: "2026-12-01T00:00:00.000Z",
  createdAt: "2026-12-01T00:00:00.000Z",
  matchScore: 85,
  matchedSkills: ["TypeScript"],
  hidden,
});

const jobsFixture: Job[] = [
  makeJob("job-1", "Senior Frontend Engineer", "Alpha Corp"),
  makeJob("job-2", "Staff Backend Engineer", "Beta Inc"),
  makeJob("job-3", "Full Stack Engineer", "Gamma LLC"),
];

describe("JobList — Hide, 5s Undo & Error Rollback (APC-55 US1)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const setupFetch = (
    initialJobs: Job[] = jobsFixture,
    hideHandler?: (
      url: string,
      init?: RequestInit,
    ) => Promise<{ ok: boolean; statusText?: string; json?: () => Promise<unknown> }>,
  ) => {
    global.fetch = jest.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (typeof url === "string" && url.startsWith("/api/jobs?")) {
        return Promise.resolve({
          ok: true,
          statusText: "OK",
          json: () => Promise.resolve(initialJobs),
        });
      }
      if (typeof url === "string" && url.endsWith("/analyze")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ cached: false }),
        });
      }
      if (typeof url === "string" && url.endsWith("/hidden")) {
        if (hideHandler) return hideHandler(url, init);
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ jobListingId: "job-1", hidden: true, clearedFavorite: false }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({}),
      });
    }) as jest.Mock;
  };

  it("optimistically removes the hidden job, auto-selects the next job, and restores on Undo", async () => {
    setupFetch();

    render(
      <App>
        <JobList />
      </App>,
    );

    // Wait for jobs to load and first job to be selected
    await waitFor(() => {
      expect(screen.getAllByText("Senior Frontend Engineer").length).toBeGreaterThanOrEqual(1);
    });

    // Click Hide on the first job card
    const hideButtons = screen.getAllByRole("button", { name: "Hide job" });
    fireEvent.click(hideButtons[0]);

    // Job-1 is optimistically removed and Job-2 is auto-selected in JobDetailsPanel
    await waitFor(() => {
      expect(screen.queryByText("Alpha Corp")).not.toBeInTheDocument();
    });
    expect(screen.getAllByText("Staff Backend Engineer").length).toBeGreaterThanOrEqual(2);

    // PUT /api/jobs/job-1/hidden was called with { hidden: true }
    expect(global.fetch).toHaveBeenCalledWith(
      "/api/jobs/job-1/hidden",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ hidden: true }),
      }),
    );

    // 5-second Undo toast appears
    const undoButton = await screen.findByRole("button", { name: "Undo" });
    expect(undoButton).toBeInTheDocument();

    // Click Undo to restore job-1 at original index and re-select it
    fireEvent.click(undoButton);

    await waitFor(() => {
      expect(screen.getAllByText("Alpha Corp").length).toBeGreaterThanOrEqual(1);
    });
    expect(global.fetch).toHaveBeenCalledWith(
      "/api/jobs/job-1/hidden",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ hidden: false }),
      }),
    );

    // Verify original order (job-1 before job-2)
    const cards = Array.from(document.querySelectorAll(".ant-card-hoverable"));
    expect(cards).toHaveLength(3);
    expect(within(cards[0] as HTMLElement).getByText("Alpha Corp")).toBeInTheDocument();
    expect(within(cards[1] as HTMLElement).getByText("Beta Inc")).toBeInTheDocument();
  });

  it("shows empty states when the only job listing is hidden", async () => {
    setupFetch([jobsFixture[0]]);

    render(
      <App>
        <JobList />
      </App>,
    );

    await waitFor(() => {
      expect(screen.getAllByText("Alpha Corp").length).toBeGreaterThanOrEqual(1);
    });

    const hideButtons = screen.getAllByRole("button", { name: "Hide job" });
    fireEvent.click(hideButtons[0]);

    await waitFor(() => {
      expect(
        screen.getByText("No active job listings found for the selected filters."),
      ).toBeInTheDocument();
    });
    expect(screen.getByText("No Job Selected")).toBeInTheDocument();
  });

  it("ignores stale Undo if Update Job List refresh happened in between", async () => {
    const spyNotificationOpen = jest.fn();
    const spyDestroy = jest.fn();
    jest.spyOn(App, "useApp").mockReturnValue({
      notification: { open: spyNotificationOpen, destroy: spyDestroy } as never,
      message: { error: jest.fn() } as never,
      modal: {} as never,
    });

    setupFetch();
    render(<JobList />);

    await waitFor(() => {
      expect(screen.getAllByText("Alpha Corp").length).toBeGreaterThanOrEqual(1);
    });

    const hideButtons = screen.getAllByRole("button", { name: "Hide job" });
    fireEvent.click(hideButtons[0]);

    await waitFor(() => {
      expect(spyNotificationOpen).toHaveBeenCalledTimes(1);
    });

    // Capture the Undo button element passed to notification.open({ btn })
    const openArg = spyNotificationOpen.mock.calls[0][0] as {
      duration: number;
      btn: React.ReactElement<{ onClick: () => void }>;
    };
    expect(openArg.duration).toBe(5);

    // Trigger manual refresh ("Update Job List") which increments fetchGenerationRef
    fireEvent.click(screen.getByRole("button", { name: /Update Job List/i }));

    await waitFor(() => {
      expect(spyDestroy).toHaveBeenCalled();
    });

    // Simulate clicking the stale Undo callback
    openArg.btn.props.onClick();

    // Ensure no PUT { hidden: false } was sent for stale Undo
    const hiddenCalls = (global.fetch as jest.Mock).mock.calls.filter(
      (c) => typeof c[0] === "string" && c[0].endsWith("/hidden"),
    );
    expect(hiddenCalls).toHaveLength(1);
    expect(hiddenCalls[0][1].body).toBe(JSON.stringify({ hidden: true }));
  });

  it("rolls back optimistic removal, restores selection, and shows generic error on API failure", async () => {
    const spyMessageError = jest.fn();
    jest.spyOn(App, "useApp").mockReturnValue({
      notification: { open: jest.fn(), destroy: jest.fn() } as never,
      message: { error: spyMessageError } as never,
      modal: {} as never,
    });

    setupFetch(jobsFixture, () =>
      Promise.resolve({
        ok: false,
        statusText: "Internal Server Error",
        json: () => Promise.resolve({ error: "Internal server error" }),
      }),
    );

    render(<JobList />);

    await waitFor(() => {
      expect(screen.getAllByText("Alpha Corp").length).toBeGreaterThanOrEqual(1);
    });

    const hideButtons = screen.getAllByRole("button", { name: "Hide job" });
    fireEvent.click(hideButtons[0]);

    // Rollback restores job-1 at index 0 and shows generic error message
    await waitFor(() => {
      expect(spyMessageError).toHaveBeenCalledWith(
        "Failed to update job visibility. Please try again.",
      );
    });

    const cards = Array.from(document.querySelectorAll(".ant-card-hoverable"));
    expect(cards).toHaveLength(3);
    expect(within(cards[0] as HTMLElement).getByText("Alpha Corp")).toBeInTheDocument();
    // Selected job-1 is restored in JobDetailsPanel
    expect(screen.getAllByText("Senior Frontend Engineer").length).toBeGreaterThanOrEqual(2);
  });

  it("rolls back Undo restoration and advances selection when Undo PUT fails", async () => {
    const spyMessageError = jest.fn();
    jest.spyOn(App, "useApp").mockReturnValue({
      notification: { open: jest.fn(), destroy: jest.fn() } as never,
      message: { error: spyMessageError } as never,
      modal: {} as never,
    });

    const spyNotificationOpen = jest.fn();
    jest.spyOn(App, "useApp").mockReturnValue({
      notification: { open: spyNotificationOpen, destroy: jest.fn() } as never,
      message: { error: spyMessageError } as never,
      modal: {} as never,
    });

    setupFetch(jobsFixture, (_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as {
        hidden?: boolean;
      };
      if (parsed.hidden === false) {
        return Promise.resolve({
          ok: false,
          statusText: "Internal Server Error",
          json: () => Promise.resolve({ error: "Internal server error" }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            jobListingId: "job-1",
            hidden: true,
            clearedFavorite: false,
          }),
      });
    });

    render(<JobList />);

    await waitFor(() => {
      expect(screen.getAllByText("Alpha Corp").length).toBeGreaterThanOrEqual(1);
    });

    fireEvent.click(screen.getAllByRole("button", { name: "Hide job" })[0]);

    await waitFor(() => {
      expect(spyNotificationOpen).toHaveBeenCalledTimes(1);
    });

    const openArg = spyNotificationOpen.mock.calls[0][0] as {
      btn: React.ReactElement<{ onClick: () => void }>;
    };
    openArg.btn.props.onClick();

    await waitFor(() => {
      expect(spyMessageError).toHaveBeenCalledWith(
        "Failed to update job visibility. Please try again.",
      );
    });

    // Job-1 is removed again after Undo failure and Job-2 is selected
    await waitFor(() => {
      expect(screen.queryByText("Alpha Corp")).not.toBeInTheDocument();
    });
    expect(screen.getAllByText("Staff Backend Engineer").length).toBeGreaterThanOrEqual(2);
  });
});

describe("JobList — Visibility Filter & Unhide Flow (APC-55 US3)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const hiddenJobsFixture: Job[] = [
    makeJob("hid-1", "Hidden Principal Engineer", "Delta Labs", true),
    makeJob("hid-2", "Hidden Platform Architect", "Epsilon IO", true),
  ];

  const setupVisibilityFetch = (hiddenJobs: Job[] = hiddenJobsFixture) => {
    global.fetch = jest.fn().mockImplementation((url: string) => {
      if (typeof url === "string" && url.startsWith("/api/jobs?")) {
        const isHiddenQuery = url.includes("visibility=hidden");
        return Promise.resolve({
          ok: true,
          statusText: "OK",
          json: () => Promise.resolve(isHiddenQuery ? hiddenJobs : jobsFixture),
        });
      }
      if (typeof url === "string" && url.endsWith("/analyze")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ cached: false }),
        });
      }
      if (typeof url === "string" && url.endsWith("/hidden")) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              jobListingId: "hid-1",
              hidden: false,
              clearedFavorite: false,
            }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({}),
      });
    }) as jest.Mock;
  };

  it("defaults Visibility to Active, waits for Update Job List before fetching Hidden, and unhides with auto-advance", async () => {
    const spyNotificationOpen = jest.fn();
    jest.spyOn(App, "useApp").mockReturnValue({
      notification: { open: spyNotificationOpen, destroy: jest.fn() } as never,
      message: { error: jest.fn() } as never,
      modal: {} as never,
    });

    setupVisibilityFetch();
    render(<JobList />);

    await waitFor(() => {
      expect(screen.getAllByText("Alpha Corp").length).toBeGreaterThanOrEqual(1);
    });

    // Initial fetch requested visibility=active
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining("visibility=active"),
    );

    // Open Visibility <Select> and choose "Hidden"
    const visibilitySelect = screen.getByRole("combobox", {
      name: "Visibility",
    });
    fireEvent.mouseDown(visibilitySelect);
    const hiddenOption = await screen.findByText("Hidden");
    fireEvent.click(hiddenOption);

    // Changing the dropdown must NOT fetch yet (appliedVisibility remains active)
    const jobsFetchCallsBeforeRefresh = (
      global.fetch as jest.Mock
    ).mock.calls.filter(
      (c) => typeof c[0] === "string" && c[0].startsWith("/api/jobs?"),
    );
    expect(jobsFetchCallsBeforeRefresh).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Hide job" }).length).toBeGreaterThanOrEqual(1);

    // Click "Update Job List" to apply the Hidden filter
    fireEvent.click(screen.getByRole("button", { name: /Update Job List/i }));

    await waitFor(() => {
      expect(screen.getAllByText("Delta Labs").length).toBeGreaterThanOrEqual(1);
    });
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining("visibility=hidden"),
    );

    // Cards and detail header show "Unhide job"
    const unhideButtons = screen.getAllByRole("button", { name: "Unhide job" });
    expect(unhideButtons.length).toBeGreaterThanOrEqual(2);

    // Click Unhide on the first hidden job
    fireEvent.click(unhideButtons[0]);

    // hid-1 disappears immediately and hid-2 is auto-selected; no Undo toast for Unhide
    await waitFor(() => {
      expect(screen.queryByText("Delta Labs")).not.toBeInTheDocument();
    });
    expect(screen.getAllByText("Hidden Platform Architect").length).toBeGreaterThanOrEqual(2);
    expect(global.fetch).toHaveBeenCalledWith(
      "/api/jobs/hid-1/hidden",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ hidden: false }),
      }),
    );
    expect(spyNotificationOpen).not.toHaveBeenCalled();
  });

  it("renders the contextual Hidden empty state when Hidden mode returns zero listings", async () => {
    setupVisibilityFetch([]);
    render(
      <App>
        <JobList />
      </App>,
    );

    await waitFor(() => {
      expect(screen.getAllByText("Alpha Corp").length).toBeGreaterThanOrEqual(1);
    });

    const visibilitySelect = screen.getByRole("combobox", {
      name: "Visibility",
    });
    fireEvent.mouseDown(visibilitySelect);
    fireEvent.click(await screen.findByText("Hidden"));
    fireEvent.click(screen.getByRole("button", { name: /Update Job List/i }));

    await waitFor(() => {
      expect(
        screen.getByText("No hidden job listings match your current filters."),
      ).toBeInTheDocument();
    });
    expect(screen.getByText("No Job Selected")).toBeInTheDocument();
  });
});

describe("JobList — Favorite <-> Hidden synchronization & stale fetch guard (APC-55 US4)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("removes a hidden job from the Hidden view when favorited and auto-selects the next job", async () => {
    const hiddenJobs: Job[] = [
      makeJob("hid-1", "Hidden Cloud Engineer", "Delta Labs", true),
      makeJob("hid-2", "Hidden Platform Architect", "Epsilon IO", true),
    ];

    global.fetch = jest.fn().mockImplementation((url: string) => {
      if (typeof url === "string" && url.startsWith("/api/jobs?")) {
        const isHidden = url.includes("visibility=hidden");
        return Promise.resolve({
          ok: true,
          statusText: "OK",
          json: () => Promise.resolve(isHidden ? hiddenJobs : jobsFixture),
        });
      }
      if (typeof url === "string" && url.endsWith("/analyze")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ cached: false }),
        });
      }
      if (typeof url === "string" && url.endsWith("/favorite")) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              jobListingId: "hid-1",
              favorite: true,
              clearedHidden: true,
            }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({}),
      });
    }) as jest.Mock;

    render(
      <App>
        <JobList />
      </App>,
    );

    await waitFor(() => {
      expect(screen.getAllByText("Alpha Corp").length).toBeGreaterThanOrEqual(1);
    });

    const visibilitySelect = screen.getByRole("combobox", {
      name: "Visibility",
    });
    fireEvent.mouseDown(visibilitySelect);
    fireEvent.click(await screen.findByText("Hidden"));
    fireEvent.click(screen.getByRole("button", { name: /Update Job List/i }));

    await waitFor(() => {
      expect(screen.getAllByText("Delta Labs").length).toBeGreaterThanOrEqual(1);
    });

    const favButtons = screen.getAllByRole("button", {
      name: "Add to favorites",
    });
    fireEvent.click(favButtons[0]);

    await waitFor(() => {
      expect(screen.queryByText("Delta Labs")).not.toBeInTheDocument();
    });
    expect(
      screen.getAllByText("Hidden Platform Architect").length,
    ).toBeGreaterThanOrEqual(2);
    expect(global.fetch).toHaveBeenCalledWith(
      "/api/jobs/hid-1/favorite",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ favorite: true }),
      }),
    );
  });

  it("rolls back removing a hidden job when PUT /api/jobs/[id]/favorite fails", async () => {
    const hiddenJobs: Job[] = [
      makeJob("hid-1", "Hidden Cloud Engineer", "Delta Labs", true),
    ];

    global.fetch = jest.fn().mockImplementation((url: string) => {
      if (typeof url === "string" && url.startsWith("/api/jobs?")) {
        const isHidden = url.includes("visibility=hidden");
        return Promise.resolve({
          ok: true,
          statusText: "OK",
          json: () => Promise.resolve(isHidden ? hiddenJobs : jobsFixture),
        });
      }
      if (typeof url === "string" && url.endsWith("/analyze")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ cached: false }),
        });
      }
      if (typeof url === "string" && url.endsWith("/favorite")) {
        return Promise.resolve({
          ok: false,
          statusText: "Internal Server Error",
          json: () => Promise.resolve({ error: "Internal server error" }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({}),
      });
    }) as jest.Mock;

    render(
      <App>
        <JobList />
      </App>,
    );

    await waitFor(() => {
      expect(screen.getAllByText("Alpha Corp").length).toBeGreaterThanOrEqual(1);
    });

    const visibilitySelect = screen.getByRole("combobox", {
      name: "Visibility",
    });
    fireEvent.mouseDown(visibilitySelect);
    fireEvent.click(await screen.findByText("Hidden"));
    fireEvent.click(screen.getByRole("button", { name: /Update Job List/i }));

    await waitFor(() => {
      expect(screen.getAllByText("Delta Labs").length).toBeGreaterThanOrEqual(1);
    });

    fireEvent.click(screen.getByRole("button", { name: "Add to favorites" }));

    await waitFor(() => {
      expect(screen.getAllByText("Delta Labs").length).toBeGreaterThanOrEqual(1);
    });
  });

  it("ignores stale fetchJobs responses when superseded by a newer refresh", async () => {
    let resolveFirstFetch!: (val: unknown) => void;
    const firstFetchPromise = new Promise((resolve) => {
      resolveFirstFetch = resolve;
    });
    let jobsCallCount = 0;

    global.fetch = jest.fn().mockImplementation((url: string) => {
      if (typeof url === "string" && url.startsWith("/api/jobs?")) {
        jobsCallCount += 1;
        if (jobsCallCount === 1) {
          return firstFetchPromise;
        }
        return Promise.resolve({
          ok: true,
          statusText: "OK",
          json: () =>
            Promise.resolve([
              makeJob("fresh-1", "Fresh Role", "Fresh Corp", false),
            ]),
        });
      }
      if (typeof url === "string" && url.endsWith("/analyze")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ cached: false }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({}),
      });
    }) as jest.Mock;

    mockLastSyncedAt = 1;

    const { rerender } = render(
      <App>
        <JobList />
      </App>,
    );

    // Trigger a second fetchJobs via lastSyncedAt change before the initial fetch resolves
    mockLastSyncedAt = 2;
    rerender(
      <App>
        <JobList />
      </App>,
    );

    await waitFor(() => {
      expect(screen.getAllByText("Fresh Corp").length).toBeGreaterThanOrEqual(
        1,
      );
    });

    // Now resolve the stale first fetch — it must not overwrite Fresh Corp
    resolveFirstFetch({
      ok: true,
      statusText: "OK",
      json: () => Promise.resolve(jobsFixture),
    });

    await waitFor(() => {
      expect(screen.getAllByText("Fresh Corp").length).toBeGreaterThanOrEqual(
        1,
      );
    });
    expect(screen.queryByText("Alpha Corp")).not.toBeInTheDocument();
    mockLastSyncedAt = null;
  });
});
