/**
 * Jest `globalSetup` for the integration project.
 *
 * Resolves the disposable test database target, prepares it (start container,
 * apply migrations), then points this run at it via TEST_DATABASE_URL and
 * DATABASE_URL. Jest workers inherit process.env set here.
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
  process.env.TEST_DATABASE_URL = url;
  process.env.DATABASE_URL = url;
}
