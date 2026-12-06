/**
 * Jest `globalSetup` for the integration project.
 *
 * Resolves the disposable test database target, prepares it (start container,
 * apply migrations), then points this run at it via DATABASE_URL only. Jest
 * workers inherit process.env set here.
 *
 * TEST_DATABASE_URL is deliberately NOT set here: globalSetup and
 * globalTeardown share the parent process, and isManagedTestDb() treats a set
 * TEST_DATABASE_URL as an external (unmanaged) database, so setting it would
 * make teardown skip container removal. The per-worker setupFiles
 * (tests/setup/integration-env.ts) pin both variables in each worker, and a
 * user-supplied external TEST_DATABASE_URL keeps meaning "unmanaged".
 *
 * The pre-existing DATABASE_URL is never read (not even for logging), so a
 * developer's real database can never be targeted. If prepare throws, the
 * error propagates and Jest aborts (prepareTestDatabase already cleaned up).
 * Relative import on purpose: Jest does not apply moduleNameMapper (`@/`) to
 * globalSetup/globalTeardown modules.
 */
import {
  prepareTestDatabase,
  resolveTestDatabaseUrl,
} from "../../src/lib/testing/test-db";

export default async function globalSetup(): Promise<void> {
  const url = resolveTestDatabaseUrl(process.env);
  await prepareTestDatabase(url);
  process.env.DATABASE_URL = url;
}
