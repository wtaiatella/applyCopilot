/**
 * Isolated integration-test database: target resolution and safety guard.
 *
 * Framework-agnostic (no Jest import) so it can be used by Jest
 * `globalSetup`/`setupFiles`, the legacy per-file guard and the standalone
 * `src/scripts/test-db.ts` CLI.
 *
 * Design rules:
 * - The target is `TEST_DATABASE_URL` or the built-in default only. The dev
 *   `DATABASE_URL` is never read, derived or rewritten.
 * - A dev/prod URL is REFUSED, never redirected.
 * - Error messages name database, host and port, never user or password.
 */

import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";

/**
 * Environment shape accepted by this module. Deliberately not
 * NodeJS.ProcessEnv, which Next augments with a required NODE_ENV.
 */
export type TestEnv = Readonly<Record<string, string | undefined>>;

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
/** Default Postgres port, assumed when the URL has none. */
const DEFAULT_PG_PORT = "5432";
/** 5432 = local dev/prod Postgres, 5433 = LiteLLM Postgres; never the test server. */
const FORBIDDEN_PORTS: ReadonlySet<string> = new Set(["5432", "5433"]);
/**
 * Query params allowed on the URL. Anything else (host, port, hostaddr,
 * database, ...) is applied by pg/Prisma OVER the URL authority and would let
 * a connection escape the validated host/port/db.
 */
const ALLOWED_QUERY_PARAMS: ReadonlySet<string> = new Set([
  "schema",
  "sslmode",
]);
const ALLOWED_PROTOCOLS: ReadonlySet<string> = new Set([
  "postgres:",
  "postgresql:",
]);
const SCHEMA_PATTERN = /^[a-z0-9_]+$/;
const ALLOWED_SSLMODES: ReadonlySet<string> = new Set([
  "disable",
  "allow",
  "prefer",
  "require",
  "verify-ca",
  "verify-full",
]);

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

  let name: string;
  try {
    name = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  } catch {
    return refuse({}, "test database URL could not be parsed");
  }
  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    refuse({}, "URL scheme must be postgres: or postgresql:");
  }
  // URL.hostname keeps IPv6 brackets ("[::1]"); normalize.
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const port = parsed.port || DEFAULT_PG_PORT; // unspecified port == default 5432
  const target = { name, host, port };

  // Names the offending param KEY only, never its value.
  const seen = new Set<string>();
  for (const key of parsed.searchParams.keys()) {
    if (!ALLOWED_QUERY_PARAMS.has(key)) {
      refuse(
        target,
        `query parameter "${key}" is not allowed (only schema and sslmode); it could override host, port or database`,
      );
    }
    if (seen.has(key)) {
      refuse(target, `query parameter "${key}" is duplicated`);
    }
    seen.add(key);
  }
  const schema = parsed.searchParams.get("schema");
  if (schema !== null && !SCHEMA_PATTERN.test(schema)) {
    refuse(target, `query parameter "schema" must match ^[a-z0-9_]+$`);
  }
  const sslmode = parsed.searchParams.get("sslmode");
  if (sslmode !== null && !ALLOWED_SSLMODES.has(sslmode)) {
    refuse(
      target,
      `query parameter "sslmode" must be one of disable, allow, prefer, require, verify-ca, verify-full`,
    );
  }
  if (parsed.hash) {
    refuse(target, "URL fragment is not allowed");
  }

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
  if (FORBIDDEN_PORTS.has(port)) {
    refuse(
      target,
      `port ${port} is a local Postgres (5432 dev/prod, 5433 LiteLLM); the test database must use a separate server`,
    );
  }

  return target;
}

/**
 * Resolve the integration-test database URL: `TEST_DATABASE_URL` if set
 * (non-blank), else the default container URL. Validated with the guard and
 * returned unchanged, so it is idempotent. `DATABASE_URL` is never consulted.
 */
export function resolveTestDatabaseUrl(env: TestEnv): string {
  const explicit = env.TEST_DATABASE_URL?.trim();
  const url = explicit ? explicit : TEST_DB_DEFAULT_URL;
  assertSafeTestDatabaseUrl(url);
  return url;
}

// ---------------------------------------------------------------------------
// Docker lifecycle: prepareTestDatabase / teardownTestDatabase (APC-57, T030)
//
// Interrupted runs: this module installs NO signal handler. Jest has none for
// globalSetup, so a Ctrl-C of `npm test` can leave the container behind; the
// next prepare removes it (stale cleanup is project-wide). The standalone CLI
// (src/scripts/test-db.ts) owns SIGINT/SIGTERM handling.
// ---------------------------------------------------------------------------

export const TEST_DB_COMPOSE_PROJECT = "applycopilot-test-db";
export const TEST_DB_CONTAINER_NAME = "applycopilot-test-db";
export const TEST_DB_COMPOSE_FILE = "infra/test-db/docker-compose.yml";
const REACHABILITY_TIMEOUT_MS = 5_000;
/** Compose `--wait` timeout; must exceed the healthcheck window (~70s). */
const UP_WAIT_TIMEOUT_S = 120;
const UP_RUNNER_TIMEOUT_MS = (UP_WAIT_TIMEOUT_S + 30) * 1000;
const MIGRATE_SEED_TIMEOUT_MS = 180_000;
const LOG_TAIL_LINES = 50;

export interface CommandResult {
  /** Exit code; -1 when the process could not be spawned or timed out. */
  code: number;
  stdout: string;
  stderr: string;
}

export interface CommandOptions {
  env?: TestEnv;
  cwd?: string;
  timeoutMs?: number;
}

/** Injectable process runner. Must not throw for non-zero exit codes. */
export interface CommandRunner {
  run(
    command: string,
    args: readonly string[],
    options?: CommandOptions,
  ): Promise<CommandResult>;
}

/** Injectable TCP reachability probe. Resolves true if a connection opens. */
export type ReachabilityProbe = (
  host: string,
  port: number,
  timeoutMs: number,
) => Promise<boolean>;

export interface TestDbLifecycleDeps {
  runner: CommandRunner;
  probe: ReachabilityProbe;
  env: TestEnv;
  cwd: string;
  /** Output sink for banner and cleanup diagnostics. */
  log: (message: string) => void;
}

/** Default runner: fixed argv, no shell, child stderr captured. */
export const defaultCommandRunner: CommandRunner = {
  run(command, args, options = {}) {
    return new Promise<CommandResult>((resolve) => {
      let stdout = "";
      let stderr = "";
      let settled = false;
      const done = (result: CommandResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      const child = spawn(command, [...args], {
        env: (options.env ?? process.env) as NodeJS.ProcessEnv,
        cwd: options.cwd,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        done({
          code: -1,
          stdout,
          stderr: `${stderr}\nCommand timed out after ${options.timeoutMs}ms`,
        });
      }, options.timeoutMs ?? 0x7fffffff);
      child.stdout.on("data", (d) => (stdout += String(d)));
      child.stderr.on("data", (d) => (stderr += String(d)));
      child.on("error", (err) =>
        done({ code: -1, stdout, stderr: `${stderr}${err.message}` }),
      );
      child.on("close", (code) => done({ code: code ?? -1, stdout, stderr }));
    });
  },
};

export const defaultReachabilityProbe: ReachabilityProbe = (
  host,
  port,
  timeoutMs,
) =>
  new Promise<boolean>((resolve) => {
    const socket = net.connect({ host, port });
    const finish = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });

function defaultDeps(): TestDbLifecycleDeps {
  return {
    runner: defaultCommandRunner,
    probe: defaultReachabilityProbe,
    env: process.env,
    cwd: process.cwd(),
    log: (message) => console.log(message),
  };
}

/**
 * Managed mode = this module owns the Docker container. Off in CI
 * (`CI=true` or `CI=1`, the service container is provided) and when the caller
 * supplies its own `TEST_DATABASE_URL`. A set `DATABASE_URL` is deliberately
 * ignored: it is the dev database and never selects the test target.
 */
export function isManagedTestDb(env: TestEnv): boolean {
  if (env.CI === "true" || env.CI === "1") return false;
  return !env.TEST_DATABASE_URL?.trim();
}

function composeArgs(deps: TestDbLifecycleDeps, ...rest: string[]): string[] {
  return [
    "compose",
    "-f",
    path.resolve(deps.cwd, TEST_DB_COMPOSE_FILE),
    "-p",
    TEST_DB_COMPOSE_PROJECT,
    ...rest,
  ];
}

/** Secrets shorter than this are only redacted in structured (userinfo/password=) forms. */
const MIN_BARE_SECRET_LENGTH = 6;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Strip the URL, its password and its username from text before it is shown.
 * Short/default secrets (e.g. "postgres") are NOT replaced as bare substrings,
 * only in `user:pass@` / `password=` forms or as a whole token, so ordinary
 * words ("postgresql") survive.
 */
function redact(text: string, url: string): string {
  let out = text.split(url).join("<test-database-url>");
  out = out.replace(/\b(PGPASSWORD|password)=\S+/gi, "$1=***");
  try {
    const { password, username } = new URL(url);
    const forms = (raw: string): string[] => {
      const list = [raw];
      try {
        list.push(decodeURIComponent(raw));
      } catch {
        // malformed escape: the raw form is still stripped
      }
      return list;
    };
    const users = username ? forms(username) : [];
    const passwords = password ? forms(password) : [];
    for (const u of users) {
      for (const p of passwords) {
        out = out.split(`${u}:${p}@`).join("***:***@");
      }
      out = out.split(`${u}@`).join("***@");
    }
    for (const p of passwords) out = out.split(`:${p}@`).join(":***@");
    // Longest first so a secret containing another is fully removed.
    const secrets = [...new Set([...users, ...passwords])]
      .filter((s) => s.length >= MIN_BARE_SECRET_LENGTH)
      .sort((a, b) => b.length - a.length);
    for (const secret of secrets) {
      out = out.replace(
        new RegExp(
          `(?<![A-Za-z0-9])${escapeRegExp(secret)}(?![A-Za-z0-9])`,
          "g",
        ),
        "***",
      );
    }
  } catch {
    // unparsable URL was already rejected by the guard
  }
  return out.trim();
}

const NO_FALLBACK = "No fallback database is used.";

type NamedContainerOutcome = "absent" | "removed" | "foreign";

function dockerFailure(what: string, result: CommandResult): Error {
  return new Error(
    `${what} failed (exit ${result.code}): ${redactGeneric(result.stderr)}`,
  );
}

/** Bounded docker stderr with any URL userinfo or password= value masked. */
function redactGeneric(text: string): string {
  return text
    .replace(/:\/\/[^/\s@]*@/g, "://***@")
    .replace(/\b(PGPASSWORD|password)=\S+/gi, "$1=***")
    .trim()
    .slice(0, 500);
}

/**
 * Force-remove the fixed-name container ONLY if its compose project label is
 * ours, pinned to the inspected container id. A same-named container from
 * anywhere else is left alone ("foreign"). "absent" only when inspect reports
 * the container does not exist; any other inspect/rm failure throws.
 */
async function removeNamedContainerIfOurs(
  deps: TestDbLifecycleDeps,
): Promise<NamedContainerOutcome> {
  const inspect = await deps.runner.run(
    "docker",
    [
      "inspect",
      "--format",
      '{{.Id}} {{ index .Config.Labels "com.docker.compose.project" }}',
      TEST_DB_CONTAINER_NAME,
    ],
    { env: deps.env, cwd: deps.cwd, timeoutMs: 30_000 },
  );
  if (inspect.code !== 0) {
    if (/No such (object|container)/i.test(inspect.stderr)) return "absent";
    throw dockerFailure(`docker inspect ${TEST_DB_CONTAINER_NAME}`, inspect);
  }
  const [id = "", label = ""] = inspect.stdout.trim().split(/\s+/);
  if (!id || label !== TEST_DB_COMPOSE_PROJECT) return "foreign";
  const rm = await deps.runner.run("docker", ["rm", "-f", id], {
    env: deps.env,
    cwd: deps.cwd,
    timeoutMs: 60_000,
  });
  if (rm.code !== 0) {
    throw dockerFailure(`docker rm -f ${TEST_DB_CONTAINER_NAME}`, rm);
  }
  return "removed";
}

function foreignContainerMessage(): string {
  return (
    `A container named "${TEST_DB_CONTAINER_NAME}" exists but does not belong to ` +
    `compose project "${TEST_DB_COMPOSE_PROJECT}", so it was NOT removed. ` +
    `Inspect it and remove it manually (docker rm -f ${TEST_DB_CONTAINER_NAME}) ` +
    `if it is safe to do so, then retry.`
  );
}

/** compose down exit code is ignored (nothing to clean is normal); a failing inspect/rm throws. */
async function bestEffortCleanup(
  deps: TestDbLifecycleDeps,
): Promise<NamedContainerOutcome> {
  // Project-wide compose cleanup plus the fixed container name, which could
  // clash with a same-named container from another compose project.
  await deps.runner.run("docker", composeArgs(deps, "down", "-v"), {
    env: deps.env,
    cwd: deps.cwd,
    timeoutMs: 120_000,
  });
  return removeNamedContainerIfOurs(deps);
}

/** Variables (upper-cased) that could redirect Prisma/seed away from DATABASE_URL. */
const REDIRECT_ENV_KEYS: ReadonlySet<string> = new Set([
  "DIRECT_URL",
  "SHADOW_DATABASE_URL",
]);

/**
 * Child-process env: libpq PG* variables (any case), DIRECT_URL,
 * SHADOW_DATABASE_URL and PRISMA_* removed so they cannot redirect
 * Prisma/seed. Returns a new object; the input is never mutated.
 */
function scrubPgEnv(env: TestEnv): TestEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => {
      const upper = key.toUpperCase();
      return !(
        upper.startsWith("PG") ||
        upper.startsWith("PRISMA_") ||
        REDIRECT_ENV_KEYS.has(upper)
      );
    }),
  );
}

async function startManagedContainer(
  deps: TestDbLifecycleDeps,
  target: TestDatabaseTarget,
  url: string,
): Promise<void> {
  const info = await deps.runner.run("docker", ["info"], {
    env: deps.env,
    cwd: deps.cwd,
    timeoutMs: 30_000,
  });
  if (info.code !== 0) {
    throw new Error(
      `Docker is required for integration tests but is missing or not running. ` +
        `Install/start Docker (Compose v2) and retry. ${NO_FALLBACK}\n` +
        redact(info.stderr, url),
    );
  }

  if ((await bestEffortCleanup(deps)) === "foreign") {
    throw new Error(foreignContainerMessage());
  }

  const up = await deps.runner.run(
    "docker",
    composeArgs(
      deps,
      "up",
      "-d",
      "--wait",
      "--wait-timeout",
      String(UP_WAIT_TIMEOUT_S),
    ),
    { env: deps.env, cwd: deps.cwd, timeoutMs: UP_RUNNER_TIMEOUT_MS },
  );
  if (up.code === 0) return;

  const composeError = redact(`${up.stderr}\n${up.stdout}`, url);
  const portConflict =
    /port is already allocated|address already in use|bind for/i.test(
      composeError,
    );
  let logTail = "";
  if (!portConflict) {
    const logs = await deps.runner.run(
      "docker",
      composeArgs(deps, "logs", "--tail", String(LOG_TAIL_LINES)),
      { env: deps.env, cwd: deps.cwd, timeoutMs: 30_000 },
    );
    logTail = redact(`${logs.stdout}\n${logs.stderr}`, url);
  }
  await bestEffortCleanup(deps);

  if (portConflict) {
    throw new Error(
      `Test database container could not start: port ${target.port} is in use. ` +
        `Free port ${target.port} (127.0.0.1) or stop whatever is bound to it, then retry.\n` +
        composeError,
    );
  }
  throw new Error(
    `Test database container failed to start or is unhealthy.\n${composeError}` +
      (logTail ? `\n--- container log tail ---\n${logTail}` : ""),
  );
}

/**
 * Prepare the isolated test database: guard, (managed) container up,
 * reachability, `prisma migrate deploy`, test seed. Any failure after the
 * container is up runs teardown here (unless TEST_DB_KEEP=1) and rethrows the
 * ORIGINAL error, because Jest skips globalTeardown when globalSetup throws.
 */
export async function prepareTestDatabase(
  url: string,
  overrides: Partial<TestDbLifecycleDeps> = {},
): Promise<TestDatabaseTarget> {
  const deps: TestDbLifecycleDeps = { ...defaultDeps(), ...overrides };
  const target = assertSafeTestDatabaseUrl(url);
  const managed = isManagedTestDb(deps.env);
  const started = Date.now();

  if (managed) {
    await startManagedContainer(deps, target, url);
  }

  try {
    const reachable = await deps.probe(
      target.host,
      Number(target.port),
      REACHABILITY_TIMEOUT_MS,
    );
    if (!reachable) {
      throw new Error(
        `Test database unreachable at ${target.host}:${target.port} ` +
          `(db "${target.name}", ${REACHABILITY_TIMEOUT_MS / 1000}s timeout). ` +
          (managed
            ? ""
            : `TEST_DATABASE_URL is set / CI mode: the container is not managed; ` +
              `start your test database or unset TEST_DATABASE_URL. `) +
          NO_FALLBACK,
      );
    }

    const childEnv = { ...scrubPgEnv(deps.env), DATABASE_URL: url };
    const steps: Array<[string, string[], string]> = [
      [
        "npx",
        ["--no-install", "prisma", "migrate", "deploy"],
        "prisma migrate deploy",
      ],
      [
        "npx",
        ["--no-install", "tsx", "prisma/seed.test.ts"],
        "test seed (prisma/seed.test.ts)",
      ],
    ];
    for (const [cmd, args, label] of steps) {
      const result = await deps.runner.run(cmd, args, {
        env: childEnv,
        cwd: deps.cwd,
        timeoutMs: MIGRATE_SEED_TIMEOUT_MS,
      });
      if (result.code !== 0) {
        throw new Error(
          `${label} failed against ${target.name}@${target.host}:${target.port} ` +
            `(exit ${result.code}).\n` +
            redact(`${result.stderr}\n${result.stdout}`, url),
        );
      }
    }
  } catch (error) {
    if (managed && deps.env.TEST_DB_KEEP !== "1") {
      try {
        await teardownTestDatabase(deps);
      } catch (cleanupError) {
        deps.log(
          `Test DB cleanup after failed prepare also failed: ${String(cleanupError)}`,
        );
      }
    }
    throw error;
  }

  deps.log(
    `Test DB: ${target.name}@${target.host}:${target.port} (prepared in ${Date.now() - started}ms)`,
  );
  return target;
}

/**
 * Automatic teardown (Jest globalTeardown, prepare failure, signal handler).
 * No-op in CI mode or with an externally provided TEST_DATABASE_URL; skipped
 * when TEST_DB_KEEP=1. Explicit removal ignoring KEEP: removeTestDatabase().
 */
export async function teardownTestDatabase(
  overrides: Partial<TestDbLifecycleDeps> = {},
): Promise<void> {
  const deps: TestDbLifecycleDeps = { ...defaultDeps(), ...overrides };
  if (!isManagedTestDb(deps.env)) return;
  if (deps.env.TEST_DB_KEEP === "1") {
    deps.log("Test DB container kept (TEST_DB_KEEP=1)");
    return;
  }
  await removeManaged(deps);
}

/**
 * Explicit removal (CLI `down` / `reset`): removes the managed container and
 * volumes REGARDLESS of TEST_DB_KEEP. In unmanaged mode it does nothing and
 * says so.
 */
export async function removeTestDatabase(
  overrides: Partial<TestDbLifecycleDeps> = {},
): Promise<void> {
  const deps: TestDbLifecycleDeps = { ...defaultDeps(), ...overrides };
  if (!isManagedTestDb(deps.env)) {
    deps.log(
      "Nothing removed: CI mode or TEST_DATABASE_URL is set, so the test " +
        "database container is not managed here.",
    );
    return;
  }
  await removeManaged(deps);
}

async function removeManaged(deps: TestDbLifecycleDeps): Promise<void> {
  const down = await deps.runner.run(
    "docker",
    composeArgs(deps, "down", "-v"),
    {
      env: deps.env,
      cwd: deps.cwd,
      timeoutMs: 120_000,
    },
  );
  if (down.code !== 0) {
    throw new Error(
      `docker compose down -v failed (exit ${down.code}).\n${down.stderr.trim()}`,
    );
  }
  const outcome = await removeNamedContainerIfOurs(deps);
  if (outcome === "foreign") throw new Error(foreignContainerMessage());
  // "absent": compose down -v (exit 0) already removed it; no stray container left.
  deps.log(
    outcome === "removed"
      ? "Test DB container removed"
      : "Test DB container removed (by compose down -v; no stray container found)",
  );
}
