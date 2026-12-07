/**
 * APC-57 T005: unit tests for src/lib/testing/test-db.ts.
 * DB-free and Docker-free: a fake CommandRunner and probe are injected.
 */
import {
  TEST_DB_DEFAULT_URL,
  assertSafeTestDatabaseUrl,
  isManagedTestDb,
  prepareTestDatabase,
  removeTestDatabase,
  resolveTestDatabaseUrl,
  teardownTestDatabase,
  type CommandResult,
  type CommandRunner,
  type TestDbLifecycleDeps,
  type TestEnv,
} from "@/lib/testing/test-db";

const TEST_ID = "abc123def456";
const OUR_LABELED = `${TEST_ID} applycopilot-test-db\n`;

const SECRET_URL =
  "postgresql://secretuser:s3cretpw@127.0.0.1:5434/applycopilot_test";

type Call = { command: string; args: string[] };
type Handler = (call: Call) => CommandResult | Promise<CommandResult>;

const ok = (stdout = ""): CommandResult => ({ code: 0, stdout, stderr: "" });
const fail = (stderr: string, code = 1): CommandResult => ({
  code,
  stdout: "",
  stderr,
});

function makeRunner(handler: Handler = () => ok()) {
  const calls: Call[] = [];
  const runner: CommandRunner = {
    async run(command, args) {
      const call = { command, args: [...args] };
      calls.push(call);
      return handler(call);
    },
  };
  return { runner, calls };
}

const isCompose = (c: Call, verb: string) =>
  c.command === "docker" && c.args[0] === "compose" && c.args.includes(verb);
const isDown = (c: Call) => isCompose(c, "down") && c.args.includes("-v");
const isUp = (c: Call) => isCompose(c, "up");
const isRmF = (c: Call) =>
  c.command === "docker" &&
  c.args[0] === "rm" &&
  c.args[1] === "-f" &&
  c.args[2] === TEST_ID;
const isInspect = (c: Call) =>
  c.command === "docker" &&
  c.args[0] === "inspect" &&
  c.args[c.args.length - 1] === "applycopilot-test-db";
const isMigrate = (c: Call) =>
  c.command === "npx" &&
  c.args.join(" ") === "--no-install prisma migrate deploy";
const isSeed = (c: Call) =>
  c.command === "npx" &&
  c.args[0] === "--no-install" &&
  c.args[1] === "tsx" &&
  /seed\.test\.ts/.test(c.args[2]);

function makeDeps(
  handler?: Handler,
  opts: {
    env?: TestEnv;
    reachable?: boolean;
    inspect?: Handler;
  } = {},
) {
  // Default: the named container exists and carries OUR compose project label.
  const wrapped: Handler = (c) =>
    isInspect(c) && !opts.inspect
      ? ok(OUR_LABELED)
      : isInspect(c)
        ? opts.inspect!(c)
        : (handler ?? (() => ok()))(c);
  const { runner, calls } = makeRunner(wrapped);
  const logs: string[] = [];
  const probe = jest.fn(async () => opts.reachable ?? true);
  const deps: Partial<TestDbLifecycleDeps> = {
    runner,
    probe,
    env: opts.env ?? {},
    cwd: "/fake/cwd",
    log: (m) => logs.push(m),
  };
  return { deps, calls, logs, probe };
}

describe("resolveTestDatabaseUrl", () => {
  it("returns the default when TEST_DATABASE_URL is unset", () => {
    expect(resolveTestDatabaseUrl({})).toBe(TEST_DB_DEFAULT_URL);
  });

  it("returns the TEST_DATABASE_URL override", () => {
    const custom = "postgresql://u:p@localhost:5440/other_test";
    expect(resolveTestDatabaseUrl({ TEST_DATABASE_URL: custom })).toBe(custom);
  });

  it("is idempotent", () => {
    const first = resolveTestDatabaseUrl({});
    const second = resolveTestDatabaseUrl({ TEST_DATABASE_URL: first });
    expect(second).toBe(first);
  });

  it("ignores the dev DATABASE_URL", () => {
    const env = {
      DATABASE_URL: "postgresql://u:p@localhost:5432/applycopilot_dev",
    };
    expect(resolveTestDatabaseUrl(env)).toBe(TEST_DB_DEFAULT_URL);
  });

  it("refuses an unsafe TEST_DATABASE_URL instead of redirecting", () => {
    expect(() =>
      resolveTestDatabaseUrl({
        TEST_DATABASE_URL: "postgresql://u:p@localhost:5432/applycopilot_dev",
      }),
    ).toThrow(/Unsafe test database refused/);
  });
});

describe("assertSafeTestDatabaseUrl", () => {
  it("accepts a _test database on 5434", () => {
    expect(assertSafeTestDatabaseUrl(TEST_DB_DEFAULT_URL)).toEqual({
      name: "applycopilot_test",
      host: "127.0.0.1",
      port: "5434",
    });
  });

  it.each([
    ["dev", "postgresql://u:p@localhost:5434/applycopilot_dev"],
    ["prod", "postgresql://u:p@localhost:5434/applycopilot"],
    ["dev on 5432", "postgresql://u:p@localhost:5432/applycopilot_dev"],
    ["prod on 5432", "postgresql://u:p@localhost:5432/applycopilot"],
  ])("refuses the %s database", (_label, url) => {
    expect(() => assertSafeTestDatabaseUrl(url)).toThrow(
      /Unsafe test database refused/,
    );
  });

  it.each(["applycopilot", "applycopilot_dev"])(
    "denies protected name %s",
    (name) => {
      expect(() =>
        assertSafeTestDatabaseUrl(`postgresql://u:p@127.0.0.1:5434/${name}`),
      ).toThrow(/Unsafe test database refused/);
    },
  );

  it("refuses applycopilot_test on port 5432", () => {
    expect(() =>
      assertSafeTestDatabaseUrl(
        "postgresql://u:p@127.0.0.1:5432/applycopilot_test",
      ),
    ).toThrow(/5432/);
  });

  it("refuses applycopilot_test with no port (defaults to 5432)", () => {
    expect(() =>
      assertSafeTestDatabaseUrl("postgresql://u:p@127.0.0.1/applycopilot_test"),
    ).toThrow(/5432/);
  });

  it("refuses a non-loopback host", () => {
    expect(() =>
      assertSafeTestDatabaseUrl(
        "postgresql://u:p@db.example.com:5434/applycopilot_test",
      ),
    ).toThrow(/loopback/);
  });

  it("refuses an unparsable URL", () => {
    expect(() => assertSafeTestDatabaseUrl("not a url")).toThrow(
      /could not be parsed/,
    );
  });

  it.each([
    ["host", "?host=/var/run/postgresql"],
    ["port", "?port=5432"],
    ["hostaddr", "?hostaddr=10.0.0.5"],
    ["database", "?database=applycopilot"],
  ])("refuses query param %s that overrides the authority", (key, qs) => {
    const url = `postgresql://u:topsecret@127.0.0.1:5434/x_test${qs}`;
    let msg = "";
    try {
      assertSafeTestDatabaseUrl(url);
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toMatch(/Unsafe test database refused/);
    expect(msg).toContain(`"${key}"`);
    expect(msg).not.toMatch(/topsecret|var\/run|10\.0\.0\.5|applycopilot"/);
  });

  it.each(["http", "mysql", "ftp"])("refuses scheme %s", (scheme) => {
    expect(() =>
      assertSafeTestDatabaseUrl(`${scheme}://u:p@127.0.0.1:5434/x_test`),
    ).toThrow(/scheme must be postgres/);
  });

  it("accepts the postgres: scheme", () => {
    expect(
      assertSafeTestDatabaseUrl("postgres://u:p@127.0.0.1:5434/x_test").name,
    ).toBe("x_test");
  });

  it.each(["Public", "a-b", "a%20b", "pub;lic"])(
    "refuses schema value %s without echoing it",
    (value) => {
      const url = `postgresql://u:p@127.0.0.1:5434/x_test?schema=${value}`;
      let msg = "";
      try {
        assertSafeTestDatabaseUrl(url);
      } catch (e) {
        msg = (e as Error).message;
      }
      expect(msg).toMatch(/"schema" must match/);
      expect(msg).not.toContain(value);
    },
  );

  it.each([
    "disable",
    "allow",
    "prefer",
    "require",
    "verify-ca",
    "verify-full",
  ])("accepts sslmode %s", (mode) => {
    expect(
      assertSafeTestDatabaseUrl(
        `postgresql://u:p@127.0.0.1:5434/x_test?sslmode=${mode}`,
      ).name,
    ).toBe("x_test");
  });

  it("refuses an unknown sslmode without echoing it", () => {
    let msg = "";
    try {
      assertSafeTestDatabaseUrl(
        "postgresql://u:p@127.0.0.1:5434/x_test?sslmode=weirdmode",
      );
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toMatch(/"sslmode" must be one of/);
    expect(msg).not.toContain("weirdmode");
  });

  it("refuses a URL fragment", () => {
    expect(() =>
      assertSafeTestDatabaseUrl("postgresql://u:p@127.0.0.1:5434/x_test#frag"),
    ).toThrow(/fragment/);
  });

  it("refuses a duplicated allowed param", () => {
    expect(() =>
      assertSafeTestDatabaseUrl(
        "postgresql://u:p@127.0.0.1:5434/x_test?schema=a&schema=b",
      ),
    ).toThrow(/duplicated/);
  });

  it("accepts allowed params schema and sslmode", () => {
    expect(
      assertSafeTestDatabaseUrl(
        "postgresql://u:p@127.0.0.1:5434/x_test?schema=public&sslmode=disable",
      ).name,
    ).toBe("x_test");
  });

  it("refuses port 5433 (LiteLLM Postgres)", () => {
    expect(() =>
      assertSafeTestDatabaseUrl("postgresql://u:p@127.0.0.1:5433/x_test"),
    ).toThrow(/5433/);
  });

  it("fails closed on a malformed percent escape in the db name", () => {
    expect(() =>
      assertSafeTestDatabaseUrl("postgresql://u:s3cretpw@127.0.0.1:5434/x_%zz"),
    ).toThrow(/could not be parsed/);
  });

  it.each([undefined, "", "   "])("refuses missing URL %p", (value) => {
    expect(() => assertSafeTestDatabaseUrl(value)).toThrow(
      /empty or undefined/,
    );
  });
});

describe("no credentials in error messages", () => {
  const messageOf = (fn: () => unknown): string => {
    try {
      fn();
    } catch (e) {
      return (e as Error).message;
    }
    throw new Error("expected throw");
  };

  it.each([
    [
      "dev db",
      "postgresql://secretuser:s3cretpw@127.0.0.1:5434/applycopilot_dev",
    ],
    [
      "port 5432",
      "postgresql://secretuser:s3cretpw@127.0.0.1:5432/applycopilot_test",
    ],
    [
      "non-loopback",
      "postgresql://secretuser:s3cretpw@db.example.com:5434/applycopilot_test",
    ],
    ["bad name", "postgresql://secretuser:s3cretpw@127.0.0.1:5434/Weird-Name"],
    [
      "unparsable",
      "postgresql://secretuser:s3cretpw@[bad:5434/applycopilot_test",
    ],
  ])("guard error (%s) has no user or password", (_l, url) => {
    const msg = messageOf(() => assertSafeTestDatabaseUrl(url));
    expect(msg).not.toContain("secretuser");
    expect(msg).not.toContain("s3cretpw");
  });

  it("lifecycle errors (unreachable, migrate failure) have no user or password", async () => {
    const unreachable = makeDeps(undefined, {
      env: { CI: "true" },
      reachable: false,
    });
    const e1 = await prepareTestDatabase(SECRET_URL, unreachable.deps).catch(
      (e: Error) => e,
    );
    expect((e1 as Error).message).not.toMatch(/secretuser|s3cretpw/);

    const migrate = makeDeps(
      (c) =>
        isMigrate(c) ? fail(`auth failed for ${SECRET_URL} pw s3cretpw`) : ok(),
      { env: { CI: "true" } },
    );
    const e2 = await prepareTestDatabase(SECRET_URL, migrate.deps).catch(
      (e: Error) => e,
    );
    expect((e2 as Error).message).toMatch(/prisma migrate deploy failed/);
    expect((e2 as Error).message).not.toMatch(/secretuser|s3cretpw/);
  });
});

describe("isManagedTestDb", () => {
  it("is managed by default", () => {
    expect(isManagedTestDb({})).toBe(true);
  });
  it("is not managed in CI", () => {
    expect(isManagedTestDb({ CI: "true" })).toBe(false);
  });
  it("is not managed with CI=1", () => {
    expect(isManagedTestDb({ CI: "1" })).toBe(false);
  });
  it("ignores a set DATABASE_URL", () => {
    expect(
      isManagedTestDb({ DATABASE_URL: "postgresql://u:p@h:5432/applycopilot" }),
    ).toBe(true);
  });
  it("is not managed with an explicit TEST_DATABASE_URL", () => {
    expect(isManagedTestDb({ TEST_DATABASE_URL: TEST_DB_DEFAULT_URL })).toBe(
      false,
    );
  });
});

describe("prepareTestDatabase lifecycle", () => {
  it("happy path: stale cleanup (down -v, docker rm -f) runs before up, then migrate and seed", async () => {
    const { deps, calls, logs } = makeDeps();
    const target = await prepareTestDatabase(TEST_DB_DEFAULT_URL, deps);

    expect(target.name).toBe("applycopilot_test");
    const idxDown = calls.findIndex(isDown);
    const idxRm = calls.findIndex(isRmF);
    const idxUp = calls.findIndex(isUp);
    const idxMigrate = calls.findIndex(isMigrate);
    const idxSeed = calls.findIndex(isSeed);
    expect(calls[0].args).toEqual(["info"]);
    expect(idxDown).toBeGreaterThan(-1);
    expect(idxRm).toBeGreaterThan(idxDown);
    expect(idxUp).toBeGreaterThan(idxRm);
    expect(idxMigrate).toBeGreaterThan(idxUp);
    expect(idxSeed).toBeGreaterThan(idxMigrate);
    expect(
      logs.some((l) =>
        l.startsWith("Test DB: applycopilot_test@127.0.0.1:5434"),
      ),
    ).toBe(true);
  });

  it("Docker missing: fails fast with clear message, nothing else runs", async () => {
    const { deps, calls } = makeDeps((c) =>
      c.args[0] === "info" ? fail("docker: command not found", -1) : ok(),
    );
    await expect(
      prepareTestDatabase(TEST_DB_DEFAULT_URL, deps),
    ).rejects.toThrow(/Docker is required[\s\S]*No fallback database is used/);
    expect(calls).toHaveLength(1);
    expect(deps.probe).not.toHaveBeenCalled();
  });

  it("unhealthy container: includes compose error and log tail, then cleans up", async () => {
    const { deps, calls } = makeDeps((c) => {
      if (isUp(c)) return fail("container applycopilot-test-db is unhealthy");
      if (isCompose(c, "logs")) return ok("postgres: FATAL boot failure");
      return ok();
    });
    await expect(
      prepareTestDatabase(TEST_DB_DEFAULT_URL, deps),
    ).rejects.toThrow(
      /failed to start or is unhealthy[\s\S]*unhealthy[\s\S]*log tail[\s\S]*FATAL boot failure/,
    );
    expect(calls.filter(isDown).length).toBeGreaterThanOrEqual(2); // stale + post-failure
    expect(deps.probe).not.toHaveBeenCalled();
  });

  it("port conflict: names the port and skips the log tail", async () => {
    const { deps, calls } = makeDeps((c) =>
      isUp(c)
        ? fail("Bind for 127.0.0.1:5434 failed: port is already allocated")
        : ok(),
    );
    await expect(
      prepareTestDatabase(TEST_DB_DEFAULT_URL, deps),
    ).rejects.toThrow(/port 5434 is in use/);
    expect(calls.some((c) => isCompose(c, "logs"))).toBe(false);
  });

  it("unreachable: throws after up and tears the container down", async () => {
    const { deps, calls } = makeDeps(undefined, { reachable: false });
    await expect(
      prepareTestDatabase(TEST_DB_DEFAULT_URL, deps),
    ).rejects.toThrow(/unreachable at 127\.0\.0\.1:5434/);
    expect(calls.some(isMigrate)).toBe(false);
  });

  it("TEST_DB_KEEP=1 skips teardown() but still logs", async () => {
    const { deps, calls, logs } = makeDeps(undefined, {
      env: { TEST_DB_KEEP: "1" },
    });
    await teardownTestDatabase(deps);
    expect(calls).toHaveLength(0);
    expect(logs.join("\n")).toMatch(/kept \(TEST_DB_KEEP=1\)/);
  });

  it.each(["down", "reset"])(
    "explicit %s (removeTestDatabase) runs down -v even with TEST_DB_KEEP=1",
    async () => {
      const { deps, calls } = makeDeps(undefined, {
        env: { TEST_DB_KEEP: "1" },
      });
      await removeTestDatabase(deps);
      expect(calls.filter(isDown)).toHaveLength(1);
      expect(calls.some(isRmF)).toBe(true);
    },
  );

  it("explicit removal in unmanaged mode does nothing but says so", async () => {
    const { deps, calls, logs } = makeDeps(undefined, {
      env: { CI: "true" },
    });
    await removeTestDatabase(deps);
    expect(calls).toHaveLength(0);
    expect(logs.join("\n")).toMatch(/Nothing removed.*not managed/);
  });

  it("unreachable in unmanaged mode includes the external-mode hint", async () => {
    const { deps } = makeDeps(undefined, {
      env: { TEST_DATABASE_URL: TEST_DB_DEFAULT_URL },
      reachable: false,
    });
    await expect(
      prepareTestDatabase(TEST_DB_DEFAULT_URL, deps),
    ).rejects.toThrow(/TEST_DATABASE_URL is set \/ CI mode[\s\S]*not managed/);
  });

  it("redacts raw and decoded long password and username from migrate output", async () => {
    const url = "postgresql://us%40ername:p%40sswrd@127.0.0.1:5434/x_test";
    const { deps } = makeDeps(
      (c) =>
        isMigrate(c)
          ? fail("denied us%40ername us@ername p%40sswrd p@sswrd")
          : ok(),
      { env: { CI: "true" } },
    );
    const err = (await prepareTestDatabase(url, deps).catch(
      (e: Error) => e,
    )) as Error;
    expect(err.message).not.toMatch(/us%40ername|us@ername|p%40sswrd|p@sswrd/);
  });

  it("teardown runs down -v when managed", async () => {
    const { deps, calls } = makeDeps();
    await teardownTestDatabase(deps);
    expect(calls.filter(isDown)).toHaveLength(1);
  });

  it("does not rm -f a same-named container with a different compose label (prepare)", async () => {
    const { deps, calls } = makeDeps(undefined, {
      inspect: () => ok(`${TEST_ID} someother\n`),
    });
    await expect(
      prepareTestDatabase(TEST_DB_DEFAULT_URL, deps),
    ).rejects.toThrow(/does not belong to compose project .*NOT removed/);
    expect(calls.some(isRmF)).toBe(false);
    expect(calls.some(isUp)).toBe(false);
  });

  it("does not rm -f a container whose label is empty/lost (explicit down)", async () => {
    const { deps, calls } = makeDeps(undefined, {
      inspect: () => ok(`${TEST_ID} \n`),
    });
    await expect(removeTestDatabase(deps)).rejects.toThrow(/NOT removed/);
    expect(calls.some(isRmF)).toBe(false);
  });

  it("skips rm -f when the container does not exist (inspect fails)", async () => {
    const { deps, calls, logs } = makeDeps(undefined, {
      inspect: () => fail("No such object", 1),
    });
    await removeTestDatabase(deps);
    expect(calls.some(isRmF)).toBe(false);
    expect(logs.join("\n")).not.toMatch(/^Test DB container removed$/m);
  });

  it("inspects the compose project label before rm -f", async () => {
    const { deps, calls } = makeDeps();
    await removeTestDatabase(deps);
    const inspect = calls.find(isInspect)!;
    expect(inspect.args).toContain(
      '{{.Id}} {{ index .Config.Labels "com.docker.compose.project" }}',
    );
    expect(calls.findIndex(isRmF)).toBeGreaterThan(calls.findIndex(isInspect));
  });

  it("scrubs PG* variables from migrate/seed env but keeps DATABASE_URL", async () => {
    const seen: Array<Record<string, string | undefined>> = [];
    const { runner } = makeRunner(() => ok());
    const spy: CommandRunner = {
      async run(command, args, options) {
        if (command === "npx") seen.push({ ...(options?.env ?? {}) });
        return runner.run(command, args, options);
      },
    };
    const { deps } = makeDeps(undefined, {
      env: {
        CI: "true",
        PGHOST: "evil",
        PGPORT: "5432",
        PGDATABASE: "applycopilot_dev",
        PGUSER: "u",
        PGPASSWORD: "p",
        PGSERVICE: "s",
        PGPASSFILE: "/x",
        PGSSLMODE: "disable",
        PGOPTIONS: "-c x=1",
        KEEPME: "1",
      },
    });
    await prepareTestDatabase(TEST_DB_DEFAULT_URL, { ...deps, runner: spy });
    expect(seen).toHaveLength(2);
    for (const env of seen) {
      expect(
        Object.keys(env).filter((k) => k.toUpperCase().startsWith("PG")),
      ).toEqual([]);
      expect(env.DATABASE_URL).toBe(TEST_DB_DEFAULT_URL);
      expect(env.KEEPME).toBe("1");
    }
  });

  it("scrubs PG* (any case/digits), DIRECT_URL, SHADOW_DATABASE_URL, PRISMA_*; input not mutated", async () => {
    const seen: Array<Record<string, string | undefined>> = [];
    const { runner } = makeRunner(() => ok());
    const spy: CommandRunner = {
      async run(command, args, options) {
        if (command === "npx") seen.push({ ...(options?.env ?? {}) });
        return runner.run(command, args, options);
      },
    };
    const input: Record<string, string> = {
      CI: "true",
      PGSSLROOTCERT: "/x",
      PGCONNECT_TIMEOUT: "1",
      PGAPPNAME: "a",
      PGTARGETSESSIONATTRS: "any",
      PGGSSENCMODE: "disable",
      pghost: "evil",
      PG2THING: "1",
      DIRECT_URL: "postgresql://x",
      SHADOW_DATABASE_URL: "postgresql://y",
      PRISMA_ENGINES_MIRROR: "http://m",
      DATABASE_URL: "postgresql://dev",
      PATH: "/bin",
      KEEPME: "1",
    };
    const snapshot = { ...input };
    const { deps } = makeDeps(undefined, { env: input });
    await prepareTestDatabase(TEST_DB_DEFAULT_URL, { ...deps, runner: spy });
    expect(input).toEqual(snapshot);
    expect(seen).toHaveLength(2);
    for (const env of seen) {
      expect(Object.keys(env).sort()).toEqual(
        ["CI", "DATABASE_URL", "KEEPME", "PATH"].sort(),
      );
      expect(env.DATABASE_URL).toBe(TEST_DB_DEFAULT_URL);
    }
  });

  it("redaction keeps ordinary words for default secrets but masks URL and userinfo", async () => {
    const { deps } = makeDeps(
      (c) =>
        isMigrate(c)
          ? fail(
              `postgresql ready; ${TEST_DB_DEFAULT_URL}; postgres:postgres@host; password=hunter2 PGPASSWORD=zzz`,
            )
          : ok(),
      { env: { CI: "true" } },
    );
    const err = (await prepareTestDatabase(TEST_DB_DEFAULT_URL, deps).catch(
      (e: Error) => e,
    )) as Error;
    expect(err.message).toContain("postgresql ready");
    expect(err.message).not.toContain(TEST_DB_DEFAULT_URL);
    expect(err.message).not.toContain("postgres:postgres@");
    expect(err.message).not.toMatch(/hunter2|zzz/);
  });

  it("redacts short secrets in userinfo form (decoded and encoded)", async () => {
    const url = "postgresql://us%40er:p%40ss@127.0.0.1:5434/x_test";
    const { deps } = makeDeps(
      (c) =>
        isMigrate(c) ? fail("at us%40er:p%40ss@h and us@er:p@ss@h") : ok(),
      { env: { CI: "true" } },
    );
    const err = (await prepareTestDatabase(url, deps).catch(
      (e: Error) => e,
    )) as Error;
    expect(err.message).not.toMatch(/us%40er|us@er|p%40ss|p@ss/);
  });

  it("inspect daemon failure/timeout throws (not treated as absent) and nothing is removed", async () => {
    const { deps, calls } = makeDeps(undefined, {
      inspect: () => fail("Cannot connect to the Docker daemon", 1),
    });
    await expect(removeTestDatabase(deps)).rejects.toThrow(
      /docker inspect .* failed \(exit 1\).*Docker daemon/,
    );
    expect(calls.some(isRmF)).toBe(false);
    const t = makeDeps(undefined, { inspect: () => fail("timed out", -1) });
    await expect(removeTestDatabase(t.deps)).rejects.toThrow(/exit -1/);
  });

  it("docker rm -f failure throws with masked stderr", async () => {
    const { deps } = makeDeps((c) =>
      isRmF(c) ? fail("denied postgres://u:pw@h/db", 1) : ok(),
    );
    const err = (await removeTestDatabase(deps).catch(
      (e: Error) => e,
    )) as Error;
    expect(err.message).toMatch(/docker rm -f .* failed \(exit 1\)/);
    expect(err.message).not.toContain("pw@");
  });

  it("rm -f uses the inspected container id; removal logs 'Test DB container removed'", async () => {
    const { deps, calls, logs } = makeDeps();
    await removeTestDatabase(deps);
    expect(calls.find((c) => c.args[0] === "rm")!.args).toEqual([
      "rm",
      "-f",
      TEST_ID,
    ]);
    expect(logs).toContain("Test DB container removed");
  });

  it("removeManaged order: compose down -v, inspect, rm -f", async () => {
    const { deps, calls } = makeDeps();
    await teardownTestDatabase(deps);
    const iDown = calls.findIndex(isDown);
    const iInspect = calls.findIndex(isInspect);
    const iRm = calls.findIndex(isRmF);
    expect(iDown).toBeGreaterThan(-1);
    expect(iInspect).toBeGreaterThan(iDown);
    expect(iRm).toBeGreaterThan(iInspect);
  });

  it("label mismatch on the teardown path gives the same clear message", async () => {
    const { deps, calls } = makeDeps(undefined, {
      inspect: () => ok(`${TEST_ID} other\n`),
    });
    await expect(teardownTestDatabase(deps)).rejects.toThrow(
      /does not belong to compose project .*NOT removed/,
    );
    expect(calls.some(isRmF)).toBe(false);
  });

  it("absent via 'No such container' proceeds in explicit down", async () => {
    const { deps } = makeDeps(undefined, {
      inspect: () => fail("Error: No such container: applycopilot-test-db", 1),
    });
    await expect(removeTestDatabase(deps)).resolves.toBeUndefined();
  });

  it("teardown throws when down -v fails", async () => {
    const { deps } = makeDeps(() => fail("boom"));
    await expect(teardownTestDatabase(deps)).rejects.toThrow(/down -v failed/);
  });

  it("CI mode skips all Docker commands in prepare and teardown", async () => {
    const { deps, calls, probe } = makeDeps(undefined, { env: { CI: "true" } });
    await prepareTestDatabase(TEST_DB_DEFAULT_URL, deps);
    await teardownTestDatabase(deps);
    expect(calls.some((c) => c.command === "docker")).toBe(false);
    expect(calls.some(isMigrate)).toBe(true);
    expect(calls.some(isSeed)).toBe(true);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("explicit TEST_DATABASE_URL (unmanaged) skips Docker commands", async () => {
    const { deps, calls } = makeDeps(undefined, {
      env: { TEST_DATABASE_URL: TEST_DB_DEFAULT_URL },
    });
    await prepareTestDatabase(TEST_DB_DEFAULT_URL, deps);
    await teardownTestDatabase(deps);
    expect(calls.some((c) => c.command === "docker")).toBe(false);
  });

  it("refuses an unsafe URL before running any command", async () => {
    const { deps, calls } = makeDeps();
    await expect(
      prepareTestDatabase(
        "postgresql://u:p@127.0.0.1:5432/applycopilot_dev",
        deps,
      ),
    ).rejects.toThrow(/Unsafe test database refused/);
    expect(calls).toHaveLength(0);
  });
});

describe("failure-after-up cleanup", () => {
  type Scenario = {
    label: string;
    reachable: boolean;
    handler: Handler;
    message: RegExp;
  };
  const scenarios: Scenario[] = [
    {
      label: "reachability",
      reachable: false,
      handler: () => ok(),
      message: /unreachable at/,
    },
    {
      label: "migrate",
      reachable: true,
      handler: (c) => (isMigrate(c) ? fail("migrate exploded", 2) : ok()),
      message: /prisma migrate deploy failed[\s\S]*migrate exploded/,
    },
    {
      label: "seed",
      reachable: true,
      handler: (c) => (isSeed(c) ? fail("seed exploded", 3) : ok()),
      message: /test seed .* failed[\s\S]*seed exploded/,
    },
  ];

  describe.each(scenarios)(
    "$label failure",
    ({ reachable, handler, message }) => {
      it("runs down -v after up and rethrows the original error", async () => {
        const { deps, calls } = makeDeps(handler, { reachable });
        const err = await prepareTestDatabase(TEST_DB_DEFAULT_URL, deps).catch(
          (e: Error) => e,
        );
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toMatch(message);

        const idxUp = calls.findIndex(isUp);
        const downAfterUp = calls.findIndex((c, i) => i > idxUp && isDown(c));
        expect(idxUp).toBeGreaterThan(-1);
        expect(downAfterUp).toBeGreaterThan(idxUp);
      });

      it("does not mask the original error when cleanup throws", async () => {
        let afterUp = false;
        const { deps, logs } = makeDeps(
          (c) => {
            if (isUp(c)) afterUp = true;
            if (afterUp && isDown(c)) return fail("cleanup exploded");
            return handler(c);
          },
          { reachable },
        );
        const err = await prepareTestDatabase(TEST_DB_DEFAULT_URL, deps).catch(
          (e: Error) => e,
        );
        expect((err as Error).message).toMatch(message);
        expect((err as Error).message).not.toMatch(
          /cleanup exploded|down -v failed/,
        );
        expect(logs.join("\n")).toMatch(
          /cleanup after failed prepare also failed/,
        );
      });

      it("TEST_DB_KEEP=1 skips the failure cleanup", async () => {
        const { deps, calls } = makeDeps(handler, {
          reachable,
          env: { TEST_DB_KEEP: "1" },
        });
        await expect(
          prepareTestDatabase(TEST_DB_DEFAULT_URL, deps),
        ).rejects.toThrow(message);
        const idxUp = calls.findIndex(isUp);
        expect(calls.some((c, i) => i > idxUp && isDown(c))).toBe(false);
      });
    },
  );
});
