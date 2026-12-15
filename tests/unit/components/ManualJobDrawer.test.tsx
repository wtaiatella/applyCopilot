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
});
