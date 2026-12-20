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
 * GET /api/jobs/[id] — fetch one job listing (used by CV Composer's Job Description tab
 * and ManualJobDrawer edit mode). Private manual jobs (`portalId === "manual"`) are
 * restricted to their creator (`createdByProfileId === profile.id`, returning `403` otherwise).
 */
export async function GET(_req: Request, props: Params) {
  try {
    const session = await auth();
    if (!session || !session.user || !session.user.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id } = await props.params;

    const [job, profile] = await Promise.all([
      prisma.jobListing.findUnique({
        where: { id },
        select: {
          id: true,
          portalId: true,
          origin: true,
          createdByProfileId: true,
          title: true,
          company: true,
          location: true,
          url: true,
          fullDescription: true,
          isFullDescriptionFetched: true,
          jobFacts: true,
          locationType: true,
          countries: true,
          jobType: true,
          experienceLevel: true,
          postedAt: true,
          salaryMin: true,
          salaryMax: true,
          currency: true,
          salaryPeriod: true,
        },
      }),
      prisma.userProfile.findUnique({
        where: { userId: session.user.id },
        select: { id: true },
      }),
    ]);

    if (!job) {
      return NextResponse.json(
        { error: "Job listing not found" },
        { status: 404 },
      );
    }

    const effectiveOrigin =
      job.origin ?? (job.portalId === "manual" ? "MANUAL" : "SCRAPED");

    if (
      !isJobAccessibleToProfile(
        {
          origin: effectiveOrigin,
          createdByProfileId: job.createdByProfileId,
        },
        profile?.id,
      )
    ) {
      logExternalJobAccessDenied(profile?.id, id, effectiveOrigin);
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const isOwner =
      (effectiveOrigin === "MANUAL" || effectiveOrigin === "EXTERNAL") &&
      Boolean(profile?.id) &&
      job.createdByProfileId === profile?.id;

    return NextResponse.json({
      ...job,
      isOwner,
    });
  } catch (error) {
    logger.error("Failed to fetch job listing", { error });
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
