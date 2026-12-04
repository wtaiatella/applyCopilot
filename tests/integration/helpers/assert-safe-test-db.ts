/**
 * Guard for integration tests that write to (or run global operations against) the database.
 * Refuses to run unless DATABASE_URL points at the dev DB (or a *_test DB).
 */
const ALLOWED_EXACT = new Set(["applycopilot_dev"]);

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
  const name = parseDbName(url);
  if (!name) {
    throw new Error(
      "Refusing to run integration test: DATABASE_URL is missing or unparsable.",
    );
  }
  if (!ALLOWED_EXACT.has(name) && !name.endsWith("_test")) {
    throw new Error(
      `Refusing to run integration test against database "${name}". Allowed: applycopilot_dev or *_test.`,
    );
  }
  return name;
}
