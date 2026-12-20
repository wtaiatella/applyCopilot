import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import TrackerListView from "@/components/application-tracker/TrackerListView";

jest.mock("@/components/application-tracker/ApplicationDetailModal", () => {
  return function MockApplicationDetailModal({
    jobListingId,
  }: {
    jobListingId: string | null;
  }) {
    return jobListingId ? (
      <div data-testid="detail-modal">Detail:{jobListingId}</div>
    ) : null;
  };
});

describe("TrackerListView", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders pencil edit icon only for isManual rows and stops row-click propagation", async () => {
    const onEditManualJob = jest.fn();

    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        rows: [
          {
            jobId: "manual-1",
            title: "Manual Staff Engineer",
            company: "Acme Corp",
            favorite: true,
            deepAnalysisDone: false,
            cvStatus: "not_started",
            applicationStage: null,
            isManual: true,
          },
          {
            jobId: "scraped-1",
            title: "Scraped Backend Engineer",
            company: "Beta Inc",
            favorite: true,
            deepAnalysisDone: true,
            cvStatus: "draft",
            applicationStage: "APPLIED",
            isManual: false,
          },
        ],
      }),
    });

    render(<TrackerListView onEditManualJob={onEditManualJob} />);

    await waitFor(() => {
      expect(screen.getByText("Manual Staff Engineer")).toBeInTheDocument();
    });

    const editManualButton = screen.getByRole("button", {
      name: "Edit Manual Staff Engineer",
    });
    expect(editManualButton).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Edit Scraped Backend Engineer" }),
    ).not.toBeInTheDocument();

    // Clicking pencil triggers edit callback WITHOUT opening ApplicationDetailModal
    fireEvent.click(editManualButton);
    expect(onEditManualJob).toHaveBeenCalledTimes(1);
    expect(onEditManualJob).toHaveBeenCalledWith("manual-1");
    expect(screen.queryByTestId("detail-modal")).not.toBeInTheDocument();

    // Clicking the row itself still opens ApplicationDetailModal
    fireEvent.click(screen.getByText("Scraped Backend Engineer"));
    expect(screen.getByTestId("detail-modal")).toHaveTextContent(
      "Detail:scraped-1",
    );
  });
});
