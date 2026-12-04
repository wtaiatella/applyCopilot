import { z } from "zod";

export const skillThresholdSchema = z.object({
  threshold: z.number().int().min(0).max(100),
});

export type SkillThresholdSchemaInput = z.infer<typeof skillThresholdSchema>;

export const JOB_RETENTION_DAYS_MESSAGE =
  "Retention must be a whole number of days between 1 and 365";

export const jobRetentionDaysSchema = z
  .union(
    [
      z.number(),
      z
        .string()
        .trim()
        .regex(/^-?\d+(\.\d+)?$/, { error: JOB_RETENTION_DAYS_MESSAGE }),
    ],
    {
      error: JOB_RETENTION_DAYS_MESSAGE,
    },
  )
  .transform((v) => (typeof v === "string" ? Number(v) : v))
  .pipe(
    z
      .number({ error: JOB_RETENTION_DAYS_MESSAGE })
      .int({ error: JOB_RETENTION_DAYS_MESSAGE })
      .min(1, { error: JOB_RETENTION_DAYS_MESSAGE })
      .max(365, { error: JOB_RETENTION_DAYS_MESSAGE }),
  );
