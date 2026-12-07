import { prisma } from "@/lib/db/prisma";
import { makeTestEmail } from "@/lib/testing/test-data-marker";

export const DAY_MS = 24 * 60 * 60 * 1000;

export function daysAgo(days: number, extraMs = 0): Date {
  return new Date(Date.now() - days * DAY_MS - extraMs);
}

export function uniqueId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export async function createListing(opts: {
  portalId: string;
  postedAt?: Date | null;
  createdAt?: Date;
  label?: string;
}) {
  return prisma.jobListing.create({
    data: {
      portalId: opts.portalId,
      externalJobId: uniqueId(opts.label ?? "job"),
      title: opts.label ?? "Cleanup Fixture Job",
      company: "Fixture Co",
      url: `https://jobs.example.com/${uniqueId("u")}`,
      postedAt: opts.postedAt ?? null,
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
    },
  });
}

/** Creates an `@example.com` marker user with a profile. Deleting the user cascades its engagement rows. */
export async function createFixtureUser(prefix: string) {
  const user = await prisma.user.create({
    data: {
      email: makeTestEmail(prefix),
      password: "hashedpassword123",
      profile: { create: { firstName: "Cleanup", lastName: "Fixture" } },
    },
    include: { profile: true },
  });
  return { userId: user.id, profileId: user.profile!.id };
}

export type EngagementKind = "favorite" | "analysis" | "application" | "cv";

export async function engageListing(
  kind: EngagementKind,
  profileId: string,
  jobListingId: string,
) {
  if (kind === "favorite") {
    return prisma.jobFavorite.create({ data: { profileId, jobListingId } });
  }
  if (kind === "analysis") {
    return prisma.jobAnalysis.create({
      data: { profileId, jobId: jobListingId, justification: "fixture" },
    });
  }
  const cv = await prisma.cV.create({
    data: {
      profileId,
      jobListingId,
      name: "Fixture CV",
      snapshotData: {},
    },
  });
  if (kind === "application") {
    return prisma.application.create({
      data: { cvId: cv.id, profileId, jobListingId },
    });
  }
  return cv;
}
