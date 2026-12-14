import {
  GLOBAL_WORKER_SETTING_MESSAGES,
  globalWorkerSettingsSchema,
} from "@/lib/validation/adminSchemas";

describe("globalWorkerSettingsSchema (APC-56)", () => {
  const numericFields = [
    {
      field: "maxExtractionRetries",
      min: 1,
      max: 5,
      message: GLOBAL_WORKER_SETTING_MESSAGES.maxExtractionRetries,
    },
    {
      field: "globalScrapeInterval",
      min: 5,
      max: 1440,
      message: GLOBAL_WORKER_SETTING_MESSAGES.globalScrapeInterval,
    },
    {
      field: "rateLimitDelay",
      min: 100,
      max: 10000,
      message: GLOBAL_WORKER_SETTING_MESSAGES.rateLimitDelay,
    },
    {
      field: "maxConcurrency",
      min: 1,
      max: 10,
      message: GLOBAL_WORKER_SETTING_MESSAGES.maxConcurrency,
    },
    {
      field: "classifierConcurrency",
      min: 1,
      max: 10,
      message: GLOBAL_WORKER_SETTING_MESSAGES.classifierConcurrency,
    },
    {
      field: "jobRetentionDays",
      min: 1,
      max: 365,
      message: GLOBAL_WORKER_SETTING_MESSAGES.jobRetentionDays,
    },
  ] as const;

  describe.each(numericFields)(
    "$field ($min..$max)",
    ({ field, min, max, message }) => {
      it("accepts min, max, and canonical numeric string inputs", () => {
        const minRes = globalWorkerSettingsSchema.safeParse({ [field]: min });
        expect(minRes.success).toBe(true);
        if (minRes.success) expect(minRes.data[field]).toBe(min);

        const maxRes = globalWorkerSettingsSchema.safeParse({ [field]: max });
        expect(maxRes.success).toBe(true);
        if (maxRes.success) expect(maxRes.data[field]).toBe(max);

        const padded = ` 0${min} `;
        const paddedRes = globalWorkerSettingsSchema.safeParse({
          [field]: padded,
        });
        expect(paddedRes.success).toBe(true);
        if (paddedRes.success) expect(paddedRes.data[field]).toBe(min);

        const wholeDecimalRes = globalWorkerSettingsSchema.safeParse({
          [field]: `${min}.0`,
        });
        expect(wholeDecimalRes.success).toBe(true);
        if (wholeDecimalRes.success) {
          expect(wholeDecimalRes.data[field]).toBe(min);
        }
      });

      it.each([
        min - 1,
        max + 1,
        min + 0.5,
        `${min}.5`,
        "abc",
        "",
        "   ",
        null,
        true,
        false,
        NaN,
        Infinity,
      ])("rejects invalid value %p with the field message", (badValue) => {
        const res = globalWorkerSettingsSchema.safeParse({ [field]: badValue });
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.error.issues[0]).toMatchObject({
            path: [field],
            message,
          });
        }
      });
    },
  );

  describe("userAgent", () => {
    it("accepts valid strings and trims leading/trailing spaces", () => {
      const res = globalWorkerSettingsSchema.safeParse({
        userAgent: "  ApplyCopilot/1.0 (+https://example.com)  ",
      });
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data.userAgent).toBe(
          "ApplyCopilot/1.0 (+https://example.com)",
        );
      }

      const maxLen = "A".repeat(500);
      const maxRes = globalWorkerSettingsSchema.safeParse({
        userAgent: maxLen,
      });
      expect(maxRes.success).toBe(true);
      if (maxRes.success) {
        expect(maxRes.data.userAgent).toBe(maxLen);
      }
    });

    it.each([
      "",
      "   ",
      "ApplyCopilot/1.0\r\nX-Injected: true",
      "ApplyCopilot/1.0\r\n",
      "ApplyCopilot/1.0\n",
      "ApplyCopilot/1.0\r",
      "ApplyCopilot\0Bot",
      "\tApplyCopilot/1.0",
      "ApplyCopilot/1.0\t",
      "ApplyCopilot\x1FBot",
      "ApplyCopilot\x7FBot",
      "A".repeat(501),
      123,
      null,
      true,
    ])("rejects invalid userAgent %p", (badUa) => {
      const res = globalWorkerSettingsSchema.safeParse({ userAgent: badUa });
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.issues[0]).toMatchObject({
          path: ["userAgent"],
          message: GLOBAL_WORKER_SETTING_MESSAGES.userAgent,
        });
      }
    });
  });

  describe("object, partial-update, unknown-key, and empty-payload semantics", () => {
    it("supports partial updates with a subset of recognized keys", () => {
      const res = globalWorkerSettingsSchema.safeParse({
        classifierConcurrency: " 05 ",
        jobRetentionDays: 30,
      });
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data).toEqual({
          classifierConcurrency: 5,
          jobRetentionDays: 30,
        });
      }
    });

    it("strips unrecognized keys when at least one valid setting is present", () => {
      const res = globalWorkerSettingsSchema.safeParse({
        maxConcurrency: 4,
        unknownKey: "should-be-ignored",
        anotherUnknown: 999,
      });
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data).toEqual({ maxConcurrency: 4 });
        expect("unknownKey" in res.data).toBe(false);
      }
    });

    it.each([null, [], "string-body", 123, true])(
      "rejects non-object payload %p with root error",
      (nonObject) => {
        const res = globalWorkerSettingsSchema.safeParse(nonObject);
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.error.issues[0]).toMatchObject({
            path: [],
            message: GLOBAL_WORKER_SETTING_MESSAGES.bodyMustBeObject,
          });
        }
      },
    );

    it.each([{}, { unknownOnly: "ignored" }, { maxConcurrency: undefined }])(
      "rejects empty or unrecognized-only payload %p",
      (emptyPayload) => {
        const res = globalWorkerSettingsSchema.safeParse(emptyPayload);
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.error.issues[0]).toMatchObject({
            path: [],
            message: GLOBAL_WORKER_SETTING_MESSAGES.atLeastOneSetting,
          });
        }
      },
    );
  });
});
