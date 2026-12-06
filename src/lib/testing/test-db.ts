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

// ---------------------------------------------------------------------------
// Docker lifecycle: prepareTestDatabase / teardownTestDatabase (APC-57, T030)
//
// Interrupted runs: this module installs NO signal handler. Jest has none for
// globalSetup, so a Ctrl-C of `npm test` can leave the container behind; the
// next prepare removes it (stale cleanup is project-wide). The standalone CLI
// (src/scripts/test-db.ts) owns SIGINT/SIGTERM handling.
// ---------------------------------------------------------------------------

import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";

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
  env?: NodeJS.ProcessEnv;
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
  env: NodeJS.ProcessEnv;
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
        env: options.env ?? process.env,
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
 * (`CI=true`, the service container is provided) and when the caller supplies
 * its own `TEST_DATABASE_URL`.
 */
export function isManagedTestDb(env: NodeJS.ProcessEnv): boolean {
  if (env.CI === "true") return false;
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

/** Strip the URL and its password from text before it is shown. */
function redact(text: string, url: string): string {
  let out = text.split(url).join("<test-database-url>");
  try {
    const { password } = new URL(url);
    if (password) out = out.split(decodeURIComponent(password)).join("***");
  } catch {
    // unparsable URL was already rejected by the guard
  }
  return out.trim();
}

const NO_FALLBACK = "No fallback database is used.";

async function bestEffortCleanup(deps: TestDbLifecycleDeps): Promise<void> {
  // Project-wide compose cleanup plus the fixed container name, which could
  // clash with a same-named container from another compose project.
  await deps.runner.run("docker", composeArgs(deps, "down", "-v"), {
    env: deps.env,
    cwd: deps.cwd,
    timeoutMs: 120_000,
  });
  await deps.runner.run("docker", ["rm", "-f", TEST_DB_CONTAINER_NAME], {
    env: deps.env,
    cwd: deps.cwd,
    timeoutMs: 60_000,
  });
}

async function startManagedContainer(
  deps: TestDbLifecycleDeps,
  target: TestDatabaseTarget,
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
        info.stderr.trim(),
    );
  }

  await bestEffortCleanup(deps);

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

  const composeError = `${up.stderr}\n${up.stdout}`.trim();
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
    logTail = `${logs.stdout}\n${logs.stderr}`.trim();
  }
  try {
    await bestEffortCleanup(deps);
  } catch (cleanupError) {
    deps.log(
      `Test DB cleanup after failed start also failed: ${String(cleanupError)}`,
    );
  }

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
    await startManagedContainer(deps, target);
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
          `(db "${target.name}", ${REACHABILITY_TIMEOUT_MS / 1000}s timeout). ${NO_FALLBACK}`,
      );
    }

    const childEnv = { ...deps.env, DATABASE_URL: url };
    const steps: Array<[string, string[], string]> = [
      ["npx", ["prisma", "migrate", "deploy"], "prisma migrate deploy"],
      [
        "npx",
        ["tsx", "prisma/seed.test.ts"],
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
 * Remove the managed container and its volumes. No-op in CI mode or with an
 * externally provided TEST_DATABASE_URL; skipped when TEST_DB_KEEP=1.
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
  deps.log("Test DB container removed");
}
