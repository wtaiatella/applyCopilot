import { NextResponse } from "next/server";
import { auth } from "@/lib/auth/auth";
import { logger } from "@/lib/logging/logger";
import { ManualJobSaveSchema } from "@/lib/validation/manualJobSchema";
import {
  ManualJobForbiddenError,
  ManualJobNotFoundError,
  ManualJobProfileNotFoundError,
  updateManualJob,
} from "@/services/manualJobService";

interface Params {
  params: Promise<{ id: string }>;
}

/**
 * PATCH /api/jobs/manual/[id] — Update an existing manual job listing owned by the
 * authenticated user (`portalId === "manual"` and `createdByProfileId === profile.id`),
 * refresh its embedding, and return the recalculated Stage-2 match score (`200 OK`).
 */
export async function PATCH(req: Request, props: Params) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

    const parsed = ManualJobSaveSchema.safeParse(body);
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

    const { id } = await props.params;
    const result = await updateManualJob(session.user.id, id, parsed.data);
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    if (
      error instanceof ManualJobNotFoundError ||
      error instanceof ManualJobProfileNotFoundError
    ) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    if (error instanceof ManualJobForbiddenError) {
      return NextResponse.json({ error: error.message }, { status: 403 });
    }
    logger.error("Failed to update manual job", {
      errorCategory: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
