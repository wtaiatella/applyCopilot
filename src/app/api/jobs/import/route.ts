import { NextResponse } from "next/server";
import { checkRateLimit } from "@/lib/auth/rateLimit";
import { resolveAuthenticatedUser } from "@/lib/auth/resolveRequestUser";
import { logger } from "@/lib/logging/logger";
import { ExternalJobImportBatchSchema } from "@/lib/validation/externalJobSchemas";
import { importExternalJobs } from "@/services/externalJobImportService";

export const MAX_IMPORT_BODY_BYTES = 2 * 1024 * 1024; // 2 MB
const IMPORT_USER_RATE_LIMIT = 30;
const IMPORT_USER_WINDOW_MS = 60 * 1000; // 1 minute
const IMPORT_FAILED_AUTH_RATE_LIMIT = 60;
const IMPORT_FAILED_AUTH_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

function getClientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get("x-real-ip")?.trim();
  return realIp || "unknown";
}

async function readRequestBodyWithLimit(
  req: Request,
  maxBytes: number,
): Promise<{ tooLarge: true } | { tooLarge: false; text: string }> {
  if (!req.body) {
    const text = await req.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      return { tooLarge: true };
    }
    return { tooLarge: false, text };
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return { tooLarge: true };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return {
    tooLarge: false,
    text: Buffer.concat(chunks, totalBytes).toString("utf8"),
  };
}

/**
 * POST /api/jobs/import — Batch import externally discovered job postings.
 * Accepts either `Authorization: Bearer apc_...` personal API tokens or a
 * NextAuth session cookie, binding all created listings privately to the
 * authenticated candidate's profile.
 */
export async function POST(req: Request) {
  try {
    const contentLengthHeader = req.headers.get("content-length");
    if (contentLengthHeader !== null) {
      const declaredBytes = Number(contentLengthHeader);
      if (
        Number.isFinite(declaredBytes) &&
        declaredBytes > MAX_IMPORT_BODY_BYTES
      ) {
        return NextResponse.json(
          { error: "Payload too large" },
          { status: 413 },
        );
      }
    }

    const authUser = await resolveAuthenticatedUser(req, {
      allowApiToken: true,
    });
    if (!authUser) {
      const clientIp = getClientIp(req);
      const failedAuthLimit = checkRateLimit(
        `jobs:import:failed-auth:${clientIp}`,
        IMPORT_FAILED_AUTH_RATE_LIMIT,
        IMPORT_FAILED_AUTH_WINDOW_MS,
      );
      if (!failedAuthLimit.allowed) {
        return NextResponse.json(
          { error: "Too many requests" },
          { status: 429 },
        );
      }
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const userLimit = checkRateLimit(
      `jobs:import:user:${authUser.userId}`,
      IMPORT_USER_RATE_LIMIT,
      IMPORT_USER_WINDOW_MS,
    );
    if (!userLimit.allowed) {
      logger.warn("external_job_import_rate_limited", {
        userId: authUser.userId,
        authMethod: authUser.authMethod,
      });
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }

    if (!authUser.profileId) {
      return NextResponse.json(
        { error: "Profile not initialized" },
        { status: 400 },
      );
    }

    const bodyResult = await readRequestBodyWithLimit(
      req,
      MAX_IMPORT_BODY_BYTES,
    );
    if (bodyResult.tooLarge) {
      return NextResponse.json({ error: "Payload too large" }, { status: 413 });
    }

    let body: unknown;
    try {
      body = JSON.parse(bodyResult.text);
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

    const parsed = ExternalJobImportBatchSchema.safeParse(body);
    if (!parsed.success) {
      const details = parsed.error.issues.map((err) => ({
        field: err.path.join("."),
        message: err.message,
      }));
      return NextResponse.json(
        { error: "Validation failed", details },
        { status: 400 },
      );
    }

    const result = await importExternalJobs(
      parsed.data.items,
      authUser.profileId,
      authUser.authMethod,
    );

    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    logger.error("Failed to import external jobs", {
      errorCategory: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
