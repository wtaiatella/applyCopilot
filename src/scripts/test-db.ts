/**
 * Standalone CLI for the isolated integration-test database (APC-57).
 *
 *   npx tsx src/scripts/test-db.ts <prepare|reset|down|check>
 *
 * The target is always resolved with resolveTestDatabaseUrl(process.env);
 * DATABASE_URL is never read. Credentials are never printed.
 */
import {
  TEST_DB_COMPOSE_FILE,
  TEST_DB_COMPOSE_PROJECT,
  TEST_DB_CONTAINER_NAME,
  assertSafeTestDatabaseUrl,
  defaultCommandRunner,
  isManagedTestDb,
  prepareTestDatabase,
  removeTestDatabase,
  resolveTestDatabaseUrl,
  teardownTestDatabase,
} from "../lib/testing/test-db";

export const USAGE = `Usage: tsx src/scripts/test-db.ts <command>

Commands:
  prepare  Guard, start the test DB container, run migrations and seed.
           The container is LEFT RUNNING on success.
  reset    Remove the container (down -v), then prepare.
  down     Remove the test DB container and its volumes.
           (Both ignore TEST_DB_KEEP. No-op, with a message, in CI/external mode.)
  check    Guard, Docker availability and container health only
           (no migrate, no seed).

Target: TEST_DATABASE_URL, else the built-in default (127.0.0.1:5434).
DATABASE_URL is never used. TEST_DB_KEEP=1 skips only AUTOMATIC teardown
(Jest globalTeardown, failed prepare, signals), not explicit down/reset.`;

const COMMANDS = ["prepare", "reset", "down", "check"] as const;
type Command = (typeof COMMANDS)[number];

function isCommand(value: string | undefined): value is Command {
  return !!value && (COMMANDS as readonly string[]).includes(value);
}

async function check(url: string): Promise<void> {
  const target = assertSafeTestDatabaseUrl(url);
  console.log(`Target: ${target.name}@${target.host}:${target.port}`);

  if (!isManagedTestDb(process.env)) {
    console.log("External/CI database mode: Docker container is not managed.");
    return;
  }

  const info = await defaultCommandRunner.run("docker", ["info"], {
    timeoutMs: 30_000,
  });
  if (info.code !== 0) {
    throw new Error(`Docker is missing or not running.\n${info.stderr.trim()}`);
  }

  const inspect = await defaultCommandRunner.run(
    "docker",
    [
      "inspect",
      "-f",
      "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}",
      TEST_DB_CONTAINER_NAME,
    ],
    { timeoutMs: 30_000 },
  );
  if (inspect.code !== 0) {
    throw new Error(
      `Test DB container "${TEST_DB_CONTAINER_NAME}" (compose project ` +
        `"${TEST_DB_COMPOSE_PROJECT}", ${TEST_DB_COMPOSE_FILE}) is not running. ` +
        `Run the prepare command first.`,
    );
  }
  const [state, health] = inspect.stdout.trim().split(/\s+/);
  if (state !== "running" || (health !== "healthy" && health !== "none")) {
    throw new Error(
      `Test DB container is not healthy (state=${state}, health=${health}).`,
    );
  }
  console.log(`Docker available; container ${state} (health: ${health}).`);
}

async function run(command: Command): Promise<void> {
  const url = resolveTestDatabaseUrl(process.env);
  switch (command) {
    case "prepare":
      await prepareTestDatabase(url);
      return;
    case "reset":
      if (isManagedTestDb(process.env)) {
        await removeTestDatabase();
      } else {
        console.log(
          "No container is managed in this mode (CI or TEST_DATABASE_URL is set): " +
            "nothing is removed and the external database is NOT reset. " +
            "Running migrate deploy and the test seed against it.",
        );
      }
      await prepareTestDatabase(url);
      return;
    case "down":
      await removeTestDatabase();
      return;
    case "check":
      await check(url);
      return;
  }
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (!isCommand(command)) {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }

  let interrupted = false;
  const onSignal = (signal: NodeJS.Signals) => {
    if (interrupted) return;
    interrupted = true;
    console.error(`Received ${signal}; tearing down test database...`);
    teardownTestDatabase()
      .catch((error) =>
        console.error(
          `Teardown failed: ${error instanceof Error ? error.message : String(error)}`,
        ),
      )
      .finally(() => process.exit(130));
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  try {
    await run(command);
  } catch (error) {
    console.error(
      `test-db ${command} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}

main();
