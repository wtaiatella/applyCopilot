import { auth } from "@/lib/auth/auth";
import { prisma } from "@/lib/db/prisma";
import { logger } from "@/lib/logging/logger";
import { API_TOKEN_PREFIX, hashApiToken } from "@/services/apiTokenService";

export interface ResolvedRequestUser {
  userId: string;
  profileId: string | null;
  authMethod: "session" | "api_token";
  tokenId?: string;
}

export interface ResolveAuthOptions {
  allowApiToken?: boolean;
}

/**
 * Resolves the authenticated user (and their `UserProfile.id`, if initialized)
 * from either an `Authorization: Bearer apc_...` API token (when `allowApiToken`
 * is enabled) or a NextAuth session cookie.
 *
 * Returns `null` for missing, malformed, revoked, or expired credentials without
 * leaking token state.
 */
export async function resolveAuthenticatedUser(
  req: Request,
  options: ResolveAuthOptions = {},
): Promise<ResolvedRequestUser | null> {
  const { allowApiToken = false } = options;
  const authHeader = req.headers.get("authorization");

  if (allowApiToken && authHeader !== null) {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    const rawToken = match?.[1]?.trim() ?? "";

    if (!rawToken || !rawToken.startsWith(API_TOKEN_PREFIX)) {
      logger.warn("api_token_auth_failed", { reason: "missing_or_malformed" });
      return null;
    }

    const tokenHash = hashApiToken(rawToken);
    const tokenRecord = await prisma.apiToken.findUnique({
      where: { tokenHash },
      select: {
        id: true,
        userId: true,
        expiresAt: true,
        revokedAt: true,
        user: {
          select: {
            profile: {
              select: { id: true },
            },
          },
        },
      },
    });

    if (!tokenRecord) {
      logger.warn("api_token_auth_failed", { reason: "not_found" });
      return null;
    }

    if (tokenRecord.revokedAt !== null) {
      logger.warn("api_token_auth_failed", {
        reason: "revoked",
        tokenId: tokenRecord.id,
      });
      return null;
    }

    if (tokenRecord.expiresAt.getTime() <= Date.now()) {
      logger.warn("api_token_auth_failed", {
        reason: "expired",
        tokenId: tokenRecord.id,
      });
      return null;
    }

    await prisma.apiToken.update({
      where: { id: tokenRecord.id },
      data: { lastUsedAt: new Date() },
    });

    return {
      userId: tokenRecord.userId,
      profileId: tokenRecord.user.profile?.id ?? null,
      authMethod: "api_token",
      tokenId: tokenRecord.id,
    };
  }

  const session = await auth();
  if (!session?.user?.id) {
    return null;
  }

  const profile = await prisma.userProfile.findUnique({
    where: { userId: session.user.id },
    select: { id: true },
  });

  return {
    userId: session.user.id,
    profileId: profile?.id ?? null,
    authMethod: "session",
  };
}
