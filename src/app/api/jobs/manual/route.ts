import { NextResponse } from "next/server";
import { auth } from "@/lib/auth/auth";
import { logger } from "@/lib/logging/logger";
import { ManualJobSaveSchema } from "@/lib/validation/manualJobSchema";
import {
  createManualJob,
  ManualJobProfileNotFoundError,
} from "@/services/manualJobService";

/**
 * POST /api/jobs/manual — Atomically create a manual `JobListing` + `JobFavorite`
 * and return the synchronously calculated Stage-2 match score (`201 Created`).
 */
export async function POST(req: Request) {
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

    const result = await createManualJob(session.user.id, parsed.data);
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    if (error instanceof ManualJobProfileNotFoundError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    logger.error("Failed to create manual job", {
      errorCategory: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
