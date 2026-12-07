/**
 * @jest-environment jsdom
 */
import "@testing-library/jest-dom";
import React from "react";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import PortalSettingsList from "@/components/settings/portals/PortalSettingsList";

const mockMessageApi = {
  success: jest.fn(),
  error: jest.fn(),
  warning: jest.fn(),
  info: jest.fn(),
  loading: jest.fn(),
};

jest.mock("antd", () => {
  const actual = jest.requireActual("antd");
  return {
    ...actual,
    message: {
      ...actual.message,
      useMessage: () => [mockMessageApi, null],
    },
  };
});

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

describe("Settings retention label (APC-53)", () => {
  it("renders the English retention label", async () => {
    global.fetch = jest.fn().mockImplementation((url: string) =>
      Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve(
            url.includes("config")
              ? { jobRetentionDays: 15, classifierConcurrency: 3 }
              : [],
          ),
      }),
    ) as jest.Mock;
    render(<PortalSettingsList />);
    await waitFor(() =>
      expect(
        screen.getByText("Job Retention Period (Days)"),
      ).toBeInTheDocument(),
    );
    expect(screen.queryByText(/Período/)).not.toBeInTheDocument();
  });

  it("shows the accurate retention tooltip on hover", async () => {
    global.fetch = jest.fn().mockImplementation((url: string) =>
      Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve(
            url.includes("config")
              ? { jobRetentionDays: 15, classifierConcurrency: 3 }
              : [],
          ),
      }),
    ) as jest.Mock;
    render(<PortalSettingsList />);
    const label = await screen.findByText("Job Retention Period (Days)");
    const icon = label.parentElement?.querySelector(".anticon") as HTMLElement;
    expect(icon).toBeTruthy();
    fireEvent.mouseEnter(icon);
    expect(
      await screen.findByText(
        /Age is measured from the publication date, or from the date the listing was collected when it has no publication date\./,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/published more than/)).not.toBeInTheDocument();
  });
});

const DEFAULT_CONFIG = {
  userAgent: "ApplyCopilot/1.0",
  maxExtractionRetries: 3,
  globalScrapeInterval: 360,
  rateLimitDelay: 1000,
  maxConcurrency: 3,
  classifierConcurrency: 3,
  jobRetentionDays: 15,
};

describe("Global worker settings error handling and input constraints (APC-56)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("shows a generic error toast on GET /api/settings/config 500 without exposing raw server details or breaking portal loading", async () => {
    global.fetch = jest.fn().mockImplementation((url: string) => {
      if (url === "/api/settings/portals") {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve([
              {
                id: "portal-1",
                portalId: "workable",
                url: "https://example.com/jobs",
                name: "WORKABLE - example.com",
                isActive: true,
                status: "ACTIVE",
                isRobotsBlocked: false,
              },
            ]),
        });
      }
      if (url === "/api/settings/config") {
        return Promise.resolve({
          ok: false,
          status: 500,
          json: () =>
            Promise.resolve({
              error: "PrismaClientKnownRequestError: P2021 table missing",
            }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
    }) as jest.Mock;

    render(<PortalSettingsList />);

    await waitFor(() => {
      expect(mockMessageApi.error).toHaveBeenCalledWith(
        "Failed to load global worker settings.",
      );
    });

    const errorCalls = mockMessageApi.error.mock.calls.flat().map(String);
    expect(errorCalls.some((msg) => msg.includes("PrismaClient"))).toBe(false);
    expect(errorCalls.some((msg) => msg.includes("P2021"))).toBe(false);
    expect(await screen.findByText("WORKABLE - example.com")).toBeInTheDocument();
  });

  it("displays field-level validation message from details[0].message on POST /api/settings/config 400", async () => {
    global.fetch = jest.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/settings/portals") {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve([]),
        });
      }
      if (url === "/api/settings/config" && (!init || init.method !== "POST")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve(DEFAULT_CONFIG),
        });
      }
      if (url === "/api/settings/config" && init?.method === "POST") {
        return Promise.resolve({
          ok: false,
          status: 400,
          json: () =>
            Promise.resolve({
              error: "Validation failed",
              details: [
                {
                  field: "classifierConcurrency",
                  message:
                    "Classification concurrency must be a whole number between 1 and 10",
                },
              ],
            }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
    }) as jest.Mock;

    render(<PortalSettingsList />);

    await waitFor(() => {
      expect(screen.getByDisplayValue("ApplyCopilot/1.0")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Save Global Settings" }));

    await waitFor(() => {
      expect(mockMessageApi.error).toHaveBeenCalledWith(
        "Classification concurrency must be a whole number between 1 and 10",
      );
    });
  });

  it("displays a generic error toast on POST /api/settings/config 500 without leaking raw server text and reloads persisted settings", async () => {
    let configGetCount = 0;

    global.fetch = jest.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/settings/portals") {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve([]),
        });
      }
      if (url === "/api/settings/config" && (!init || init.method !== "POST")) {
        configGetCount += 1;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve(DEFAULT_CONFIG),
        });
      }
      if (url === "/api/settings/config" && init?.method === "POST") {
        return Promise.resolve({
          ok: false,
          status: 500,
          json: () =>
            Promise.resolve({
              error: "connect ECONNREFUSED 127.0.0.1:5432 PrismaClientInitializationError",
            }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
    }) as jest.Mock;

    render(<PortalSettingsList />);

    await waitFor(() => {
      expect(screen.getByDisplayValue("ApplyCopilot/1.0")).toBeInTheDocument();
    });
    expect(configGetCount).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "Save Global Settings" }));

    await waitFor(() => {
      expect(mockMessageApi.error).toHaveBeenCalledWith(
        "Failed to update global worker settings.",
      );
    });

    const errorCalls = mockMessageApi.error.mock.calls.flat().map(String);
    expect(errorCalls.some((msg) => msg.includes("ECONNREFUSED"))).toBe(false);
    expect(errorCalls.some((msg) => msg.includes("PrismaClient"))).toBe(false);

    await waitFor(() => {
      expect(configGetCount).toBe(2);
    });
  });

  it("enforces whole-number precision on all six numeric InputNumber controls and maxLength=500 on userAgent", async () => {
    global.fetch = jest.fn().mockImplementation((url: string) => {
      if (url === "/api/settings/config") {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve(DEFAULT_CONFIG),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([]) });
    }) as jest.Mock;

    render(<PortalSettingsList />);

    await waitFor(() => {
      expect(screen.getByDisplayValue("ApplyCopilot/1.0")).toBeInTheDocument();
    });

    const userAgentInput = screen.getByLabelText("Worker User-Agent");
    expect(userAgentInput).toHaveAttribute("maxlength", "500");

    const numericFields: Array<{
      label: string;
      decimalInput: string;
      expectedRounded: string;
    }> = [
      { label: "Max Retries", decimalInput: "2.7", expectedRounded: "3" },
      {
        label: "Auto-Scrape Interval (Minutes)",
        decimalInput: "10.6",
        expectedRounded: "11",
      },
      {
        label: "Rate Limit Delay (ms)",
        decimalInput: "150.4",
        expectedRounded: "150",
      },
      { label: "Max Concurrency", decimalInput: "3.7", expectedRounded: "4" },
      {
        label: "Classification Concurrency",
        decimalInput: "4.6",
        expectedRounded: "5",
      },
      {
        label: "Job Retention Period (Days)",
        decimalInput: "15.4",
        expectedRounded: "15",
      },
    ];

    for (const { label, decimalInput, expectedRounded } of numericFields) {
      const input = screen.getByLabelText(label) as HTMLInputElement;
      fireEvent.change(input, { target: { value: decimalInput } });
      fireEvent.blur(input);
      expect(input.value).toBe(expectedRounded);
    }
  });
});
