/**
 * Guard for integration tests that write to (or run global operations against) the database.
 * Delegates to the shared guard `assertSafeTestDatabaseUrl`: only an isolated
 * *_test database on a loopback host (never the dev/prod DB) is accepted.
 */
import { assertSafeTestDatabaseUrl } from "@/lib/testing/test-db";

export function parseDbName(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
    return name || null;
  } catch {
    return null;
  }
}

export function assertSafeTestDb(
  ...args: [url?: string | undefined]
): string {
  // An explicit `undefined` must stay "missing"; only a zero-arg call reads the env.
  const url = args.length === 0 ? process.env.DATABASE_URL : args[0];
  // Throws a credential-free Error for missing/unparsable/unsafe URLs.
  return assertSafeTestDatabaseUrl(url).name;
}
