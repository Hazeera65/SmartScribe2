import { z } from "zod";

/**
 * Schema for one knowledge-base record. Every field a record cannot honestly
 * fill is an explicit null, never a placeholder string, so a missing fact is
 * visible rather than invented.
 */

const SWC_ID = /^SWC-\d{3}$/;
const CWE_ID = /^CWE-\d+$/;

export const SEVERITIES = ["critical", "high", "medium", "low", "informational"] as const;
export const DETECTION_STATUSES = ["covered-by-ast-detector", "partially-covered", "requires-review"] as const;

export const verificationSchema = z.object({
  status: z.enum(["unverified", "partially-verified", "verified"]),
  note: z.string().min(1),
});

export const sourceSchema = z.object({
  name: z.string().min(1),
  url: z.string().url().startsWith("https://"),
  version: z.string().nullable(),
  verifiedAt: z.string().datetime().nullable(),
});

export const knowledgeRecordSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "id must be lowercase kebab-case"),
  name: z.string().trim().min(3).max(120),
  category: z.string().trim().min(3),
  swcId: z.string().regex(SWC_ID, "swcId must look like SWC-107").nullable(),
  cweId: z.string().regex(CWE_ID, "cweId must look like CWE-841").nullable(),
  owaspCategory: z.string().nullable(),
  severity: z.enum(SEVERITIES),
  description: z.string().min(40),
  rootCause: z.string().min(20),
  vulnerableCode: z.string().min(10),
  correctedCode: z.string().min(10),
  exploitConditions: z.array(z.string().min(5)).min(1),
  attackScenario: z.string().min(20),
  impact: z.string().min(10),
  remediation: z.string().min(10),
  /** Compiler range in which the issue exists, e.g. "<0.8.0". Null when not version-specific. */
  compilerRange: z.string().nullable(),
  /** First compiler version that fixes the issue, when that is a version fact. */
  fixedIn: z.string().nullable(),
  securityPatterns: z.array(z.string()),
  source: sourceSchema,
  verification: verificationSchema,
  tags: z.array(z.string().min(1)),
  relatedIds: z.array(z.string()),
  detection: z.enum(DETECTION_STATUSES),
});

export type KnowledgeRecord = z.infer<typeof knowledgeRecordSchema>;

export interface RecordProblem {
  recordId: string;
  message: string;
}

/**
 * Validates a whole dataset: per-record schema checks, unique ids, unresolved
 * related ids, and self-references. Returns valid records and every problem.
 */
export function validateDataset(raw: unknown): { records: KnowledgeRecord[]; problems: RecordProblem[] } {
  const problems: RecordProblem[] = [];
  if (!Array.isArray(raw)) {
    return { records: [], problems: [{ recordId: "(dataset)", message: "dataset must be a JSON array" }] };
  }

  const records: KnowledgeRecord[] = [];
  raw.forEach((item, index) => {
    const label = typeof (item as any)?.id === "string" ? (item as any).id : `(index ${index})`;
    const parsed = knowledgeRecordSchema.safeParse(item);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        problems.push({ recordId: label, message: `${issue.path.join(".") || "record"}: ${issue.message}` });
      }
      return;
    }
    records.push(parsed.data);
  });

  const ids = new Set<string>();
  for (const r of records) {
    if (ids.has(r.id)) problems.push({ recordId: r.id, message: "duplicate id" });
    ids.add(r.id);
  }
  for (const r of records) {
    for (const related of r.relatedIds) {
      if (related === r.id) problems.push({ recordId: r.id, message: "relatedIds contains the record itself" });
      else if (!ids.has(related)) problems.push({ recordId: r.id, message: `relatedIds references unknown id ${related}` });
    }
    for (const range of [r.compilerRange]) {
      if (range && !/^(\^|>=|<=|>|<|=)?\s*\d+\.\d+(\.\d+)?/.test(range)) {
        problems.push({ recordId: r.id, message: `compilerRange "${range}" is not a recognized version range` });
      }
    }
  }

  return { records, problems };
}
