import { NextResponse } from "next/server";
import { resolveAuthenticatedUser } from "@/lib/auth/resolveRequestUser";
import { logger } from "@/lib/logging/logger";
import { ExternalJobImportBatchSchema } from "@/lib/validation/externalJobSchemas";
import { importExternalJobs } from "@/services/externalJobImportService";

export const MAX_IMPORT_BODY_BYTES = 2 * 1024 * 1024; // 2 MB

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
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (!authUser.profileId) {
      return NextResponse.json(
        { error: "Profile not initialized" },
        { status: 400 },
      );
    }

    const rawBody = await req.text();
    if (Buffer.byteLength(rawBody, "utf8") > MAX_IMPORT_BODY_BYTES) {
      return NextResponse.json({ error: "Payload too large" }, { status: 413 });
    }

    let body: unknown;
    try {
      body = JSON.parse(rawBody);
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
