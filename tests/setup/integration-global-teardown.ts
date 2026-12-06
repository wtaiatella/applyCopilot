/**
 * Jest `globalTeardown` for the integration project.
 *
 * Removes the disposable test database container. Jest runs this after the
 * test run whether tests passed or failed (but not when globalSetup threw;
 * prepareTestDatabase cleans up after itself in that case).
 *
 * Teardown errors are logged and never rethrown, so they cannot mask test
 * results. Relative import on purpose: Jest does not apply moduleNameMapper
 * (`@/`) to globalSetup/globalTeardown modules.
 */
import { teardownTestDatabase } from "../../src/lib/testing/test-db";

export default async function globalTeardown(): Promise<void> {
  try {
    await teardownTestDatabase();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      `Test DB teardown failed (non-fatal; the next run's stale cleanup or ` +
        `"npm run test:db:down" will remove it): ${message}`,
    );
  }
}
