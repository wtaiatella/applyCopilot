import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import JobImportModal from "@/components/jobs/JobImportModal";

function makeJsonFile(
  content: string,
  name = "jobs.json",
  type = "application/json",
) {
  const file = new File([content], name, { type });
  Object.defineProperty(file, "text", {
    value: async () => content,
    configurable: true,
  });
  return file;
}

describe("JobImportModal (T022)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = jest.fn();
  });

  it("rejects malformed JSON client-side without calling /api/jobs/import", async () => {
    render(<JobImportModal open={true} onClose={jest.fn()} />);

    const input = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    expect(input).not.toBeNull();

    const badFile = makeJsonFile("{ not valid json");
    fireEvent.change(input, { target: { files: [badFile] } });

    await waitFor(() => {
      expect(screen.getByText("Invalid JSON File")).toBeInTheDocument();
      expect(
        screen.getByText("Malformed JSON file: unable to parse JSON syntax."),
      ).toBeInTheDocument();
    });

    expect(global.fetch).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Import Jobs" })).toBeDisabled();
  });

  it("rejects non-JSON files client-side without calling /api/jobs/import", async () => {
    render(<JobImportModal open={true} onClose={jest.fn()} />);

    const input = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    const txtFile = makeJsonFile("hello", "jobs.txt", "text/plain");
    fireEvent.change(input, { target: { files: [txtFile] } });

    await waitFor(() => {
      expect(
        screen.getByText("Please select a valid .json file."),
      ).toBeInTheDocument();
    });

    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("normalizes top-level JSON array, posts to /api/jobs/import, renders per-item summary, and calls onImportSuccess", async () => {
    const onImportSuccess = jest.fn();
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        summary: { total: 3, imported: 1, duplicate: 1, rejected: 1 },
        results: [
          { index: 0, status: "imported", jobId: "job-new-1" },
          {
            index: 1,
            status: "duplicate",
            existingJobId: "job-old-1",
            existingOrigin: "SCRAPED",
            reason: "Matches existing listing by canonical URL",
          },
          {
            index: 2,
            status: "rejected",
            reason: "Invalid or missing posting URL",
          },
        ],
      }),
    });

    render(
      <JobImportModal
        open={true}
        onClose={jest.fn()}
        onImportSuccess={onImportSuccess}
      />,
    );

    const input = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    const validArrayFile = makeJsonFile(
      JSON.stringify([
        {
          url: "https://example.com/jobs/1",
          title: "Backend Engineer",
          description: "Build scalable APIs with TypeScript and PostgreSQL.",
        },
        {
          url: "https://example.com/jobs/2",
          title: "Duplicate Engineer",
          description: "Existing scraped job description with enough length.",
        },
        {
          url: "ftp://invalid.example.com/3",
          title: "Bad URL Job",
          description: "Invalid scheme should be rejected by server.",
        },
      ]),
    );

    fireEvent.change(input, { target: { files: [validArrayFile] } });

    await waitFor(() => {
      expect(
        screen.getByText("Ready to import 3 job listings"),
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Import Jobs" }));

    await waitFor(() => {
      expect(screen.getByText("Total: 3")).toBeInTheDocument();
      expect(screen.getByText("Imported: 1")).toBeInTheDocument();
      expect(screen.getByText("Duplicate: 1")).toBeInTheDocument();
      expect(screen.getByText("Rejected: 1")).toBeInTheDocument();
    });

    expect(global.fetch).toHaveBeenCalledWith(
      "/api/jobs/import",
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/json" },
      }),
    );
    expect(onImportSuccess).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Backend Engineer")).toBeInTheDocument();
    expect(
      screen.getByText("Invalid or missing posting URL"),
    ).toBeInTheDocument();
  });
});
