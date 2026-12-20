import { z } from "zod";
import { canonicalizeJobUrl } from "@/lib/jobs/urlNormalizer";

export const MAX_EXTERNAL_IMPORT_BATCH_SIZE = 200;
export const DEFAULT_EXTERNAL_JOB_TITLE = "Untitled Position";
export const DEFAULT_EXTERNAL_JOB_COMPANY = "Unknown Company";

function emptyToNull(value: unknown): unknown {
  if (typeof value === "string" && value.trim() === "") {
    return null;
  }
  return value;
}

function defaultIfBlank(fallback: string) {
  return (value: unknown): unknown => {
    if (value === undefined || value === null) {
      return fallback;
    }
    if (typeof value === "string" && value.trim() === "") {
      return fallback;
    }
    return value;
  };
}

/**
 * Batch-level schema for POST /api/jobs/import.
 * Validates `items` is a non-empty array of at most 200 entries;
 * individual items are validated independently so invalid items
 * do not abort valid ones in the same batch.
 */
export const ExternalJobImportBatchSchema = z.object({
  items: z
    .array(z.unknown(), {
      error: "items must be an array of job postings",
    })
    .min(1, "items must contain at least 1 job posting")
    .max(
      MAX_EXTERNAL_IMPORT_BATCH_SIZE,
      `Batch size cannot exceed ${MAX_EXTERNAL_IMPORT_BATCH_SIZE} items`,
    ),
});

export type ExternalJobImportBatchInput = z.infer<
  typeof ExternalJobImportBatchSchema
>;

/**
 * Per-item schema for an externally discovered job posting.
 */
export const ExternalJobItemSchema = z
  .object({
    url: z
      .string({ error: "Posting URL is required" })
      .trim()
      .min(1, "Posting URL is required")
      .max(2048, "Posting URL must be at most 2048 characters")
      .refine(
        (u) => canonicalizeJobUrl(u) !== null,
        "Invalid or unsupported posting URL (must be http:// or https://)",
      ),
    description: z
      .string({ error: "Job description is required" })
      .trim()
      .min(20, "Job description must be at least 20 characters")
      .max(50000, "Job description must be at most 50,000 characters"),
    title: z.preprocess(
      defaultIfBlank(DEFAULT_EXTERNAL_JOB_TITLE),
      z.string().trim().min(1).max(300),
    ),
    company: z.preprocess(
      defaultIfBlank(DEFAULT_EXTERNAL_JOB_COMPANY),
      z.string().trim().min(1).max(300),
    ),
    sourcePortal: z
      .preprocess(emptyToNull, z.string().trim().max(100).nullable())
      .optional()
      .default(null),
    externalJobId: z
      .preprocess(emptyToNull, z.string().trim().max(200).nullable())
      .optional()
      .default(null),
    location: z
      .preprocess(
        (val) => (val === null || val === undefined ? [] : val),
        z.array(z.string().trim().min(1).max(200)).max(20),
      )
      .optional()
      .default([]),
    locationType: z
      .preprocess(emptyToNull, z.string().trim().max(50).nullable())
      .optional()
      .default(null),
    jobType: z
      .preprocess(emptyToNull, z.string().trim().max(50).nullable())
      .optional()
      .default(null),
    experienceLevel: z
      .preprocess(emptyToNull, z.string().trim().max(50).nullable())
      .optional()
      .default(null),
    postedAt: z
      .preprocess(
        emptyToNull,
        z
          .string()
          .trim()
          .refine(
            (val) => !Number.isNaN(Date.parse(val)),
            "postedAt must be a valid ISO-8601 date",
          )
          .transform((val) => new Date(val))
          .nullable(),
      )
      .optional()
      .default(null),
    salaryMin: z
      .number()
      .finite()
      .nonnegative()
      .nullable()
      .optional()
      .default(null),
    salaryMax: z
      .number()
      .finite()
      .nonnegative()
      .nullable()
      .optional()
      .default(null),
    currency: z
      .preprocess(emptyToNull, z.string().trim().max(10).nullable())
      .optional()
      .default(null),
    salaryPeriod: z
      .enum(["HOURLY", "MONTHLY", "YEARLY"])
      .nullable()
      .optional()
      .default(null),
  })
  .superRefine((data, ctx) => {
    if (
      data.salaryMin !== null &&
      data.salaryMax !== null &&
      data.salaryMax < data.salaryMin
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["salaryMax"],
        message: "salaryMax must be greater than or equal to salaryMin",
      });
    }
  });

export type ExternalJobItemInput = z.infer<typeof ExternalJobItemSchema>;
