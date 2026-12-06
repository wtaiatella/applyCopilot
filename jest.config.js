/* eslint-disable @typescript-eslint/no-require-imports */
const nextJest = require("next/jest");

const createJestConfig = nextJest({
  dir: "./",
});

// Options repeated in BOTH projects (Jest ignores root-level values for these
// when `projects` is used).
const sharedProjectOptions = {
  setupFilesAfterEnv: ["<rootDir>/jest.setup.js"],
  testEnvironment: "jest-environment-jsdom",
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/src/$1",
  },
  testPathIgnorePatterns: [
    "<rootDir>/.next/",
    "<rootDir>/node_modules/",
    "<rootDir>/tests/e2e/",
  ],
};

const unitProject = {
  ...sharedProjectOptions,
  displayName: "unit",
  testMatch: [
    "<rootDir>/tests/*.test.{js,jsx,ts,tsx}",
    "<rootDir>/tests/unit/**/*.test.{js,jsx,ts,tsx}",
  ],
  // Poison DB env so unit tests can never reach a real database (FR-10).
  setupFiles: ["<rootDir>/tests/setup/unit-no-db-env.ts"],
};

// globalSetup/globalTeardown modules use relative imports (no `@/` alias).
const integrationProject = {
  ...sharedProjectOptions,
  displayName: "integration",
  testMatch: ["<rootDir>/tests/integration/**/*.test.{js,jsx,ts,tsx}"],
  globalSetup: "<rootDir>/tests/setup/integration-global-setup.ts",
  globalTeardown: "<rootDir>/tests/setup/integration-global-teardown.ts",
  setupFiles: ["<rootDir>/tests/setup/integration-env.ts"],
};

// Root-level only: Jest ignores these inside `projects` entries.
const rootOptions = {
  collectCoverageFrom: [
    "src/**/*.{js,jsx,ts,tsx}",
    "!src/**/*.d.ts",
    "!src/app/layout.tsx",
    "!src/app/globals.css",
    "!src/**/*.stories.{js,jsx,ts,tsx}",
  ],
  coverageThreshold: {
    global: {
      branches: 80,
      functions: 80,
      lines: 80,
      statements: 80,
    },
  },
};

// Each project is built through next/jest separately so SWC and Next path
// handling apply to both.
module.exports = async () => ({
  projects: [
    await createJestConfig(unitProject)(),
    await createJestConfig(integrationProject)(),
  ],
  ...rootOptions,
});
