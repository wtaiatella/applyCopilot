import {
  ManualJobScrapeSchema,
  ManualJobExtractSchema,
  ManualJobSaveSchema,
} from "@/lib/validation/manualJobSchema";

describe("manualJobSchema", () => {
  describe("ManualJobScrapeSchema", () => {
    it("accepts a valid http/https URL", () => {
      const res = ManualJobScrapeSchema.safeParse({
        url: "https://example.com/jobs/123",
      });
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data.url).toBe("https://example.com/jobs/123");
      }
    });

    it("trims surrounding whitespace on URL", () => {
      const res = ManualJobScrapeSchema.safeParse({
        url: "  https://example.com/jobs/123  ",
      });
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data.url).toBe("https://example.com/jobs/123");
      }
    });

    it("rejects empty, invalid, or non-http(s) URLs", () => {
      expect(ManualJobScrapeSchema.safeParse({ url: "" }).success).toBe(false);
      expect(
        ManualJobScrapeSchema.safeParse({ url: "not-a-url" }).success,
      ).toBe(false);
      expect(ManualJobScrapeSchema.safeParse({}).success).toBe(false);
      expect(
        ManualJobScrapeSchema.safeParse({ url: "javascript:alert(1)" }).success,
      ).toBe(false);
      expect(
        ManualJobScrapeSchema.safeParse({ url: "data:text/html,<h1>x</h1>" })
          .success,
      ).toBe(false);
      expect(
        ManualJobScrapeSchema.safeParse({ url: "file:///etc/passwd" }).success,
      ).toBe(false);
    });
  });

  describe("ManualJobExtractSchema", () => {
    it("accepts fullDescription within 20..50000 chars and optional title/company", () => {
      const res = ManualJobExtractSchema.safeParse({
        fullDescription:
          "We are hiring a Senior Backend Engineer with Node.js and PostgreSQL.",
        title: "Senior Backend Engineer",
        company: "Acme Corp",
      });
      expect(res.success).toBe(true);
    });

    it("accepts fullDescription without title/company", () => {
      const res = ManualJobExtractSchema.safeParse({
        fullDescription: "A".repeat(20),
      });
      expect(res.success).toBe(true);
    });

    it("rejects fullDescription shorter than 20 chars or longer than 50000 chars", () => {
      expect(
        ManualJobExtractSchema.safeParse({ fullDescription: "Too short" })
          .success,
      ).toBe(false);
      expect(
        ManualJobExtractSchema.safeParse({ fullDescription: "A".repeat(50001) })
          .success,
      ).toBe(false);
    });
  });

  describe("ManualJobSaveSchema", () => {
    it("accepts minimal valid payload with required title and company", () => {
      const res = ManualJobSaveSchema.safeParse({
        title: "Staff Software Engineer",
        company: "Acme Corp",
      });
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data.title).toBe("Staff Software Engineer");
        expect(res.data.company).toBe("Acme Corp");
        expect(res.data.location).toEqual([]);
      }
    });

    it("normalizes empty string url to null and accepts valid url or null", () => {
      const emptyUrl = ManualJobSaveSchema.safeParse({
        title: "Engineer",
        company: "Acme",
        url: "",
      });
      expect(emptyUrl.success).toBe(true);
      if (emptyUrl.success) {
        expect(emptyUrl.data.url).toBeNull();
      }

      const nullUrl = ManualJobSaveSchema.safeParse({
        title: "Engineer",
        company: "Acme",
        url: null,
      });
      expect(nullUrl.success).toBe(true);

      const validUrl = ManualJobSaveSchema.safeParse({
        title: "Engineer",
        company: "Acme",
        url: "https://acme.com/jobs/1",
      });
      expect(validUrl.success).toBe(true);
    });

    it("rejects missing or whitespace-only title or company", () => {
      expect(
        ManualJobSaveSchema.safeParse({ title: "", company: "Acme" }).success,
      ).toBe(false);
      expect(
        ManualJobSaveSchema.safeParse({ title: "   ", company: "Acme" })
          .success,
      ).toBe(false);
      expect(
        ManualJobSaveSchema.safeParse({ title: "Engineer", company: "   " })
          .success,
      ).toBe(false);
    });

    it("rejects malformed or non-http(s) url when provided", () => {
      expect(
        ManualJobSaveSchema.safeParse({
          title: "Engineer",
          company: "Acme",
          url: "not-a-valid-url",
        }).success,
      ).toBe(false);
      expect(
        ManualJobSaveSchema.safeParse({
          title: "Engineer",
          company: "Acme",
          url: "javascript:alert(1)",
        }).success,
      ).toBe(false);
      expect(
        ManualJobSaveSchema.safeParse({
          title: "Engineer",
          company: "Acme",
          url: "data:text/html,hi",
        }).success,
      ).toBe(false);
      expect(
        ManualJobSaveSchema.safeParse({
          title: "Engineer",
          company: "Acme",
          url: "file:///etc/passwd",
        }).success,
      ).toBe(false);
    });

    it("validates nested jobFacts against JobFactsSchema", () => {
      const valid = ManualJobSaveSchema.safeParse({
        title: "Backend Engineer",
        company: "Acme",
        location: ["Remote"],
        fullDescription: "Build scalable APIs with TypeScript and Postgres.",
        jobFacts: {
          mustHave: ["TypeScript", "PostgreSQL"],
          niceToHave: ["Docker"],
          softSkills: ["Communication"],
          seniority: "senior",
          yearsExperienceMin: 5,
          employmentType: "permanent",
          workMode: "remote",
          isWorldwide: true,
          requiresUsWorkAuth: false,
          providesRelocationVisa: false,
          location: "Remote",
          salaryMin: 120000,
          salaryMax: 150000,
          currency: "USD",
          salaryPeriod: "YEARLY",
        },
      });
      expect(valid.success).toBe(true);

      const invalid = ManualJobSaveSchema.safeParse({
        title: "Backend Engineer",
        company: "Acme",
        jobFacts: {
          mustHave: ["TypeScript"],
          niceToHave: [],
          softSkills: [],
          seniority: "wizard", // invalid enum
          yearsExperienceMin: 5,
          employmentType: null,
          workMode: null,
          isWorldwide: null,
          requiresUsWorkAuth: null,
          providesRelocationVisa: null,
          location: null,
          salaryMin: null,
          salaryMax: null,
          currency: null,
        },
      });
      expect(invalid.success).toBe(false);
    });
  });
});
