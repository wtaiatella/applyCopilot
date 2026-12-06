/**
 * Jest `setupFiles` per-file guard for the integration project.
 *
 * Runs inside every test worker BEFORE the test framework and before any test
 * module is imported, so `src/lib/db/prisma.ts` can never see an exported dev
 * `DATABASE_URL`. The target is `TEST_DATABASE_URL` or the built-in default
 * only (never the ambient `DATABASE_URL`); it is validated by the safety guard
 * and then pinned to both variables. If the guard refuses, its credential-free
 * error propagates and the worker fails before any test runs; in that case
 * `DATABASE_URL` is left untouched (resolve/assert run before any assignment).
 * Relative import on purpose, consistent with the global setup modules.
 */
import { resolveTestDatabaseUrl } from "../../src/lib/testing/test-db";

const url = resolveTestDatabaseUrl(process.env);
process.env.TEST_DATABASE_URL = url;
process.env.DATABASE_URL = url;
