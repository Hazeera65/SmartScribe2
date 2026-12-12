import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { parseVersion, satisfies, pragmaLowerBound, recordAppliesToPragma } from "@/lib/kb/versions";
import { precisionAtK, recallAtK, reciprocalRank, meanReciprocalRank, duplicateCount } from "@/lib/kb/metrics";
import { validateDataset, type KnowledgeRecord } from "@/lib/kb/schema";
import { normalizeRecord, removeDuplicates } from "@/lib/kb/normalize";
import { chunkRecord } from "@/lib/kb/chunk";
import { loadDataset, DEFAULT_DATASET } from "../scripts/kb/load";

function base(overrides: Partial<KnowledgeRecord> = {}): KnowledgeRecord {
  return {
    id: "kb-test-one",
    name: "Test Vulnerability",
    category: "Testing",
    swcId: "SWC-999",
    cweId: null,
    owaspCategory: null,
    severity: "low",
    description: "A sufficiently long description of the test vulnerability for schema checks.",
    rootCause: "A sufficiently long root cause for the test record.",
    vulnerableCode: "function f() external {}",
    correctedCode: "function f() external pure {}",
    exploitConditions: ["A condition that is long enough"],
    attackScenario: "An attacker does something that is described in this sentence.",
    impact: "Funds can be lost.",
    remediation: "Fix the code in this specific way.",
    compilerRange: null,
    fixedIn: null,
    securityPatterns: [],
    source: { name: "SWC Registry", url: "https://swcregistry.io/docs/SWC-999", version: null, verifiedAt: null },
    verification: { status: "unverified", note: "Test fixture." },
    tags: [],
    relatedIds: [],
    detection: "requires-review",
    ...overrides,
  };
}

describe("compiler version logic", () => {
  it("parses exact, two-part and pragma-style versions", () => {
    expect(parseVersion("0.8.20")).toEqual([0, 8, 20]);
    expect(parseVersion("0.5")).toEqual([0, 5, 0]);
    expect(parseVersion("latest")).toBeNull();
  });

  it("evaluates range operators", () => {
    expect(satisfies([0, 7, 6], "<0.8.0")).toBe(true);
    expect(satisfies([0, 8, 0], "<0.8.0")).toBe(false);
    expect(satisfies([0, 6, 12], ">=0.4.0 <0.8.0")).toBe(true);
    expect(satisfies([0, 4, 21], ">=0.4.0 <0.8.0")).toBe(true);
    expect(satisfies([0, 3, 9], ">=0.4.0 <0.8.0")).toBe(false);
  });

  it("treats a caret range as same-major (same-minor for 0.x)", () => {
    expect(satisfies([0, 8, 25], "^0.8.20")).toBe(true);
    expect(satisfies([0, 8, 19], "^0.8.20")).toBe(false);
    expect(satisfies([0, 9, 0], "^0.8.20")).toBe(false);
    expect(satisfies([1, 0, 0], "^1.2.0")).toBe(false);
  });

  it("returns null for ranges it cannot read rather than guessing", () => {
    expect(satisfies([0, 8, 0], "garbage")).toBeNull();
  });

  it("reads the lower bound of a pragma", () => {
    expect(pragmaLowerBound("^0.8.20")).toEqual([0, 8, 20]);
    expect(pragmaLowerBound(">=0.4.22 <0.9.0")).toEqual([0, 4, 22]);
    expect(pragmaLowerBound(null)).toBeNull();
  });

  it("keeps a record when the range or pragma is unknown", () => {
    expect(recordAppliesToPragma(null, "^0.8.20")).toBe(true);
    expect(recordAppliesToPragma("<0.8.0", null)).toBe(true);
    expect(recordAppliesToPragma("<0.8.0", "^0.8.20")).toBe(false);
    expect(recordAppliesToPragma("<0.8.0", "^0.7.6")).toBe(true);
  });
});

describe("retrieval metrics (hand-computed)", () => {
  const relevant = new Set(["a", "c"]);

  it("precision@k counts relevant results in the top k", () => {
    // top 3 = [a, b, c]: 2 relevant of 3
    expect(precisionAtK(["a", "b", "c", "d"], relevant, 3)).toBeCloseTo(2 / 3);
    expect(precisionAtK(["x", "y"], relevant, 2)).toBe(0);
  });

  it("recall@k is relevant-found over relevant-total, and undefined without labels", () => {
    expect(recallAtK(["a", "b"], relevant, 2)).toBe(0.5);
    expect(recallAtK(["a", "c"], relevant, 2)).toBe(1);
    expect(recallAtK(["a"], new Set(), 1)).toBeNull();
  });

  it("reciprocal rank uses the first relevant hit", () => {
    expect(reciprocalRank(["b", "a", "c"], relevant)).toBe(0.5);
    expect(reciprocalRank(["b"], relevant)).toBe(0);
  });

  it("MRR averages reciprocal ranks across queries", () => {
    const mrr = meanReciprocalRank([
      { retrieved: ["a"], relevant: new Set(["a"]) },
      { retrieved: ["x", "a"], relevant: new Set(["a"]) },
    ]);
    expect(mrr).toBeCloseTo(0.75);
  });

  it("counts duplicate records in a result list", () => {
    expect(duplicateCount(["a", "b", "a", "a"])).toBe(2);
  });
});

describe("dataset validation", () => {
  it("accepts a well-formed record", () => {
    const { records, problems } = validateDataset([base()]);
    expect(problems).toEqual([]);
    expect(records).toHaveLength(1);
  });

  it("rejects malformed SWC and CWE identifiers", () => {
    const { problems } = validateDataset([base({ swcId: "SWC-7" as any, cweId: "841" as any })]);
    expect(problems.some((p) => /swcId/.test(p.message))).toBe(true);
    expect(problems.some((p) => /cweId/.test(p.message))).toBe(true);
  });

  it("rejects a non-HTTPS source URL", () => {
    const { problems } = validateDataset([
      base({ source: { name: "x", url: "http://example.com", version: null, verifiedAt: null } }),
    ]);
    expect(problems.length).toBeGreaterThan(0);
  });

  it("reports duplicate ids and references to unknown related records", () => {
    const { problems } = validateDataset([
      base({ relatedIds: ["kb-missing"] }),
      base(),
    ]);
    expect(problems.some((p) => /duplicate id/.test(p.message))).toBe(true);
    expect(problems.some((p) => /unknown id kb-missing/.test(p.message))).toBe(true);
  });

  it("refuses a dataset that is not an array", () => {
    expect(validateDataset({ not: "an array" }).problems[0].message).toMatch(/array/);
  });
});

describe("normalization and de-duplication", () => {
  it("canonicalizes case, tags and duplicate tags", () => {
    const n = normalizeRecord(base({ swcId: "swc-107", tags: ["Ether", "ether", " Calls "] }));
    expect(n.swcId).toBe("SWC-107");
    expect(n.tags).toEqual(["calls", "ether"]);
  });

  it("drops a second record for the same SWC entry and name, and reports it", () => {
    const { records, duplicates } = removeDuplicates([
      base({ id: "kb-a" }),
      base({ id: "kb-b", name: "test   vulnerability" }),
      base({ id: "kb-c", swcId: "SWC-998" }),
    ]);
    expect(records.map((r) => r.id)).toEqual(["kb-a", "kb-c"]);
    expect(duplicates).toEqual([expect.objectContaining({ kept: "kb-a", dropped: "kb-b" })]);
  });
});

describe("chunking", () => {
  it("produces four retrieval chunks with distinct kinds and the record header", () => {
    const chunks = chunkRecord(base());
    expect(chunks.map((c) => c.kind)).toEqual(["overview", "exploit", "vulnerable-code", "remediation"]);
    expect(chunks.every((c) => c.content.startsWith("Vulnerability: Test Vulnerability (SWC-999"))).toBe(true);
    expect(chunks.map((c) => c.index)).toEqual([0, 1, 2, 3]);
  });
});

describe("committed dataset", () => {
  it("validates with no problems and no duplicates", () => {
    expect(fs.existsSync(DEFAULT_DATASET)).toBe(true);
    const data = loadDataset(DEFAULT_DATASET);
    expect(data.problems).toEqual([]);
    expect(data.duplicates).toEqual([]);
    expect(data.records.length).toBeGreaterThanOrEqual(12);
  });

  it("marks every record with a source URL and an explicit verification status", () => {
    const data = loadDataset(path.resolve(DEFAULT_DATASET));
    for (const r of data.records) {
      expect(r.source.url.startsWith("https://")).toBe(true);
      expect(["unverified", "partially-verified", "verified"]).toContain(r.verification.status);
    }
  });

  it("gives every verified or partially-verified record a date and a note", () => {
    const data = loadDataset(path.resolve(DEFAULT_DATASET));
    const checked = data.records.filter((r) => r.verification.status !== "unverified");
    expect(checked.length).toBeGreaterThan(0);
    for (const r of checked) {
      expect(r.source.verifiedAt).not.toBeNull();
      expect(r.verification.note).toMatch(/SWC registry/);
    }
  });

  it("never marks a record verified unless its CWE is confirmed", () => {
    const data = loadDataset(path.resolve(DEFAULT_DATASET));
    for (const r of data.records) {
      if (r.verification.status !== "unverified") expect(r.cweId).not.toBeNull();
    }
  });
});
