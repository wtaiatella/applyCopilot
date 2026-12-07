/**
 * @jest-environment jsdom
 */
import "@testing-library/jest-dom";
import React from "react";
import { render, screen, waitFor, fireEvent, act } from "@testing-library/react";
import JobList from "@/components/jobs/JobList";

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

const jobUrls = () =>
  (global.fetch as jest.Mock).mock.calls
    .map((c) => c[0] as string)
    .filter((u) => typeof u === "string" && u.startsWith("/api/jobs?"));

describe("JobList listing-age presets (APC-53)", () => {
  beforeEach(() => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      statusText: "OK",
      json: () => Promise.resolve([]),
    }) as jest.Mock;
  });

  it("labels the filter 'Listing age' and defaults to 15 days", async () => {
    render(<JobList />);
    expect(screen.getByText("Listing age")).toBeInTheDocument();
    expect(screen.queryByText("Published Within")).not.toBeInTheDocument();
    await waitFor(() => expect(jobUrls().length).toBeGreaterThan(0));
    expect(jobUrls()[0]).toContain("days=15&");
    expect(screen.getByText("Last 15 days")).toBeInTheDocument();
  });

  it("offers exactly 7/15/30/45 days and Any time", async () => {
    render(<JobList />);
    await waitFor(() => expect(jobUrls().length).toBeGreaterThan(0));
    fireEvent.mouseDown(screen.getAllByRole("combobox")[0]);
    const labels = Array.from(
      document.querySelectorAll(".ant-select-item-option-content"),
    )
      .map((n) => n.textContent)
      .slice(0, 5);
    expect(labels).toEqual([
      "Last 7 days",
      "Last 15 days",
      "Last 30 days",
      "Last 45 days",
      "Any time",
    ]);
    expect(
      document.querySelectorAll(".ant-select-item-option").length,
    ).toBeLessThanOrEqual(5);
  });

  it("sends days=all when 'Any time' is selected and refreshed", async () => {
    render(<JobList />);
    await waitFor(() => expect(jobUrls().length).toBeGreaterThan(0));
    fireEvent.mouseDown(screen.getAllByRole("combobox")[0]);
    fireEvent.click(screen.getByText("Any time"));
    fireEvent.click(screen.getByText("Update Job List"));
    await waitFor(() =>
      expect(jobUrls().some((u) => u.includes("days=all&"))).toBe(true),
    );
  });

  it("shows the listing-age help tooltip on focus of an accessible icon", async () => {
    render(<JobList />);
    await waitFor(() => expect(jobUrls().length).toBeGreaterThan(0));
    const help = screen.getByLabelText("About listing age");
    expect(help).toHaveAttribute("tabindex", "0");
    fireEvent.mouseEnter(help);
    expect(
      await screen.findByText(
        "Uses the publication date. Listings without one use the date they were collected.",
      ),
    ).toBeInTheDocument();
  });

  it("shows the help tooltip on keyboard focus and hides it on blur", async () => {
    render(<JobList />);
    await waitFor(() => expect(jobUrls().length).toBeGreaterThan(0));
    const text =
      "Uses the publication date. Listings without one use the date they were collected.";
    const help = screen.getByRole("button", { name: "About listing age" });
    act(() => help.focus());
    expect(await screen.findByText(text)).toBeInTheDocument();
    act(() => help.blur());
    await waitFor(() =>
      expect(
        document.querySelector(".ant-tooltip:not(.ant-tooltip-hidden)"),
      ).toBeNull(),
    );
  });
});
