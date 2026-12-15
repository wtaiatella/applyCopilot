import { z } from "zod";
import { JobFactsSchema } from "@/lib/validation/jobFactsSchema";

/**
 * Normalizes empty/whitespace-only string inputs to `null` for optional URL fields
 * submitted from drawer forms.
 */
function emptyStringToNull(value: unknown): unknown {
  if (typeof value === "string" && value.trim() === "") {
    return null;
  }
  return value;
}

export const ManualJobScrapeSchema = z.object({
  url: z
    .string()
    .trim()
    .min(1, "URL is required")
    .url("Please enter a valid URL")
    .max(2048, "URL is too long")
    .refine((u) => /^https?:\/\//i.test(u), "URL must use http:// or https://"),
});

export type ManualJobScrapeInput = z.infer<typeof ManualJobScrapeSchema>;

export const ManualJobExtractSchema = z.object({
  fullDescription: z
    .string()
    .trim()
    .min(20, "Job description must be at least 20 characters")
    .max(50000, "Job description must be at most 50,000 characters"),
  title: z.string().trim().max(300).optional().nullable(),
  company: z.string().trim().max(300).optional().nullable(),
});

export type ManualJobExtractInput = z.infer<typeof ManualJobExtractSchema>;

export const ManualJobSaveSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, "Job title is required")
    .max(300, "Job title must be at most 300 characters"),
  company: z
    .string()
    .trim()
    .min(1, "Company is required")
    .max(300, "Company must be at most 300 characters"),
  url: z
    .preprocess(
      emptyStringToNull,
      z
        .string()
        .trim()
        .url("Please enter a valid URL")
        .max(2048)
        .refine(
          (u) => /^https?:\/\//i.test(u),
          "URL must use http:// or https://",
        )
        .nullable(),
    )
    .optional(),
  location: z
    .array(z.string().trim().min(1).max(200))
    .max(20)
    .optional()
    .default([]),
  fullDescription: z.string().max(50000).nullable().optional(),
  jobFacts: JobFactsSchema.nullable().optional(),
});

export type ManualJobSaveInput = z.infer<typeof ManualJobSaveSchema>;
