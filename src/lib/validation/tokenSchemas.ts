import { z } from "zod";

export const MAX_API_TOKEN_TTL_DAYS = 365;
const MAX_API_TOKEN_TTL_MS = MAX_API_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;

/**
 * Schema for POST /api/tokens request body.
 * Validates label (1-100 trimmed chars) and expiresAt (ISO-8601 datetime
 * strictly in the future and at most 365 days ahead).
 */
export const CreateTokenSchema = z.object({
  label: z
    .string()
    .trim()
    .min(1, "Token label is required")
    .max(100, "Token label must be at most 100 characters"),
  expiresAt: z
    .string()
    .trim()
    .datetime({
      offset: true,
      message: "Expiration date must be a valid ISO-8601 datetime",
    })
    .superRefine((value, ctx) => {
      const expiresMs = Date.parse(value);
      const nowMs = Date.now();
      if (Number.isNaN(expiresMs) || expiresMs <= nowMs) {
        ctx.addIssue({
          code: "custom",
          message: "Expiration date must be strictly in the future",
        });
        return;
      }
      if (expiresMs > nowMs + MAX_API_TOKEN_TTL_MS) {
        ctx.addIssue({
          code: "custom",
          message: `Expiration date must be within ${MAX_API_TOKEN_TTL_DAYS} days`,
        });
      }
    }),
});

export type CreateTokenInput = z.infer<typeof CreateTokenSchema>;
