import crypto from "node:crypto";
import { prisma } from "@/lib/db/prisma";
import { logger } from "@/lib/logging/logger";
import type {
  ApiTokenDTO,
  ApiTokenStatus,
  CreateApiTokenResponse,
} from "@/types/import";
import type { CreateTokenInput } from "@/lib/validation/tokenSchemas";

export const API_TOKEN_PREFIX = "apc_";
const TOKEN_RANDOM_BYTES = 32;
const DISPLAY_PREFIX_LENGTH = 12;

interface ApiTokenMetadataRecord {
  id: string;
  label: string;
  tokenPrefix: string;
  expiresAt: Date;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
}

/**
 * Computes the SHA-256 hex digest of a plaintext API token.
 */
export function hashApiToken(plaintextToken: string): string {
  return crypto.createHash("sha256").update(plaintextToken).digest("hex");
}

/**
 * Computes the effective status of an API token from revocation and expiration timestamps.
 */
export function computeApiTokenStatus(
  record: { revokedAt: Date | null; expiresAt: Date },
  now: Date = new Date(),
): ApiTokenStatus {
  if (record.revokedAt !== null) {
    return "revoked";
  }
  if (record.expiresAt.getTime() <= now.getTime()) {
    return "expired";
  }
  return "active";
}

function toApiTokenDTO(
  record: ApiTokenMetadataRecord,
  now: Date = new Date(),
): ApiTokenDTO {
  return {
    id: record.id,
    label: record.label,
    tokenPrefix: record.tokenPrefix,
    expiresAt: record.expiresAt.toISOString(),
    revokedAt: record.revokedAt ? record.revokedAt.toISOString() : null,
    lastUsedAt: record.lastUsedAt ? record.lastUsedAt.toISOString() : null,
    createdAt: record.createdAt.toISOString(),
    status: computeApiTokenStatus(record, now),
  };
}

/**
 * Generates a 256-bit CSPRNG personal API token (`apc_...`), persists only its
 * SHA-256 hash, and returns the plaintext token once for copying.
 */
export async function createApiToken(
  userId: string,
  input: CreateTokenInput,
): Promise<CreateApiTokenResponse> {
  const randomPart = crypto
    .randomBytes(TOKEN_RANDOM_BYTES)
    .toString("base64url");
  const plaintextToken = `${API_TOKEN_PREFIX}${randomPart}`;
  const tokenPrefix = plaintextToken.slice(0, DISPLAY_PREFIX_LENGTH);
  const tokenHash = hashApiToken(plaintextToken);

  const created = await prisma.apiToken.create({
    data: {
      userId,
      label: input.label,
      tokenPrefix,
      tokenHash,
      expiresAt: new Date(input.expiresAt),
    },
    select: {
      id: true,
      label: true,
      tokenPrefix: true,
      expiresAt: true,
      revokedAt: true,
      lastUsedAt: true,
      createdAt: true,
    },
  });

  logger.info("api_token_created", {
    userId,
    tokenId: created.id,
    tokenPrefix: created.tokenPrefix,
    expiresAt: created.expiresAt.toISOString(),
  });

  return {
    token: toApiTokenDTO(created),
    plaintextToken,
  };
}

/**
 * Lists metadata for all API tokens belonging to `userId` (never returning hashes).
 */
export async function listApiTokens(userId: string): Promise<ApiTokenDTO[]> {
  const records = await prisma.apiToken.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      label: true,
      tokenPrefix: true,
      expiresAt: true,
      revokedAt: true,
      lastUsedAt: true,
      createdAt: true,
    },
  });

  const now = new Date();
  return records.map((record) => toApiTokenDTO(record, now));
}

/**
 * Revokes an API token owned by `userId`. Returns `null` if not found or owned by another user.
 */
export async function revokeApiToken(
  userId: string,
  tokenId: string,
): Promise<ApiTokenDTO | null> {
  const existing = await prisma.apiToken.findFirst({
    where: { id: tokenId, userId },
    select: {
      id: true,
      label: true,
      tokenPrefix: true,
      expiresAt: true,
      revokedAt: true,
      lastUsedAt: true,
      createdAt: true,
    },
  });

  if (!existing) {
    return null;
  }

  if (existing.revokedAt !== null) {
    return toApiTokenDTO(existing);
  }

  const updated = await prisma.apiToken.update({
    where: { id: existing.id },
    data: { revokedAt: new Date() },
    select: {
      id: true,
      label: true,
      tokenPrefix: true,
      expiresAt: true,
      revokedAt: true,
      lastUsedAt: true,
      createdAt: true,
    },
  });

  logger.info("api_token_revoked", {
    userId,
    tokenId: updated.id,
  });

  return toApiTokenDTO(updated);
}
