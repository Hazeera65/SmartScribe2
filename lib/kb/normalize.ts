import type { KnowledgeRecord } from "./schema";

/**
 * Normalization and duplicate detection. Two records are duplicates when they
 * share an id, or when they describe the same SWC entry under the same name
 * (the same vulnerability imported from two places).
 */

export function normalizeRecord(r: KnowledgeRecord): KnowledgeRecord {
  return {
    ...r,
    name: r.name.trim(),
    category: r.category.trim(),
    swcId: r.swcId?.toUpperCase() ?? null,
    cweId: r.cweId?.toUpperCase() ?? null,
    tags: [...new Set(r.tags.map((t) => t.trim().toLowerCase()).filter(Boolean))].sort(),
    securityPatterns: [...new Set(r.securityPatterns.map((p) => p.trim().toLowerCase()))].sort(),
    relatedIds: [...new Set(r.relatedIds)].sort(),
  };
}

function dedupeKey(r: KnowledgeRecord): string {
  return `${r.swcId ?? "-"}|${r.name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}`;
}

export interface DedupeResult {
  records: KnowledgeRecord[];
  duplicates: Array<{ kept: string; dropped: string; reason: string }>;
}

/** Keeps the first occurrence of each duplicate group and reports what was dropped. */
export function removeDuplicates(records: KnowledgeRecord[]): DedupeResult {
  const seenKey = new Map<string, string>();
  const kept: KnowledgeRecord[] = [];
  const duplicates: DedupeResult["duplicates"] = [];

  for (const r of records) {
    const key = dedupeKey(r);
    const existing = seenKey.get(key);
    if (existing) {
      duplicates.push({ kept: existing, dropped: r.id, reason: `same SWC entry and name (${key})` });
      continue;
    }
    seenKey.set(key, r.id);
    kept.push(r);
  }
  return { records: kept, duplicates };
}
