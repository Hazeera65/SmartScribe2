import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateDataset, type KnowledgeRecord, type RecordProblem } from "../../lib/kb/schema";
import { normalizeRecord, removeDuplicates } from "../../lib/kb/normalize";

const here = path.dirname(fileURLToPath(import.meta.url));

export const DEFAULT_DATASET = path.join(here, "../data/kb/records.json");

export interface LoadedDataset {
  path: string;
  records: KnowledgeRecord[];
  problems: RecordProblem[];
  duplicates: Array<{ kept: string; dropped: string; reason: string }>;
}

/** Reads, validates, normalizes and de-duplicates a dataset file. Never writes. */
export function loadDataset(file: string = process.env.DATASET_PATH ?? DEFAULT_DATASET): LoadedDataset {
  const raw = JSON.parse(fs.readFileSync(file, "utf-8"));
  const { records, problems } = validateDataset(raw);
  const normalized = records.map(normalizeRecord);
  const { records: unique, duplicates } = removeDuplicates(normalized);
  return { path: file, records: unique, problems, duplicates };
}
