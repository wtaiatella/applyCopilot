import { NextResponse } from "next/server";
import { auth } from "@/lib/auth/auth";
import { prisma } from "@/lib/db/prisma";
import {
  isJobAccessibleToProfile,
  logExternalJobAccessDenied,
} from "@/lib/jobs/jobAccess";
import { logger } from "@/lib/logging/logger";

interface Params {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/jobs/[id]/cv — status read-path for the sidebar hub (FR-19, AC.12).
 *
 * Scoped to the authenticated user's own Profile: no CV exists for this job → "not_started";
 * CV.status DRAFT → "draft"; CV.status APPLIED → "applied".
 */
export async function GET(_req: Request, props: Params) {
  try {
    const { id: jobListingId } = await props.params;
    const session = await auth();
    if (!session || !session.user || !session.user.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const userId = session.user.id;

    const [job, profile] = await Promise.all([
      prisma.jobListing.findUnique({
        where: { id: jobListingId },
        select: { id: true, origin: true, createdByProfileId: true },
      }),
      prisma.userProfile.findUnique({ where: { userId } }),
    ]);

    if (!job) {
      return NextResponse.json(
        { error: "Job listing not found" },
        { status: 404 },
      );
    }

    if (!profile) {
      if (job.origin === "SCRAPED") {
        return NextResponse.json({ status: "not_started", cvId: null });
      }
      logExternalJobAccessDenied(null, jobListingId, job.origin);
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    if (!isJobAccessibleToProfile(job, profile.id)) {
      logExternalJobAccessDenied(profile.id, jobListingId, job.origin);
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const cv = await prisma.cV.findFirst({
      where: { profileId: profile.id, jobListingId },
      select: { id: true, status: true },
    });

    if (!cv) {
      return NextResponse.json({ status: "not_started", cvId: null });
    }

    return NextResponse.json({
      status: cv.status === "APPLIED" ? "applied" : "draft",
      cvId: cv.id,
    });
  } catch (error) {
    logger.error("Failed to fetch CV status for job", { error });
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
