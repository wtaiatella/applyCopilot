import { NextResponse } from "next/server";
import { auth } from "@/lib/auth/auth";
import { logger } from "@/lib/logging/logger";
import { revokeApiToken } from "@/services/apiTokenService";

interface Params {
  params: Promise<{ id: string }>;
}

/**
 * DELETE /api/tokens/[id] — Revoke a personal API token owned by the session user.
 * Strictly requires NextAuth session auth (Bearer API tokens are not accepted).
 */
export async function DELETE(_req: Request, props: Params) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id } = await props.params;
    const tokenId = typeof id === "string" ? id.trim() : "";
    if (!tokenId) {
      return NextResponse.json({ error: "Invalid token id" }, { status: 400 });
    }

    const revoked = await revokeApiToken(session.user.id, tokenId);
    if (!revoked) {
      return NextResponse.json({ error: "Token not found" }, { status: 404 });
    }

    return NextResponse.json({ token: revoked }, { status: 200 });
  } catch (error) {
    logger.error("Failed to revoke API token", {
      errorCategory: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
