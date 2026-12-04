/**
 * @jest-environment jsdom
 */
import "@testing-library/jest-dom";
import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import PortalSettingsList from "@/components/settings/portals/PortalSettingsList";

jest.mock("antd", () => {
  const actual = jest.requireActual("antd");
  return {
    ...actual,
    message: {
      ...actual.message,
      useMessage: () => [
        { success: jest.fn(), error: jest.fn(), warning: jest.fn() },
        null,
      ],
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
});
