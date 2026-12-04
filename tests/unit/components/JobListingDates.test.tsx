/**
 * @jest-environment jsdom
 */
import "@testing-library/jest-dom";
import React from "react";
import { render, screen } from "@testing-library/react";
import JobCard from "@/components/jobs/JobCard";
import JobDetailsPanel from "@/components/jobs/JobDetailsPanel";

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

global.fetch = jest.fn().mockResolvedValue({
  ok: true,
  json: () => Promise.resolve({ cached: false }),
}) as jest.Mock;

const base = {
  id: "j1",
  title: "Engineer",
  company: "Acme",
  url: "https://example.com/j1",
  location: ["Remote"],
  isFullDescriptionFetched: true,
  matchScore: 80,
};

describe("Posted at / Created at labels (APC-53)", () => {
  it("JobCard and JobDetailsPanel show identical text", () => {
    const postedAt = "2026-11-20T12:00:00.000Z";
    const createdAt = "2026-12-03T08:00:00.000Z";

    const { unmount } = render(
      <JobCard
        job={{ ...base, postedAt, createdAt }}
        isSelected={false}
        onClick={() => {}}
      />,
    );
    const cardPosted = screen.getByTestId("posted-at").textContent;
    const cardCreated = screen.getByTestId("created-at").textContent;
    expect(cardPosted).toBe("Posted at: Nov 20, 2026");
    expect(cardCreated).toBe("Created at: Dec 3, 2026");
    unmount();

    render(<JobDetailsPanel job={{ ...base, postedAt, createdAt }} />);
    expect(screen.getByTestId("posted-at").textContent).toBe(cardPosted);
    expect(screen.getByTestId("created-at").textContent).toBe(cardCreated);
  });

  it("shows 'Not available' for null postedAt in both components", () => {
    const createdAt = "2026-12-03T08:00:00.000Z";
    const { unmount } = render(
      <JobCard
        job={{ ...base, postedAt: null, createdAt }}
        isSelected={false}
        onClick={() => {}}
      />,
    );
    expect(screen.getByTestId("posted-at")).toHaveTextContent(
      "Posted at: Not available",
    );
    expect(screen.getByTestId("created-at")).toHaveTextContent(
      "Created at: Dec 3, 2026",
    );
    unmount();

    render(<JobDetailsPanel job={{ ...base, postedAt: null, createdAt }} />);
    expect(screen.getByTestId("posted-at")).toHaveTextContent(
      "Posted at: Not available",
    );
  });
});
