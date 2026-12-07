/**
 * @jest-environment node
 */
import { TEST_DB_DEFAULT_URL } from "../../src/lib/testing/test-db";

const DEV_URL = "postgresql://dev:devpass@localhost:5432/applycopilot_dev";
const SAFE_URL = "postgresql://u:p@127.0.0.1:5434/custom_test";

function loadGuard(): void {
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("../setup/integration-env");
  });
}

describe("integration-env setupFiles guard", () => {
  let snapshot: NodeJS.ProcessEnv;

  beforeEach(() => {
    snapshot = { ...process.env };
    delete process.env.TEST_DATABASE_URL;
    delete process.env.DATABASE_URL;
  });

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in snapshot)) delete process.env[key];
    }
    Object.assign(process.env, snapshot);
  });

  it("overwrites an exported dev DATABASE_URL with the default test target", () => {
    process.env.DATABASE_URL = DEV_URL;
    loadGuard();
    expect(process.env.DATABASE_URL).toBe(TEST_DB_DEFAULT_URL);
    expect(process.env.TEST_DATABASE_URL).toBe(TEST_DB_DEFAULT_URL);
  });

  it("pins both variables to an explicit safe TEST_DATABASE_URL", () => {
    process.env.DATABASE_URL = DEV_URL;
    process.env.TEST_DATABASE_URL = SAFE_URL;
    loadGuard();
    expect(process.env.DATABASE_URL).toBe(SAFE_URL);
    expect(process.env.TEST_DATABASE_URL).toBe(SAFE_URL);
  });

  it("throws on an unsafe TEST_DATABASE_URL without touching DATABASE_URL", () => {
    process.env.DATABASE_URL = DEV_URL;
    process.env.TEST_DATABASE_URL =
      "postgresql://secretuser:secretpw@localhost:5432/applycopilot_dev";
    let message = "";
    try {
      loadGuard();
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/Unsafe test database refused/);
    expect(message).not.toMatch(/secretpw|secretuser/);
    expect(process.env.DATABASE_URL).toBe(DEV_URL);
  });

  it("never leaves DATABASE_URL pointing at dev", () => {
    process.env.DATABASE_URL = DEV_URL;
    loadGuard();
    expect(process.env.DATABASE_URL).not.toBe(DEV_URL);
    expect(process.env.DATABASE_URL).toMatch(/_test$/);
  });
});
