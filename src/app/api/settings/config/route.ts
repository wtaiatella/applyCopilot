import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth/auth";
import { prisma } from "@/lib/db/prisma";
import { logger } from "@/lib/logging/logger";
import { getRetentionDays } from "@/services/jobCleanupService";
import {
  globalWorkerSettingsSchema,
  type GlobalWorkerSettingsInput,
} from "@/lib/validation/adminSchemas";

export const dynamic = "force-dynamic";

const SETTING_TO_CONFIG_KEY: Record<keyof GlobalWorkerSettingsInput, string> = {
  globalScrapeInterval: "SCRAPER_GLOBAL_INTERVAL",
  maxConcurrency: "SCRAPER_MAX_CONCURRENCY",
  classifierConcurrency: "CLASSIFIER_CONCURRENCY",
  rateLimitDelay: "SCRAPER_RATE_LIMIT_DELAY",
  maxExtractionRetries: "SCRAPER_MAX_RETRIES",
  userAgent: "SCRAPER_USER_AGENT",
  jobRetentionDays: "SCRAPER_JOB_RETENTION_DAYS",
};

export async function GET() {
  const session = await auth();
  if (!session?.user || session.user.role !== "ADMIN") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const configs = await prisma.systemConfig.findMany({
      where: {
        key: {
          in: [
            "SCRAPER_GLOBAL_INTERVAL",
            "SCRAPER_MAX_CONCURRENCY",
            "CLASSIFIER_CONCURRENCY",
            "SCRAPER_RATE_LIMIT_DELAY",
            "SCRAPER_MAX_RETRIES",
            "SCRAPER_USER_AGENT",
          ],
        },
      },
    });

    const configMap = new Map(configs.map((c) => [c.key, c.value]));
    const parsedClassifierConcurrency = parseInt(
      configMap.get("CLASSIFIER_CONCURRENCY") || "3",
      10,
    );

    return NextResponse.json({
      globalScrapeInterval: parseInt(configMap.get("SCRAPER_GLOBAL_INTERVAL") || "360"),
      maxConcurrency: parseInt(configMap.get("SCRAPER_MAX_CONCURRENCY") || "3"),
      classifierConcurrency:
        Number.isNaN(parsedClassifierConcurrency) || parsedClassifierConcurrency < 1
          ? 3
          : parsedClassifierConcurrency,
      rateLimitDelay: parseInt(configMap.get("SCRAPER_RATE_LIMIT_DELAY") || "1000"),
      maxExtractionRetries: parseInt(configMap.get("SCRAPER_MAX_RETRIES") || "3"),
      userAgent: configMap.get("SCRAPER_USER_AGENT") || "ApplyCopilot/1.0",
      jobRetentionDays: await getRetentionDays(),
    });
  } catch (error: unknown) {
    logger.error("Failed to load global worker settings", {
      error,
      userId: session.user.id,
    });
    return NextResponse.json(
      { error: "Failed to load global worker settings" },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user || session.user.role !== "ADMIN") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON body" },
        { status: 400 },
      );
    }

    const parsed = globalWorkerSettingsSchema.safeParse(body);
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

    const updates = (
      Object.entries(parsed.data) as [
        keyof GlobalWorkerSettingsInput,
        number | string | undefined,
      ][]
    )
      .filter(([, value]) => value !== undefined)
      .map(([field, value]) => ({
        key: SETTING_TO_CONFIG_KEY[field],
        value: String(value),
      }));

    await prisma.$transaction(async (tx) => {
      for (const update of updates) {
        await tx.systemConfig.upsert({
          where: { key: update.key },
          update: { value: update.value },
          create: { key: update.key, value: update.value },
        });
      }
    });

    logger.info("Global worker settings updated by admin", {
      userId: session.user.id,
      email: session.user.email,
      updatedKeys: updates.map((u) => u.key),
    });

    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    logger.error("Failed to update global worker settings", {
      error,
      userId: session.user.id,
    });
    return NextResponse.json(
      { error: "Failed to update global worker settings" },
      { status: 500 },
    );
  }
}
