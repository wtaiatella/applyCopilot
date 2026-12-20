import { NextResponse } from "next/server";
import { auth } from "@/lib/auth/auth";
import { checkRateLimit } from "@/lib/auth/rateLimit";
import { logger } from "@/lib/logging/logger";
import { CreateTokenSchema } from "@/lib/validation/tokenSchemas";
import { createApiToken, listApiTokens } from "@/services/apiTokenService";

const TOKEN_CREATE_RATE_LIMIT = 20;
const TOKEN_CREATE_WINDOW_MS = 15 * 60 * 1000;

/**
 * GET /api/tokens — List personal API token metadata for the session user.
 * Strictly requires NextAuth session auth (Bearer API tokens are not accepted).
 */
export async function GET() {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const tokens = await listApiTokens(session.user.id);
    return NextResponse.json({ tokens }, { status: 200 });
  } catch (error) {
    logger.error("Failed to list API tokens", {
      errorCategory: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}

/**
 * POST /api/tokens — Create a new personal API token for the session user.
 * Returns the plaintext token once in the 201 response.
 */
export async function POST(req: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const rateLimit = checkRateLimit(
      `tokens:create:${session.user.id}`,
      TOKEN_CREATE_RATE_LIMIT,
      TOKEN_CREATE_WINDOW_MS,
    );
    if (!rateLimit.allowed) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

    const parsed = CreateTokenSchema.safeParse(body);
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

    const created = await createApiToken(session.user.id, parsed.data);
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    logger.error("Failed to create API token", {
      errorCategory: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
