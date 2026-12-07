/**
 * Shared pass-through wrapper around the real Stage-1 query (`getJobsWithSimilarity`).
 * The real SQL always runs; when `stage1Restriction.ids` is set the returned rows are
 * post-filtered to those ids (the shared dev DB holds unrelated real listings).
 *
 * Usage (jest.mock factories are hoisted, so require the helper lazily inside the factory):
 *   jest.mock("@/lib/db/job-query", () =>
 *     require("./helpers/stage1-restriction").jobQueryMockFactory(),
 *   );
 *   import { stage1Restriction } from "./helpers/stage1-restriction";
 */
export const stage1Restriction: { ids: string[] | null } = { ids: null };

export function jobQueryMockFactory() {
  const actual = jest.requireActual("@/lib/db/job-query");
  return {
    ...actual,
    getJobsWithSimilarity: async (...args: unknown[]) => {
      const rows = await actual.getJobsWithSimilarity(...args);
      return stage1Restriction.ids
        ? rows.filter((r: { id: string }) =>
            stage1Restriction.ids!.includes(r.id),
          )
        : rows;
    },
  };
}
