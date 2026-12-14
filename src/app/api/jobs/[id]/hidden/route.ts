import { NextResponse } from "next/server";
import { auth } from "@/lib/auth/auth";
import { prisma } from "@/lib/db/prisma";
import { logger } from "@/lib/logging/logger";
import { HiddenSchema } from "@/lib/validation/applicationSchemas";

interface Params {
  params: Promise<{ id: string }>;
}

/**
 * PUT /api/jobs/[id]/hidden — idempotent per-profile Hide/Unhide set (FR-1, FR-2, FR-5, AC.8).
 *
 * `JobListing` is shared/global, so this route never requires ownership of it — only the
 * `JobHidden` row it writes is scoped to the caller's own `profileId`, always written/read
 * through `{ profileId, jobListingId }`. When hiding (`hidden: true`), any `JobFavorite`
 * row for the same `(profileId, jobListingId)` is atomically cleared inside `prisma.$transaction`.
 */
export async function PUT(req: Request, props: Params) {
  try {
    const { id: jobListingId } = await props.params;
    const session = await auth();
    if (!session || !session.user || !session.user.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const job = await prisma.jobListing.findUnique({
      where: { id: jobListingId },
      select: { id: true },
    });
    if (!job) {
      return NextResponse.json(
        { error: "Job listing not found" },
        { status: 404 },
      );
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

    const parsed = HiddenSchema.safeParse(body);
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

    const profile = await prisma.userProfile.findUnique({
      where: { userId: session.user.id },
      select: { id: true },
    });
    if (!profile) {
      return NextResponse.json(
        { error: "User profile not found. Please create a profile first." },
        { status: 400 },
      );
    }

    const profileId = profile.id;
    const { hidden } = parsed.data;
    let clearedFavorite = false;

    if (hidden) {
      clearedFavorite = await prisma.$transaction(async (tx) => {
        await tx.jobHidden.upsert({
          where: { profileId_jobListingId: { profileId, jobListingId } },
          create: { profileId, jobListingId },
          update: {},
        });
        const deletedFavorites = await tx.jobFavorite.deleteMany({
          where: { profileId, jobListingId },
        });
        return deletedFavorites.count > 0;
      });
      logger.info("job_hidden", { profileId, jobListingId, clearedFavorite });
    } else {
      await prisma.jobHidden.deleteMany({
        where: { profileId, jobListingId },
      });
      logger.info("job_unhidden", { profileId, jobListingId });
    }

    return NextResponse.json({ jobListingId, hidden, clearedFavorite });
  } catch (error) {
    logger.error("Failed to set job hidden state", { error });
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
