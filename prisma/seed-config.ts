/**
 * Baseline SystemConfig key/value pairs shared by the dev seed (prisma/seed.ts)
 * and the test seed (prisma/seed.test.ts). Config data only: no user-bearing data.
 */
export const BASELINE_SYSTEM_CONFIG: ReadonlyArray<{
  key: string;
  value: string;
}> = [
  { key: "CLASSIFIER_INTERVAL_MINUTES", value: "5" },
  { key: "CLASSIFIER_BATCH_SIZE", value: "20" },
  { key: "CLASSIFIER_MAX_ATTEMPTS", value: "3" },
  { key: "CLASSIFIER_COOLDOWN_MINUTES", value: "60" },
  { key: "SKILL_ALIAS_SIMILARITY_THRESHOLD", value: "60" },
];
