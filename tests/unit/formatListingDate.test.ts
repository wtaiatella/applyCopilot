import { formatListingDate } from "@/lib/dates/formatListingDate";

describe("formatListingDate (APC-53, UTC / locale independent)", () => {
  it("formats an ISO string as 'Mon D, YYYY'", () => {
    expect(formatListingDate("2026-12-03T10:00:00.000Z")).toBe("Dec 3, 2026");
  });

  it("uses UTC getters at the day boundary regardless of local timezone", () => {
    expect(formatListingDate("2026-01-01T00:00:00.000Z")).toBe("Jan 1, 2026");
    expect(formatListingDate("2026-12-31T23:59:59.999Z")).toBe("Dec 31, 2026");
  });

  it("accepts Date objects", () => {
    expect(formatListingDate(new Date(Date.UTC(2025, 5, 15)))).toBe(
      "Jun 15, 2025",
    );
  });

  it("does not call toLocaleDateString", () => {
    const spy = jest.spyOn(Date.prototype, "toLocaleDateString");
    formatListingDate("2026-03-09T00:00:00Z");
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("returns null for null, undefined and invalid input", () => {
    expect(formatListingDate(null)).toBeNull();
    expect(formatListingDate(undefined)).toBeNull();
    expect(formatListingDate("not-a-date")).toBeNull();
    expect(formatListingDate(new Date("x"))).toBeNull();
  });
});
