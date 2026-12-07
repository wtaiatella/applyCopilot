/**
 * Regression: globalSetup must not make globalTeardown treat the managed
 * container as an external database (they share one process.env).
 */
import globalSetup from "../setup/integration-global-setup";
import {
  isManagedTestDb,
  TEST_DB_DEFAULT_URL,
} from "../../src/lib/testing/test-db";

jest.mock("../../src/lib/testing/test-db", () => {
  const actual = jest.requireActual("../../src/lib/testing/test-db");
  return { ...actual, prepareTestDatabase: jest.fn().mockResolvedValue(undefined) };
});

const KEYS = ["TEST_DATABASE_URL", "DATABASE_URL", "CI"] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("integration globalSetup -> globalTeardown sequence", () => {
  it("keeps managed mode after setup (TEST_DATABASE_URL stays unset)", async () => {
    await globalSetup();
    expect(process.env.TEST_DATABASE_URL).toBeUndefined();
    expect(process.env.DATABASE_URL).toBe(TEST_DB_DEFAULT_URL);
    expect(isManagedTestDb(process.env)).toBe(true);
  });

  it("leaves an explicit external TEST_DATABASE_URL untouched and unmanaged", async () => {
    const external = "postgresql://u:p@127.0.0.1:5434/applycopilot_test";
    process.env.TEST_DATABASE_URL = external;
    await globalSetup();
    expect(process.env.TEST_DATABASE_URL).toBe(external);
    expect(process.env.DATABASE_URL).toBe(external);
    expect(isManagedTestDb(process.env)).toBe(false);
  });
});
