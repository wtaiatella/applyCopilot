import { NextResponse } from "next/server";
import { auth } from "@/lib/auth/auth";
import { logger } from "@/lib/logging/logger";
import { UnsafeUrlError } from "@/lib/scraper/ssrfGuard";
import { ManualJobScrapeSchema } from "@/lib/validation/manualJobSchema";
import { scrapeManualJobUrl } from "@/services/manualJobScrapeService";

/**
 * POST /api/jobs/manual/scrape — Scrape a public job posting URL with
 * SSRF protection, robots.txt compliance, and structured fallback (`200`).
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

    const parsed = ManualJobScrapeSchema.safeParse(body);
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

    const result = await scrapeManualJobUrl(parsed.data.url);
    if (!result.ok) {
      logger.warn("manual_job_scrape_failed", {
        userId,
        reason: result.reason,
      });
    }

    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    if (error instanceof UnsafeUrlError) {
      logger.warn("manual_job_scrape_failed", {
        userId,
        reason: "UNSAFE_URL",
      });
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    logger.error("Failed to scrape manual job URL", {
      userId,
      errorCategory: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
