/**
 * @jest-environment jsdom
 */
import "@testing-library/jest-dom";
import React from "react";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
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
