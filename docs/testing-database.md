# Isolated Test Database Guide

ApplyCopilot runs automated integration tests against a **disposable, Docker-managed PostgreSQL (`pgvector/pgvector:pg16`) container** on loopback port `5434`. Automated tests never read, derive, or touch your development (`applycopilot_dev`) or production (`applycopilot`) databases.

---

## 1. Prerequisites

- **Docker Engine with Compose v2** (`docker compose version`) installed and running.
- **Network access on first run** to pull `pgvector/pgvector:pg16` (cached locally after the first pull).
- **Loopback port `5434` (`127.0.0.1:5434`) free.** Ports `5432` (local dev/prod Postgres) and `5433` (LiteLLM Postgres) are never used for tests.

---

## 2. First-Time Setup & Running Tests

No manual database setup is required. From `applyCopilotDev/`:

```bash
# Run full test suite (unit + integration)
npm test
```

What `npm test` (`jest --runInBand --detectOpenHandles`) does automatically:
1. Removes any stale `applycopilot-test-db` container from a previous run.
2. Starts a fresh `pgvector/pgvector:pg16` container bound to `127.0.0.1:5434` (`applycopilot_test`).
3. Applies the full Prisma migration history (`prisma migrate deploy`) and runs the minimal test seed (`prisma/seed.test.ts`).
4. Runs both Jest projects (`unit` and `integration`) sequentially (`--runInBand`).
5. Always tears down the container and its volumes (`docker compose down -v`) on pass or fail.

### Coverage Run

```bash
npm run test:coverage
```

Runs `jest --runInBand --coverage` across both `unit` and `integration` projects with global coverage thresholds configured in `jest.config.js`:
- **Statements:** `55%`
- **Branches:** `49%`
- **Functions:** `44%`
- **Lines:** `56%`

### Unit-Only Tests (No Docker / No Postgres Required)

The `unit` project poisons `DATABASE_URL` via `tests/setup/unit-no-db-env.ts`, so unit tests run completely offline without Docker or PostgreSQL:

```bash
# Run all unit tests
npx jest --selectProjects unit

# Run a specific unit test file
# NOTE: --selectProjects is variadic — always place file paths BEFORE --selectProjects
npx jest tests/unit/test-db.test.ts --selectProjects unit
```

---

## 3. Manual Lifecycle Scripts

For debugging or manual inspection, four npm scripts wrap `src/scripts/test-db.ts`:

| Command | Behavior |
| :--- | :--- |
| `npm run test:db:prepare` | Validates target URL, starts a fresh container, runs `prisma migrate deploy` and `prisma/seed.test.ts`, and **leaves the container running** on success. |
| `npm run test:db:reset` | Removes the container and volumes (`down -v`), then runs `prepare`. Ignores `TEST_DB_KEEP`. In CI/external mode, skips removal with a message and runs migrate + seed only. |
| `npm run test:db:down` | Removes the container and volumes (`down -v`). Ignores `TEST_DB_KEEP`. No-op (with message) in CI/external mode. |
| `npm run test:db:check` | Validates target URL, checks Docker availability, and checks container health (no migrate, no seed). |

---

## 4. Debugging with `TEST_DB_KEEP=1`

By default, `npm test` destroys the container when Jest finishes. To keep the container alive after a test run for `psql` or Prisma Studio inspection:

```bash
TEST_DB_KEEP=1 npm test
```

- `TEST_DB_KEEP=1` skips **automatic** teardown (Jest `globalTeardown`, failed `prepare`, and interrupt signals).
- Explicit `npm run test:db:down` and `npm run test:db:reset` **ignore** `TEST_DB_KEEP=1` and still remove the container.
- The next `npm test` or `npm run test:db:prepare` will also remove the kept container as part of stale-container cleanup (see [Caveats & Invariants](#9-caveats--invariants)).

---

## 5. Target Resolution & Safety Guard (`TEST_DATABASE_URL`)

Target resolution (`resolveTestDatabaseUrl` in `src/lib/testing/test-db.ts`) follows a strict contract:

- **Target source:** `TEST_DATABASE_URL` if set; otherwise the built-in throwaway default `postgresql://postgres:postgres@127.0.0.1:5434/applycopilot_test`.
- **Dev isolation:** Your development `DATABASE_URL` is **never** read, derived, or rewritten by the test-DB harness.
- **No real credentials:** Only the throwaway local container default (`postgres`/`postgres`) is used; never place real credentials in `TEST_DATABASE_URL` or `.env.example`.

Every target URL passes through the fail-closed guard (`assertSafeTestDatabaseUrl`) before any Docker command, migration, or test executes:

1. Scheme must be `postgres:` or `postgresql:`.
2. Database name must match `^[a-z0-9_]+_test$` (must end in `_test`).
3. Protected database names `applycopilot` and `applycopilot_dev` are explicitly denied.
4. Host must be loopback (`localhost`, `127.0.0.1`, or `::1`).
5. Port must **not** be `5432` (local dev/prod Postgres, or omitted default) or `5433` (LiteLLM Postgres).
6. Only `schema` (`^[a-z0-9_]+$`) and `sslmode` query parameters are permitted (parameters like `host`, `port`, or `dbname` are refused); URL fragments are forbidden.

Unsafe URLs are **refused** with a credential-free error naming only database, host, and port — they are **never** silently redirected to the test container.

---

## 6. Legacy Sweep Tool (`npm run test:db:sweep`)

`npm run test:db:sweep` (`src/scripts/sweep-test-data.ts`) is retained **only** as a legacy-remnant cleaner for removing historical `@example.com` test rows if ever needed. It is **not** part of the normal disposable test-DB lifecycle, because the entire test container and volume are discarded after every run.

---

## 7. CI Parity

GitHub Actions (`.github/workflows/ci.yml`) mirrors the local setup:

- **Image:** `pgvector/pgvector:pg16` (`services.postgres`)
- **Database & port:** `applycopilot_test`, mapped `5434:5432`, accessed at `127.0.0.1:5434`
- **Prepare step:** `npm run test:db:prepare` runs right after `npx prisma generate` (with `CI=true`, so Docker container management is skipped and migrations + `prisma/seed.test.ts` run directly against the service container)
- **Test step:** `npm run test:coverage` (`jest --runInBand --coverage`, advisory `continue-on-error: true` in CI)

---

## 8. Troubleshooting

| Symptom | Cause | Resolution |
| :--- | :--- | :--- |
| `Docker is required for integration tests but is missing or not running` | Docker Desktop / daemon is stopped or Compose v2 is missing. | Start Docker (`docker info` and `docker compose version` must succeed) and retry. No fallback database is used. |
| `Test database container failed to start or is unhealthy` | Container failed its `pg_isready` healthcheck. | Inspect the container log tail printed in the error output (the unhealthy container is cleaned up automatically). |
| `port 5434 is in use` | Another process is bound to `127.0.0.1:5434`. | Identify and stop the process (`lsof -i :5434`), then retry. |
| `Test database unreachable at ... (5s timeout)` | External `TEST_DATABASE_URL` or `CI=true` target is not accepting connections. | Ensure the external Postgres server is running and reachable on the configured host/port. No fallback database is used. |
| `Unsafe test database refused` | `TEST_DATABASE_URL` violated a safety guard rule. | Use a loopback host, a port other than `5432`/`5433`, a DB name ending in `_test`, and only `schema`/`sslmode` query params. |

---

## 9. Caveats & Invariants

- **Project-wide stale cleanup (`-p applycopilot-test-db`):** Every `prepare` removes any existing container belonging to compose project `applycopilot-test-db`. Concurrent `npm test` runs or a `TEST_DB_KEEP=1` container will be removed by the next `prepare`. Pressing `Ctrl-C` during `npm test` leaves the container running until the next run or `npm run test:db:down`. (A container named `applycopilot-test-db` that does **not** carry label `com.docker.compose.project=applycopilot-test-db` is refused and never removed.)
- **Do not export `CI=true` locally:** Exporting `CI=true` in a local shell disables managed Docker mode (`isManagedTestDb` returns `false`), causing Jest to expect an already-running Postgres server instead of starting the container.
- **Custom `TEST_DATABASE_URL`:** Setting a custom loopback URL that passes the guard (e.g., `postgresql://<user>:<password>@localhost:5435/foo_test`, port != `5432`/`5433`, ending in `_test`) is accepted by design and disables managed Docker lifecycle (`prepare` runs reachability + migrate + seed only; teardown is a no-op).
- **Single DB / worker concurrency (R10):** Running integration tests with parallel Jest workers against a single database causes cross-suite FK and cleanup races. Both `npm test` and `npm run test:coverage` (locally and in CI) use `--runInBand` so suites execute serially against the single test database.
- **Hook invariant (`globalSetup`):** `tests/setup/integration-global-setup.ts` **must not** set `process.env.TEST_DATABASE_URL` — it sets only `process.env.DATABASE_URL` (while per-worker `tests/setup/integration-env.ts` pins both). If `globalSetup` set `TEST_DATABASE_URL`, `globalTeardown` would see unmanaged/external mode and skip removing the container.

---

## 10. Measured Timings

| Phase / Command | Environment | Measured Time | Notes |
| :--- | :--- | :--- | :--- |
| First-run `pgvector/pgvector:pg16` image pull | Local (cold image cache) | `~60 s` pull overhead (`68.5 s` total cold `prepare`, `68484ms`) | One-time pull (varies by network bandwidth); subsequent runs use the local Docker cache. |
| Steady-state `prepare` (container start + migrate + seed) | Local (warm image cache) | `~8.0–8.2 s` (`7996ms`–`8246ms`) | Fresh container per run (`infra/test-db/docker-compose.yml`). |
| Teardown (`down -v`) | Local | `< 1 s` (`0.77 s` wall) | Removes container, network, and anonymous volumes. |
| Full `npm test` (121 suites / 1169 tests) | Local | `~42 s` wall (`~32–33 s` Jest) | Includes prepare, unit + integration, and teardown. |
| CI-mode `prepare` (migrate + seed against running container) | Local `CI=true` simulation | `1814ms` fresh / `1493ms` idempotent | No Docker lifecycle calls; GitHub Actions owns the service container. |

---

## 11. Baseline Seed & Integration Suite Audit Record (AC6)

### Minimal `SystemConfig` Test Seed (`prisma/seed-config.ts`)

`prisma/seed.test.ts` seeds **only** the 5 `BASELINE_SYSTEM_CONFIG` keys shared with `prisma/seed.ts` — zero users, zero profiles, and zero personal data (`User = 0`, `UserProfile = 0`). No additional config keys were required across the full integration suite:

| Key | Default Value |
| :--- | :--- |
| `CLASSIFIER_INTERVAL_MINUTES` | `"5"` |
| `CLASSIFIER_BATCH_SIZE` | `"20"` |
| `CLASSIFIER_MAX_ATTEMPTS` | `"3"` |
| `CLASSIFIER_COOLDOWN_MINUTES` | `"60"` |
| `SKILL_ALIAS_SIMILARITY_THRESHOLD` | `"60"` |

### Integration Suite Data-Dependence Audit (T017–T019)

- **Data-dependent integration tests found:** `0` across all 53 integration suites (all 121 suites / 1169 tests pass cleanly on a fresh, empty container).
- **Non-data-dependent test fix applied:** 1 pre-existing Prisma 7 (`@prisma/adapter-pg`) error-shape assertion in `tests/integration/jobCleanup.restrict-race.test.ts` was updated so it matches the thrown FK violation error shape.
