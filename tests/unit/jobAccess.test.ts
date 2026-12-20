import { isJobAccessibleToProfile } from "@/lib/jobs/jobAccess";

describe("isJobAccessibleToProfile", () => {
  it("allows SCRAPED jobs for any non-empty profile and denies null/undefined", () => {
    expect(
      isJobAccessibleToProfile(
        { origin: "SCRAPED", createdByProfileId: null },
        "profile-1",
      ),
    ).toBe(true);
    expect(
      isJobAccessibleToProfile(
        { origin: "SCRAPED", createdByProfileId: null },
        null,
      ),
    ).toBe(false);
    expect(
      isJobAccessibleToProfile(
        { origin: "SCRAPED", createdByProfileId: null },
        undefined,
      ),
    ).toBe(false);
  });

  it("allows MANUAL jobs only for the owning profile", () => {
    expect(
      isJobAccessibleToProfile(
        { origin: "MANUAL", createdByProfileId: "profile-1" },
        "profile-1",
      ),
    ).toBe(true);
    expect(
      isJobAccessibleToProfile(
        { origin: "MANUAL", createdByProfileId: "profile-1" },
        "profile-2",
      ),
    ).toBe(false);
    expect(
      isJobAccessibleToProfile(
        { origin: "MANUAL", createdByProfileId: "profile-1" },
        null,
      ),
    ).toBe(false);
    expect(
      isJobAccessibleToProfile(
        { origin: "MANUAL", createdByProfileId: null },
        "profile-1",
      ),
    ).toBe(false);
  });

  it("allows EXTERNAL jobs only for the owning profile", () => {
    expect(
      isJobAccessibleToProfile(
        { origin: "EXTERNAL", createdByProfileId: "profile-a" },
        "profile-a",
      ),
    ).toBe(true);
    expect(
      isJobAccessibleToProfile(
        { origin: "EXTERNAL", createdByProfileId: "profile-a" },
        "profile-b",
      ),
    ).toBe(false);
    expect(
      isJobAccessibleToProfile(
        { origin: "EXTERNAL", createdByProfileId: "profile-a" },
        undefined,
      ),
    ).toBe(false);
    expect(
      isJobAccessibleToProfile(
        { origin: "EXTERNAL", createdByProfileId: null },
        "profile-a",
      ),
    ).toBe(false);
  });

  it("denies unknown origins (fail-closed)", () => {
    expect(
      isJobAccessibleToProfile(
        { origin: "UNKNOWN", createdByProfileId: "profile-1" },
        "profile-1",
      ),
    ).toBe(false);
  });
});
