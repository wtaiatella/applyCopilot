import { effectiveDateOf } from "./effective-date";

export interface ScoredJobOrderable {
  id: string;
  disqualified: boolean;
  matchScore: number | null;
  postedAt?: Date | null;
  createdAt: Date;
}

/**
 * Stage-2 comparator: disqualified last, matchScore DESC (null last), then newer effective
 * date (`postedAt ?? createdAt`) first, then id ASC for determinism.
 */
export function compareScoredJobs(
  a: ScoredJobOrderable,
  b: ScoredJobOrderable,
): number {
  if (a.disqualified !== b.disqualified) return a.disqualified ? 1 : -1;
  if (a.matchScore !== b.matchScore) {
    if (a.matchScore === null) return 1;
    if (b.matchScore === null) return -1;
    return b.matchScore - a.matchScore;
  }
  const byDate = effectiveDateOf(b).getTime() - effectiveDateOf(a).getTime();
  if (byDate !== 0) return byDate;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
