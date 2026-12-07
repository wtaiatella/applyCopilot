import { z } from "zod";

export const skillThresholdSchema = z.object({
  threshold: z.number().int().min(0).max(100),
});

export type SkillThresholdSchemaInput = z.infer<typeof skillThresholdSchema>;

export const JOB_RETENTION_DAYS_MESSAGE =
  "Retention must be a whole number of days between 1 and 365";

export const GLOBAL_WORKER_SETTING_MESSAGES = {
  maxExtractionRetries:
    "Max extraction retries must be a whole number between 1 and 5",
  globalScrapeInterval:
    "Global scrape interval must be a whole number of minutes between 5 and 1440",
  rateLimitDelay:
    "Rate limit delay must be a whole number of milliseconds between 100 and 10000",
  maxConcurrency: "Max concurrency must be a whole number between 1 and 10",
  classifierConcurrency:
    "Classification concurrency must be a whole number between 1 and 10",
  jobRetentionDays: JOB_RETENTION_DAYS_MESSAGE,
  userAgent:
    "User-Agent must be a non-empty single-line string up to 500 characters with no control characters",
  bodyMustBeObject: "Request body must be a JSON object",
  atLeastOneSetting: "At least one global worker setting must be provided",
} as const;

const createBoundedIntSchema = (min: number, max: number, message: string) =>
  z
    .union(
      [
        z.number(),
        z
          .string()
          .trim()
          .regex(/^-?\d+(\.\d+)?$/, { error: message }),
      ],
      {
        error: message,
      },
    )
    .transform((v) => (typeof v === "string" ? Number(v) : v))
    .pipe(
      z
        .number({ error: message })
        .int({ error: message })
        .min(min, { error: message })
        .max(max, { error: message }),
    );

const hasControlCharacters = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
};

const userAgentSchema = z
  .string({ error: GLOBAL_WORKER_SETTING_MESSAGES.userAgent })
  .refine((val) => !hasControlCharacters(val), {
    error: GLOBAL_WORKER_SETTING_MESSAGES.userAgent,
  })
  .transform((val) => val.trim())
  .pipe(
    z
      .string({ error: GLOBAL_WORKER_SETTING_MESSAGES.userAgent })
      .min(1, { error: GLOBAL_WORKER_SETTING_MESSAGES.userAgent })
      .max(500, { error: GLOBAL_WORKER_SETTING_MESSAGES.userAgent }),
  );

export const jobRetentionDaysSchema = createBoundedIntSchema(
  1,
  365,
  JOB_RETENTION_DAYS_MESSAGE,
);

export const globalWorkerSettingsSchema = z
  .object(
    {
      maxExtractionRetries: createBoundedIntSchema(
        1,
        5,
        GLOBAL_WORKER_SETTING_MESSAGES.maxExtractionRetries,
      ).optional(),
      globalScrapeInterval: createBoundedIntSchema(
        5,
        1440,
        GLOBAL_WORKER_SETTING_MESSAGES.globalScrapeInterval,
      ).optional(),
      rateLimitDelay: createBoundedIntSchema(
        100,
        10000,
        GLOBAL_WORKER_SETTING_MESSAGES.rateLimitDelay,
      ).optional(),
      maxConcurrency: createBoundedIntSchema(
        1,
        10,
        GLOBAL_WORKER_SETTING_MESSAGES.maxConcurrency,
      ).optional(),
      classifierConcurrency: createBoundedIntSchema(
        1,
        10,
        GLOBAL_WORKER_SETTING_MESSAGES.classifierConcurrency,
      ).optional(),
      jobRetentionDays: jobRetentionDaysSchema.optional(),
      userAgent: userAgentSchema.optional(),
    },
    { error: GLOBAL_WORKER_SETTING_MESSAGES.bodyMustBeObject },
  )
  .refine(
    (obj) => Object.values(obj).some((value) => value !== undefined),
    { error: GLOBAL_WORKER_SETTING_MESSAGES.atLeastOneSetting },
  );

export type GlobalWorkerSettingsInput = z.infer<
  typeof globalWorkerSettingsSchema
>;
