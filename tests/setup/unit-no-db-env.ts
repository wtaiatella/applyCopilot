/**
 * Jest `setupFiles` guard for the `unit` project (FR-10: unit tests are DB-free).
 *
 * Runs in every unit worker BEFORE any test module is imported. It poisons the
 * database env so that a unit test that accidentally imports the real Prisma
 * client fails to connect (port 1 is unreachable) instead of reaching a real
 * database. Tests needing a database belong in tests/integration.
 */
export const UNIT_NO_DB_URL =
  "postgresql://unit-tests-have-no-database:x@127.0.0.1:1/unit_no_db";

process.env.DATABASE_URL = UNIT_NO_DB_URL;
process.env.TEST_DATABASE_URL = UNIT_NO_DB_URL;
