import { NextResponse } from "next/server";
import { AIServiceUnavailableError } from "@/lib/ai/aiClient";
import {
  AiRateLimitExceededError,
  assertAiRateLimit,
} from "@/lib/ai/aiRateLimit";
import { auth } from "@/lib/auth/auth";
import { logger } from "@/lib/logging/logger";
import { ManualJobExtractSchema } from "@/lib/validation/manualJobSchema";
import { extractManualJobDetails } from "@/services/manualJobExtractService";

/**
 * POST /api/jobs/manual/extract — Extract structured JobFacts and optional
 * title/company suggestions from a pasted job description without persisting.
 */
export async function POST(req: Request) {
  let userId: string | undefined;
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    userId = session.user.id;

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

    const parsed = ManualJobExtractSchema.safeParse(body);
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

    await assertAiRateLimit(userId, "manual_job_extract", 30);

    const result = await extractManualJobDetails(parsed.data);
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    if (error instanceof AiRateLimitExceededError) {
      return NextResponse.json({ error: error.message }, { status: 429 });
    }
    if (error instanceof AIServiceUnavailableError) {
      logger.warn("manual_job_extract_failed", {
        userId,
        errorCategory: "AIServiceUnavailableError",
      });
      return NextResponse.json({ error: error.message }, { status: 503 });
    }

    logger.error("manual_job_extract_failed", {
      userId,
      errorCategory: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
