/**
 * Test-database seed (APC-57). Writes SystemConfig baseline rows only.
 * Intentionally creates no user-bearing data. DATABASE_URL is read from the
 * environment and is supplied by the test DB prepare path. No dotenv: a manual
 * run without DATABASE_URL must fail, never fall back to the dev .env.
 */
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { BASELINE_SYSTEM_CONFIG } from "./seed-config";
import { assertSafeTestDatabaseUrl } from "../src/lib/testing/test-db";

async function main() {
  // Fail closed (credential-free message) if DATABASE_URL is unset or unsafe.
  assertSafeTestDatabaseUrl(process.env.DATABASE_URL);
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });

  try {
    for (const config of BASELINE_SYSTEM_CONFIG) {
      await prisma.systemConfig.upsert({
        where: { key: config.key },
        update: {},
        create: { key: config.key, value: config.value },
      });
    }
    console.log(
      `Test seed completed: ${BASELINE_SYSTEM_CONFIG.length} SystemConfig keys.`,
    );
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
