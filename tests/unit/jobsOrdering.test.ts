import { compareScoredJobs } from "@/lib/jobs/ordering";

const d = (s: string) => new Date(s);
const job = (
  id: string,
  matchScore: number | null,
  createdAt: string,
  extra: { disqualified?: boolean; postedAt?: string | null } = {},
) => ({
  id,
  matchScore,
  disqualified: extra.disqualified ?? false,
  createdAt: d(createdAt),
  postedAt: extra.postedAt ? d(extra.postedAt) : null,
});

describe("compareScoredJobs", () => {
  it("puts disqualified jobs last regardless of score", () => {
    const list = [
      job("a", 99, "2026-01-01T00:00:00Z", { disqualified: true }),
      job("b", 10, "2026-01-01T00:00:00Z"),
    ].sort(compareScoredJobs);
    expect(list.map((j) => j.id)).toEqual(["b", "a"]);
  });

  it("orders by matchScore DESC", () => {
    const list = [
      job("a", 50, "2026-01-01T00:00:00Z"),
      job("b", 80, "2026-01-01T00:00:00Z"),
    ].sort(compareScoredJobs);
    expect(list.map((j) => j.id)).toEqual(["b", "a"]);
  });

  it("places null scores after scored jobs", () => {
    const list = [
      job("a", null, "2026-06-01T00:00:00Z"),
      job("b", 1, "2026-01-01T00:00:00Z"),
    ].sort(compareScoredJobs);
    expect(list.map((j) => j.id)).toEqual(["b", "a"]);
  });

  it("breaks score ties by newer effective date (postedAt ?? createdAt)", () => {
    const list = [
      job("old", 70, "2026-06-01T00:00:00Z", {
        postedAt: "2026-01-01T00:00:00Z",
      }),
      job("new", 70, "2026-01-01T00:00:00Z", {
        postedAt: "2026-05-01T00:00:00Z",
      }),
      job("undated", 70, "2026-03-01T00:00:00Z"),
    ].sort(compareScoredJobs);
    expect(list.map((j) => j.id)).toEqual(["new", "undated", "old"]);
  });

  it("orders two null scores by effective date", () => {
    const list = [
      job("a", null, "2026-01-01T00:00:00Z"),
      job("b", null, "2026-02-01T00:00:00Z"),
    ].sort(compareScoredJobs);
    expect(list.map((j) => j.id)).toEqual(["b", "a"]);
  });

  it("is deterministic by id when score and date are equal", () => {
    const a = job("a", 70, "2026-01-01T00:00:00Z");
    const b = job("b", 70, "2026-01-01T00:00:00Z");
    expect(compareScoredJobs(a, b)).toBeLessThan(0);
    expect(compareScoredJobs(b, a)).toBeGreaterThan(0);
    expect(compareScoredJobs(a, { ...a })).toBe(0);
    expect([b, a].sort(compareScoredJobs).map((j) => j.id)).toEqual(["a", "b"]);
  });
});
