/**
 * @jest-environment node
 */
describe("unit project DB-free env guard (FR-10)", () => {
  it("poisons DATABASE_URL and TEST_DATABASE_URL to an unreachable host/port", () => {
    for (const key of ["DATABASE_URL", "TEST_DATABASE_URL"] as const) {
      const url = new URL(process.env[key] as string);
      expect(url.hostname).toBe("127.0.0.1");
      expect(url.port).toBe("1");
      expect(url.pathname).toBe("/unit_no_db");
    }
  });

  it("never points at a dev/test/prod database port or name", () => {
    const url = process.env.DATABASE_URL as string;
    expect(url).not.toMatch(/:(5432|5433|5434)\b/);
    expect(url).not.toMatch(/applycopilot/);
  });
});
