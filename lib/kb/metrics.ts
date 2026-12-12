/**
 * Retrieval metrics. Each function takes the ranked list of record ids that
 * retrieval returned and the set of record ids a human labelled relevant.
 * They are pure, so they can be unit-tested against hand-computed values.
 */

export function precisionAtK(retrieved: string[], relevant: Set<string>, k: number): number {
  const top = retrieved.slice(0, k);
  if (k <= 0) return 0;
  const hits = top.filter((id) => relevant.has(id)).length;
  return hits / k;
}

/** Null when nothing is labelled relevant, because recall is then undefined. */
export function recallAtK(retrieved: string[], relevant: Set<string>, k: number): number | null {
  if (relevant.size === 0) return null;
  const top = new Set(retrieved.slice(0, k));
  let hits = 0;
  for (const id of relevant) if (top.has(id)) hits++;
  return hits / relevant.size;
}

/** 1 / rank of the first relevant result, or 0 if none is retrieved. */
export function reciprocalRank(retrieved: string[], relevant: Set<string>): number {
  const index = retrieved.findIndex((id) => relevant.has(id));
  return index === -1 ? 0 : 1 / (index + 1);
}

export function meanReciprocalRank(queries: Array<{ retrieved: string[]; relevant: Set<string> }>): number {
  if (queries.length === 0) return 0;
  return queries.reduce((sum, q) => sum + reciprocalRank(q.retrieved, q.relevant), 0) / queries.length;
}

/** Number of repeated ids in a result list. Retrieval should not return the same record twice. */
export function duplicateCount(retrieved: string[]): number {
  return retrieved.length - new Set(retrieved).size;
}
