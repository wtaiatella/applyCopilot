import { parseDays } from "@/lib/jobs/parse-days";

describe("parseDays", () => {
  it.each([
    ["7", 7],
    ["15", 15],
    ["30", 30],
    ["45", 45],
    ["365", 365],
  ])("accepts %s", (raw, expected) => {
    expect(parseDays(raw)).toBe(expected);
  });

  it("maps 'all' (any case) to null (no cutoff)", () => {
    expect(parseDays("all")).toBeNull();
    expect(parseDays("ALL")).toBeNull();
  });

  it("clamps out-of-range integers to 1-365", () => {
    expect(parseDays("0")).toBe(1);
    expect(parseDays("-5")).toBe(1);
    expect(parseDays("999")).toBe(365);
  });

  it("falls back to 15 for garbage or missing values", () => {
    expect(parseDays("abc")).toBe(15);
    expect(parseDays("")).toBe(15);
    expect(parseDays("1.5")).toBe(15);
    expect(parseDays("7; injected")).toBe(15);
    expect(parseDays(null)).toBe(15);
    expect(parseDays(undefined)).toBe(15);
  });
});
