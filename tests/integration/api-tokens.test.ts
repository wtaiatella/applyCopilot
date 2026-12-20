/**
 * @jest-environment node
 */
import "dotenv/config";
import { assertSafeTestDb } from "./helpers/assert-safe-test-db";
import { prisma, pool } from "@/lib/db/prisma";
import { auth } from "@/lib/auth/auth";
import { resetRateLimiter } from "@/lib/auth/rateLimit";
import {
  GET as getTokensRoute,
  POST as createTokenRoute,
} from "@/app/api/tokens/route";
import { DELETE as revokeTokenRoute } from "@/app/api/tokens/[id]/route";
import { resolveAuthenticatedUser } from "@/lib/auth/resolveRequestUser";
import { hashApiToken } from "@/services/apiTokenService";
import { makeTestEmail, safeCleanup } from "./helpers/test-fixtures";

jest.mock("@/lib/auth/auth", () => ({
  auth: jest.fn(),
}));

const mockAuth = auth as unknown as jest.Mock;

describe("Personal API Tokens Lifecycle & Auth Resolution (APC-59, T013)", () => {
  const userIds: string[] = [];

  beforeAll(() => {
    assertSafeTestDb();
  });

  afterEach(async () => {
    jest.clearAllMocks();
    resetRateLimiter();
    await safeCleanup("api-tokens.test.ts afterEach", async () => {
      if (userIds.length > 0) {
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      }
    });
    userIds.length = 0;
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await pool.end();
  });

  async function createTestUser(prefix: string) {
    const user = await prisma.user.create({
      data: {
        email: makeTestEmail(prefix),
        password: "hashedpassword123",
        profile: {
          create: {
            firstName: "Token",
            lastName: "Tester",
          },
        },
      },
      include: { profile: true },
    });
    userIds.push(user.id);
    return user;
  }

  it("enforces session-only auth on GET, POST, DELETE /api/tokens", async () => {
    mockAuth.mockResolvedValue(null);

    const getRes = await getTokensRoute();
    expect(getRes.status).toBe(401);

    const postRes = await createTokenRoute(
      new Request("http://localhost:3100/api/tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: "Test",
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        }),
      }),
    );
    expect(postRes.status).toBe(401);

    const delRes = await revokeTokenRoute(
      new Request("http://localhost:3100/api/tokens/tok_123", {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: "tok_123" }) },
    );
    expect(delRes.status).toBe(401);
  });

  it("creates token with one-time plaintext reveal, lists metadata without hash, and revokes", async () => {
    const userA = await createTestUser("token-a");
    const userB = await createTestUser("token-b");

    mockAuth.mockResolvedValue({ user: { id: userA.id, email: userA.email } });

    const futureIso = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const createRes = await createTokenRoute(
      new Request("http://localhost:3100/api/tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: "CI Importer",
          expiresAt: futureIso,
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const createdBody = await createRes.json();

    expect(createdBody.plaintextToken).toMatch(/^apc_/);
    expect(createdBody.token.label).toBe("CI Importer");
    expect(createdBody.token.status).toBe("active");
    expect(createdBody.token.tokenHash).toBeUndefined();

    // Verify DB stores only SHA-256 hash
    const dbRecord = await prisma.apiToken.findUnique({
      where: { id: createdBody.token.id },
    });
    expect(dbRecord).not.toBeNull();
    expect(dbRecord?.tokenHash).toBe(hashApiToken(createdBody.plaintextToken));
    expect(dbRecord?.tokenHash).not.toBe(createdBody.plaintextToken);

    // GET /api/tokens omits plaintext and hash
    const listRes = await getTokensRoute();
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json();
    expect(listBody.tokens).toHaveLength(1);
    expect(listBody.tokens[0].id).toBe(createdBody.token.id);
    expect(listBody.tokens[0].plaintextToken).toBeUndefined();
    expect(listBody.tokens[0].tokenHash).toBeUndefined();

    // Bearer token cannot access session-only /api/tokens even if valid
    mockAuth.mockResolvedValue(null);
    const bearerListRes = await getTokensRoute();
    expect(bearerListRes.status).toBe(401);

    // Cross-user revoke returns 404
    mockAuth.mockResolvedValue({ user: { id: userB.id, email: userB.email } });
    const crossRevokeRes = await revokeTokenRoute(
      new Request(`http://localhost:3100/api/tokens/${createdBody.token.id}`, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: createdBody.token.id }) },
    );
    expect(crossRevokeRes.status).toBe(404);

    // Owner revoke succeeds
    mockAuth.mockResolvedValue({ user: { id: userA.id, email: userA.email } });
    const revokeRes = await revokeTokenRoute(
      new Request(`http://localhost:3100/api/tokens/${createdBody.token.id}`, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: createdBody.token.id }) },
    );
    expect(revokeRes.status).toBe(200);
    const revokeBody = await revokeRes.json();
    expect(revokeBody.token.status).toBe("revoked");
    expect(revokeBody.token.revokedAt).not.toBeNull();
  });

  it("validates token creation input and rejects past or >365d expiration", async () => {
    const user = await createTestUser("token-val");
    mockAuth.mockResolvedValue({ user: { id: user.id, email: user.email } });

    const pastRes = await createTokenRoute(
      new Request("http://localhost:3100/api/tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: "Expired",
          expiresAt: new Date(Date.now() - 60_000).toISOString(),
        }),
      }),
    );
    expect(pastRes.status).toBe(400);

    const tooFarRes = await createTokenRoute(
      new Request("http://localhost:3100/api/tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: "TooFar",
          expiresAt: new Date(Date.now() + 400 * 86_400_000).toISOString(),
        }),
      }),
    );
    expect(tooFarRes.status).toBe(400);
  });

  it("resolveAuthenticatedUser supports active Bearer tokens and rejects missing, malformed, expired, and revoked tokens", async () => {
    const user = await createTestUser("token-resolve");
    mockAuth.mockResolvedValue({ user: { id: user.id, email: user.email } });

    const createRes = await createTokenRoute(
      new Request("http://localhost:3100/api/tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: "Extension",
          expiresAt: new Date(Date.now() + 10 * 86_400_000).toISOString(),
        }),
      }),
    );
    const { token, plaintextToken } = await createRes.json();

    // Clear session so only Bearer token can authenticate
    mockAuth.mockResolvedValue(null);

    const validResolved = await resolveAuthenticatedUser(
      new Request("http://localhost:3100/api/jobs/import", {
        method: "POST",
        headers: { Authorization: `Bearer ${plaintextToken}` },
      }),
      { allowApiToken: true },
    );
    expect(validResolved).toEqual({
      userId: user.id,
      profileId: user.profile?.id,
      authMethod: "api_token",
      tokenId: token.id,
    });

    const updatedRecord = await prisma.apiToken.findUnique({
      where: { id: token.id },
    });
    expect(updatedRecord?.lastUsedAt).not.toBeNull();

    // Malformed / wrong prefix / unknown
    expect(
      await resolveAuthenticatedUser(
        new Request("http://localhost:3100/api/jobs/import", {
          headers: { Authorization: "Basic abc123" },
        }),
        { allowApiToken: true },
      ),
    ).toBeNull();

    expect(
      await resolveAuthenticatedUser(
        new Request("http://localhost:3100/api/jobs/import", {
          headers: { Authorization: "Bearer not_apc_token" },
        }),
        { allowApiToken: true },
      ),
    ).toBeNull();

    expect(
      await resolveAuthenticatedUser(
        new Request("http://localhost:3100/api/jobs/import", {
          headers: { Authorization: "Bearer apc_nonexistenttokenvalue123456" },
        }),
        { allowApiToken: true },
      ),
    ).toBeNull();

    // Revoked token rejected
    await prisma.apiToken.update({
      where: { id: token.id },
      data: { revokedAt: new Date() },
    });
    expect(
      await resolveAuthenticatedUser(
        new Request("http://localhost:3100/api/jobs/import", {
          headers: { Authorization: `Bearer ${plaintextToken}` },
        }),
        { allowApiToken: true },
      ),
    ).toBeNull();

    // Expired token rejected
    await prisma.apiToken.update({
      where: { id: token.id },
      data: {
        revokedAt: null,
        expiresAt: new Date(Date.now() - 10_000),
      },
    });
    expect(
      await resolveAuthenticatedUser(
        new Request("http://localhost:3100/api/jobs/import", {
          headers: { Authorization: `Bearer ${plaintextToken}` },
        }),
        { allowApiToken: true },
      ),
    ).toBeNull();
  });

  it("enforces 20/15m sliding-window rate limit (429) on POST /api/tokens and DELETE /api/tokens/[id] (T035)", async () => {
    const user = await createTestUser("token-ratelimit");
    mockAuth.mockResolvedValue({ user: { id: user.id } });

    // Exhaust 20 POST /api/tokens requests (invalid payload -> 400 after rate-limit check)
    for (let i = 0; i < 20; i++) {
      const res = await createTokenRoute(
        new Request("http://localhost:3100/api/tokens", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ label: "" }),
        }),
      );
      expect(res.status).toBe(400);
    }

    const postRateLimited = await createTokenRoute(
      new Request("http://localhost:3100/api/tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "" }),
      }),
    );
    expect(postRateLimited.status).toBe(429);

    // Exhaust 20 DELETE /api/tokens/[id] requests (nonexistent id -> 404 after rate-limit check)
    for (let i = 0; i < 20; i++) {
      const res = await revokeTokenRoute(
        new Request("http://localhost:3100/api/tokens/nonexistent", {
          method: "DELETE",
        }),
        { params: Promise.resolve({ id: "nonexistent" }) },
      );
      expect(res.status).toBe(404);
    }

    const deleteRateLimited = await revokeTokenRoute(
      new Request("http://localhost:3100/api/tokens/nonexistent", {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: "nonexistent" }) },
    );
    expect(deleteRateLimited.status).toBe(429);
  });
});
