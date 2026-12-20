import {
  CreateTokenSchema,
  MAX_API_TOKEN_TTL_DAYS,
} from "@/lib/validation/tokenSchemas";
import {
  computeApiTokenStatus,
  createApiToken,
  hashApiToken,
  listApiTokens,
  revokeApiToken,
} from "@/services/apiTokenService";
import { prisma } from "@/lib/db/prisma";

jest.mock("@/lib/db/prisma", () => ({
  prisma: {
    apiToken: {
      create: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
  },
}));

const mockPrisma = prisma as unknown as {
  apiToken: {
    create: jest.Mock;
    findMany: jest.Mock;
    findFirst: jest.Mock;
    update: jest.Mock;
  };
};

describe("CreateTokenSchema", () => {
  it("accepts a trimmed label and valid future ISO-8601 datetime", () => {
    const future = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const parsed = CreateTokenSchema.safeParse({
      label: "  Chrome Extension  ",
      expiresAt: future,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.label).toBe("Chrome Extension");
    }
  });

  it("rejects empty or >100 char labels", () => {
    const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    expect(
      CreateTokenSchema.safeParse({ label: "   ", expiresAt: future }).success,
    ).toBe(false);
    expect(
      CreateTokenSchema.safeParse({
        label: "a".repeat(101),
        expiresAt: future,
      }).success,
    ).toBe(false);
  });

  it("rejects past dates and dates beyond 365 days", () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const tooFar = new Date(
      Date.now() + (MAX_API_TOKEN_TTL_DAYS + 2) * 24 * 60 * 60 * 1000,
    ).toISOString();

    expect(
      CreateTokenSchema.safeParse({ label: "Script", expiresAt: past }).success,
    ).toBe(false);
    expect(
      CreateTokenSchema.safeParse({ label: "Script", expiresAt: tooFar })
        .success,
    ).toBe(false);
  });
});

describe("apiTokenService", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("computeApiTokenStatus", () => {
    const now = new Date("2026-12-20T12:00:00.000Z");

    it("returns revoked when revokedAt is set", () => {
      expect(
        computeApiTokenStatus(
          {
            revokedAt: new Date("2026-12-19T00:00:00.000Z"),
            expiresAt: new Date("2027-01-01T00:00:00.000Z"),
          },
          now,
        ),
      ).toBe("revoked");
    });

    it("returns expired when expiresAt is <= now", () => {
      expect(
        computeApiTokenStatus(
          {
            revokedAt: null,
            expiresAt: new Date("2026-12-20T12:00:00.000Z"),
          },
          now,
        ),
      ).toBe("expired");
    });

    it("returns active when not revoked and expiresAt is in the future", () => {
      expect(
        computeApiTokenStatus(
          {
            revokedAt: null,
            expiresAt: new Date("2027-01-01T00:00:00.000Z"),
          },
          now,
        ),
      ).toBe("active");
    });
  });

  describe("createApiToken", () => {
    it("generates an apc_ token, stores only SHA-256 hash, and returns plaintext once", async () => {
      const expiresAt = "2027-03-20T00:00:00.000Z";
      const createdAt = new Date("2026-12-20T12:00:00.000Z");

      mockPrisma.apiToken.create.mockImplementation(
        async ({ data }: { data: Record<string, unknown> }) => ({
          id: "tok_1",
          userId: data.userId,
          label: data.label,
          tokenPrefix: data.tokenPrefix,
          tokenHash: data.tokenHash,
          expiresAt: data.expiresAt,
          revokedAt: null,
          lastUsedAt: null,
          createdAt,
        }),
      );

      const res = await createApiToken("user_1", {
        label: "Scraper",
        expiresAt,
      });

      expect(res.plaintextToken.startsWith("apc_")).toBe(true);
      expect(res.plaintextToken.length).toBeGreaterThanOrEqual(40);
      expect(mockPrisma.apiToken.create).toHaveBeenCalledTimes(1);

      const createArg = mockPrisma.apiToken.create.mock.calls[0][0].data;
      expect(createArg.tokenHash).toBe(hashApiToken(res.plaintextToken));
      expect(createArg.tokenHash).not.toBe(res.plaintextToken);
      expect(createArg.tokenPrefix).toBe(res.plaintextToken.slice(0, 12));

      expect(res.token).toEqual({
        id: "tok_1",
        label: "Scraper",
        tokenPrefix: res.plaintextToken.slice(0, 12),
        expiresAt,
        revokedAt: null,
        lastUsedAt: null,
        createdAt: createdAt.toISOString(),
        status: "active",
      });
      expect(
        (res.token as unknown as Record<string, unknown>).tokenHash,
      ).toBeUndefined();
    });
  });

  describe("listApiTokens", () => {
    it("selects metadata only (no tokenHash) and computes status", async () => {
      const now = Date.now();
      mockPrisma.apiToken.findMany.mockResolvedValue([
        {
          id: "tok_active",
          label: "Active",
          tokenPrefix: "apc_11111111",
          expiresAt: new Date(now + 60_000),
          revokedAt: null,
          lastUsedAt: null,
          createdAt: new Date(now - 10_000),
        },
        {
          id: "tok_expired",
          label: "Expired",
          tokenPrefix: "apc_22222222",
          expiresAt: new Date(now - 60_000),
          revokedAt: null,
          lastUsedAt: null,
          createdAt: new Date(now - 20_000),
        },
      ]);

      const tokens = await listApiTokens("user_1");
      expect(mockPrisma.apiToken.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: "user_1" },
          select: expect.not.objectContaining({ tokenHash: true }),
        }),
      );
      expect(tokens.map((t) => [t.id, t.status])).toEqual([
        ["tok_active", "active"],
        ["tok_expired", "expired"],
      ]);
    });
  });

  describe("revokeApiToken", () => {
    it("returns null when token does not exist or belongs to another user", async () => {
      mockPrisma.apiToken.findFirst.mockResolvedValue(null);
      const res = await revokeApiToken("user_1", "tok_other");
      expect(res).toBeNull();
      expect(mockPrisma.apiToken.update).not.toHaveBeenCalled();
    });

    it("revokes an active token owned by the user", async () => {
      const expiresAt = new Date(Date.now() + 60_000);
      const createdAt = new Date(Date.now() - 60_000);
      const revokedAt = new Date();

      mockPrisma.apiToken.findFirst.mockResolvedValue({
        id: "tok_1",
        userId: "user_1",
        label: "CLI",
        tokenPrefix: "apc_12345678",
        expiresAt,
        revokedAt: null,
        lastUsedAt: null,
        createdAt,
      });
      mockPrisma.apiToken.update.mockResolvedValue({
        id: "tok_1",
        userId: "user_1",
        label: "CLI",
        tokenPrefix: "apc_12345678",
        expiresAt,
        revokedAt,
        lastUsedAt: null,
        createdAt,
      });

      const res = await revokeApiToken("user_1", "tok_1");
      expect(res?.status).toBe("revoked");
      expect(res?.revokedAt).toBe(revokedAt.toISOString());
    });
  });
});
