/**
 * Isolated integration-test database: target resolution and safety guard.
 *
 * Pure and framework-agnostic (no Jest import) so it can be used by Jest
 * `globalSetup`/`setupFiles`, the legacy per-file guard and the standalone
 * `src/scripts/test-db.ts` CLI.
 *
 * Design rules:
 * - The target is `TEST_DATABASE_URL` or the built-in default only. The dev
 *   `DATABASE_URL` is never read, derived or rewritten.
 * - A dev/prod URL is REFUSED, never redirected.
 * - Error messages name database, host and port, never user or password.
 */

export const TEST_DB_DEFAULT_URL =
  "postgresql://postgres:postgres@127.0.0.1:5434/applycopilot_test";

const TEST_DB_NAME_PATTERN = /^[a-z0-9_]+_test$/;
const DENIED_DB_NAMES: ReadonlySet<string> = new Set([
  "applycopilot",
  "applycopilot_dev",
]);
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
]);
/** Local dev/prod Postgres port; the test server must never use it. */
const FORBIDDEN_PORT = "5432";

export interface TestDatabaseTarget {
  name: string;
  host: string;
  port: string;
}

function refuse(target: Partial<TestDatabaseTarget>, reason: string): never {
  throw new Error(
    `Unsafe test database refused (db="${target.name ?? "?"}", host="${
      target.host ?? "?"
    }", port="${target.port ?? "?"}"): ${reason}`,
  );
}

/**
 * Fail-closed guard. Every rule must pass; throws a credential-free Error
 * otherwise. Returns the parsed db name, host and port.
 */
export function assertSafeTestDatabaseUrl(
  url: string | undefined,
): TestDatabaseTarget {
  if (!url || !url.trim()) {
    refuse({}, "test database URL is empty or undefined");
  }

  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    // Never echo the raw URL: it may contain credentials.
    return refuse({}, "test database URL could not be parsed");
  }

  const name = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  // URL.hostname keeps IPv6 brackets ("[::1]"); normalize.
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const port = parsed.port || FORBIDDEN_PORT; // unspecified port == default 5432
  const target = { name, host, port };

  if (!name) {
    refuse(target, "URL has no database name");
  }
  if (!TEST_DB_NAME_PATTERN.test(name)) {
    refuse(target, "database name must match ^[a-z0-9_]+_test$");
  }
  if (DENIED_DB_NAMES.has(name)) {
    refuse(target, "database name is a protected dev/prod database");
  }
  if (!LOOPBACK_HOSTS.has(host)) {
    refuse(target, "host must be loopback (localhost, 127.0.0.1, ::1)");
  }
  if (port === FORBIDDEN_PORT) {
    refuse(
      target,
      "port 5432 is the local dev/prod Postgres; the test database must use a separate server",
    );
  }

  return target;
}

/**
 * Resolve the integration-test database URL: `TEST_DATABASE_URL` if set
 * (non-blank), else the default container URL. Validated with the guard and
 * returned unchanged, so it is idempotent. `DATABASE_URL` is never consulted.
 */
export function resolveTestDatabaseUrl(env: NodeJS.ProcessEnv): string {
  const explicit = env.TEST_DATABASE_URL?.trim();
  const url = explicit ? explicit : TEST_DB_DEFAULT_URL;
  assertSafeTestDatabaseUrl(url);
  return url;
}

// --- Docker lifecycle (prepareTestDatabase / teardownTestDatabase) is
// appended below by task T030, with an injectable command runner. ---
