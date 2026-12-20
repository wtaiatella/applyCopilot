import {
  DEFAULT_EXTERNAL_JOB_COMPANY,
  DEFAULT_EXTERNAL_JOB_TITLE,
  ExternalJobImportBatchSchema,
  ExternalJobItemSchema,
  MAX_EXTERNAL_IMPORT_BATCH_SIZE,
} from "@/lib/validation/externalJobSchemas";

describe("externalJobSchemas (APC-59, T014)", () => {
  describe("ExternalJobImportBatchSchema", () => {
    it("accepts a batch with 1 to 200 items", () => {
      const single = ExternalJobImportBatchSchema.safeParse({
        items: [{ url: "https://example.com/job/1" }],
      });
      expect(single.success).toBe(true);

      const maxBatch = ExternalJobImportBatchSchema.safeParse({
        items: Array.from(
          { length: MAX_EXTERNAL_IMPORT_BATCH_SIZE },
          (_, i) => ({
            id: i,
          }),
        ),
      });
      expect(maxBatch.success).toBe(true);
    });

    it("rejects empty items array", () => {
      const res = ExternalJobImportBatchSchema.safeParse({ items: [] });
      expect(res.success).toBe(false);
    });

    it("rejects batches exceeding 200 items", () => {
      const res = ExternalJobImportBatchSchema.safeParse({
        items: Array.from(
          { length: MAX_EXTERNAL_IMPORT_BATCH_SIZE + 1 },
          () => ({}),
        ),
      });
      expect(res.success).toBe(false);
    });

    it("rejects missing or non-array items", () => {
      expect(ExternalJobImportBatchSchema.safeParse({}).success).toBe(false);
      expect(
        ExternalJobImportBatchSchema.safeParse({ items: "not-an-array" })
          .success,
      ).toBe(false);
    });
  });

  describe("ExternalJobItemSchema", () => {
    const validDescription =
      "We are looking for a Senior Backend Engineer to build scalable APIs and services.";

    it("accepts minimum valid item and applies default title and company", () => {
      const res = ExternalJobItemSchema.safeParse({
        url: "https://www.linkedin.com/jobs/view/12345/",
        description: validDescription,
      });

      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data.title).toBe(DEFAULT_EXTERNAL_JOB_TITLE);
        expect(res.data.company).toBe(DEFAULT_EXTERNAL_JOB_COMPANY);
        expect(res.data.location).toEqual([]);
        expect(res.data.sourcePortal).toBeNull();
        expect(res.data.externalJobId).toBeNull();
      }
    });

    it("accepts full item with optional metadata and salary fields", () => {
      const res = ExternalJobItemSchema.safeParse({
        url: "https://boards.greenhouse.io/acme/jobs/999",
        title: "Staff Platform Engineer",
        company: "Acme Corp",
        description: validDescription,
        sourcePortal: "Greenhouse",
        externalJobId: "999",
        location: ["Remote", "Brazil"],
        locationType: "REMOTE",
        jobType: "FULL_TIME",
        experienceLevel: "SENIOR",
        postedAt: "2026-12-19T12:00:00.000Z",
        salaryMin: 120000,
        salaryMax: 150000,
        currency: "USD",
        salaryPeriod: "YEARLY",
      });

      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data.title).toBe("Staff Platform Engineer");
        expect(res.data.company).toBe("Acme Corp");
        expect(res.data.sourcePortal).toBe("Greenhouse");
        expect(res.data.externalJobId).toBe("999");
        expect(res.data.postedAt).toBeInstanceOf(Date);
        expect(res.data.salaryPeriod).toBe("YEARLY");
      }
    });

    it("defaults blank title and company strings to defaults", () => {
      const res = ExternalJobItemSchema.safeParse({
        url: "https://example.com/jobs/1",
        description: validDescription,
        title: "   ",
        company: null,
      });

      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data.title).toBe(DEFAULT_EXTERNAL_JOB_TITLE);
        expect(res.data.company).toBe(DEFAULT_EXTERNAL_JOB_COMPANY);
      }
    });

    it("rejects invalid or non-HTTP(S) URLs", () => {
      for (const badUrl of [
        "",
        "not-a-url",
        "javascript:alert(1)",
        "file:///etc/passwd",
        "ftp://example.com/job",
      ]) {
        const res = ExternalJobItemSchema.safeParse({
          url: badUrl,
          description: validDescription,
        });
        expect(res.success).toBe(false);
      }
    });

    it("rejects missing or too-short descriptions", () => {
      expect(
        ExternalJobItemSchema.safeParse({
          url: "https://example.com/jobs/1",
        }).success,
      ).toBe(false);

      expect(
        ExternalJobItemSchema.safeParse({
          url: "https://example.com/jobs/1",
          description: "Too short",
        }).success,
      ).toBe(false);
    });

    it("rejects salaryMax less than salaryMin", () => {
      const res = ExternalJobItemSchema.safeParse({
        url: "https://example.com/jobs/1",
        description: validDescription,
        salaryMin: 150000,
        salaryMax: 100000,
      });
      expect(res.success).toBe(false);
    });

    it("rejects invalid postedAt date and invalid salaryPeriod", () => {
      expect(
        ExternalJobItemSchema.safeParse({
          url: "https://example.com/jobs/1",
          description: validDescription,
          postedAt: "not-a-date",
        }).success,
      ).toBe(false);

      expect(
        ExternalJobItemSchema.safeParse({
          url: "https://example.com/jobs/1",
          description: validDescription,
          salaryPeriod: "WEEKLY",
        }).success,
      ).toBe(false);
    });
  });
});
