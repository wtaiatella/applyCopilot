import {
  assertSafeTestDb,
  parseDbName,
} from "../integration/helpers/assert-safe-test-db";

const url = (db: string, port = 5434) =>
  `postgresql://secretuser:secretpass@localhost:${port}/${db}?schema=public`;

function messageOf(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error("expected function to throw");
}

describe("assertSafeTestDb", () => {
  it("refuses the dev database (on the test port and on 5432)", () => {
    expect(() => assertSafeTestDb(url("applycopilot_dev"))).toThrow(
      /^Unsafe test database refused \(/,
    );
    expect(() => assertSafeTestDb(url("applycopilot_dev", 5432))).toThrow(
      /^Unsafe test database refused \(/,
    );
  });

  it("accepts *_test databases on the test port 5434", () => {
    expect(assertSafeTestDb(url("applycopilot_test"))).toBe(
      "applycopilot_test",
    );
  });

  it("refuses the PRD database", () => {
    expect(() => assertSafeTestDb(url("applycopilot"))).toThrow(
      /^Unsafe test database refused \(/,
    );
  });

  it("refuses port 5432 even for applycopilot_test", () => {
    expect(() => assertSafeTestDb(url("applycopilot_test", 5432))).toThrow(
      /^Unsafe test database refused \(/,
    );
  });

  it("refuses missing or unparsable URLs", () => {
    expect(() => assertSafeTestDb(undefined)).toThrow(
      /^Unsafe test database refused \(/,
    );
    expect(() => assertSafeTestDb("not a url")).toThrow(
      /^Unsafe test database refused \(/,
    );
  });

  it("never leaks user or password in error messages", () => {
    const urls = [
      url("applycopilot_dev"),
      url("applycopilot_dev", 5432),
      url("applycopilot"),
      url("applycopilot_test", 5432),
    ];
    for (const u of urls) {
      const msg = messageOf(() => assertSafeTestDb(u));
      expect(msg).not.toContain("secretuser");
      expect(msg).not.toContain("secretpass");
    }
  });

  it("parseDbName returns null for a URL without a database name", () => {
    expect(parseDbName("postgresql://u:p@localhost:5432/")).toBeNull();
    expect(parseDbName(undefined)).toBeNull();
    expect(parseDbName(url("applycopilot_test"))).toBe("applycopilot_test");
  });
});
