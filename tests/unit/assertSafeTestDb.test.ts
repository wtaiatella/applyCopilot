import {
  assertSafeTestDb,
  parseDbName,
} from "../integration/helpers/assert-safe-test-db";

const url = (db: string) => `postgresql://u:p@localhost:5432/${db}?schema=public`;

describe("assertSafeTestDb", () => {
  it("accepts the dev database", () => {
    expect(assertSafeTestDb(url("applycopilot_dev"))).toBe("applycopilot_dev");
  });
  it("accepts *_test databases", () => {
    expect(assertSafeTestDb(url("applycopilot_test"))).toBe("applycopilot_test");
  });
  it("rejects the PRD database", () => {
    expect(() => assertSafeTestDb(url("applycopilot"))).toThrow(
      /^Refusing to run integration test against database "applycopilot"/,
    );
  });
  it("rejects missing or unparsable URLs", () => {
    expect(() => assertSafeTestDb(undefined)).toThrow(
      /^Refusing to run integration test: DATABASE_URL is missing or unparsable/,
    );
    expect(() => assertSafeTestDb("not a url")).toThrow(/missing or unparsable/);
    expect(parseDbName("postgresql://u:p@localhost:5432/")).toBeNull();
  });
});
