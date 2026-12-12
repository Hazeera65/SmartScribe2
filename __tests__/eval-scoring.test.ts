import { describe, expect, it } from "vitest";
import {
  addTally,
  computeMetrics,
  matchesExpectation,
  scoreContract,
} from "@/lib/eval-scoring";
import type { VulnerabilityFinding } from "@/types/analysis";

function finding(overrides: Partial<VulnerabilityFinding> = {}): VulnerabilityFinding {
  return {
    id: "f",
    title: "Some finding",
    severity: "high",
    evidence: "",
    explanation: "",
    risk: "",
    recommendedFix: "",
    source: "detector",
    ...overrides,
  };
}

describe("matchesExpectation", () => {
  it("matches on SWC id, case-insensitively", () => {
    expect(
      matchesExpectation(finding({ swcId: "swc-107" }), { swcId: "SWC-107", keywords: [] })
    ).toBe(true);
  });

  it("matches on a keyword in the title", () => {
    expect(
      matchesExpectation(finding({ title: "Reentrancy in withdraw" }), {
        swcId: "SWC-999",
        keywords: ["reentran"],
      })
    ).toBe(true);
  });

  it("matches on a keyword in the explanation or evidence", () => {
    expect(
      matchesExpectation(finding({ explanation: "uses tx.origin for auth" }), {
        swcId: "SWC-999",
        keywords: ["tx.origin"],
      })
    ).toBe(true);
  });

  it("does not match an unrelated finding", () => {
    expect(
      matchesExpectation(finding({ title: "Gas tip" }), { swcId: "SWC-107", keywords: ["reentran"] })
    ).toBe(false);
  });
});

describe("scoreContract", () => {
  const expected = [
    { swcId: "SWC-107", keywords: ["reentran"] },
    { swcId: "SWC-104", keywords: ["unchecked call"] },
  ];

  it("scores a perfect run", () => {
    const findings = [finding({ swcId: "SWC-107" }), finding({ swcId: "SWC-104" })];
    expect(scoreContract(findings, expected)).toEqual({ tp: 2, fp: 0, fn: 0, errors: 0 });
  });

  it("counts a missed label as a false negative", () => {
    expect(scoreContract([finding({ swcId: "SWC-107" })], expected)).toEqual({
      tp: 1,
      fp: 0,
      fn: 1,
      errors: 0,
    });
  });

  it("counts an unlabeled finding as a false positive", () => {
    const findings = [finding({ swcId: "SWC-107" }), finding({ swcId: "SWC-333", title: "other" })];
    expect(scoreContract(findings, expected)).toEqual({ tp: 1, fp: 1, fn: 1, errors: 0 });
  });

  it("does not let duplicate reports inflate recall", () => {
    // Five reports of one labeled bug is 1 TP and 4 FP, not 5 TP.
    const findings = Array.from({ length: 5 }, () => finding({ swcId: "SWC-107" }));
    expect(scoreContract(findings, expected)).toEqual({ tp: 1, fp: 4, fn: 1, errors: 0 });
  });

  it("scores a clean contract with no findings as perfect", () => {
    expect(scoreContract([], [])).toEqual({ tp: 0, fp: 0, fn: 0, errors: 0 });
  });

  it("penalizes findings on a contract labeled clean", () => {
    expect(scoreContract([finding()], [])).toEqual({ tp: 0, fp: 1, fn: 0, errors: 0 });
  });
});

describe("computeMetrics", () => {
  it("computes precision, recall and F1", () => {
    const m = computeMetrics({ tp: 3, fp: 1, fn: 1, errors: 0 });
    expect(m.precision).toBeCloseTo(0.75);
    expect(m.recall).toBeCloseTo(0.75);
    expect(m.f1).toBeCloseTo(0.75);
  });

  it("treats 'found nothing, nothing to find' as perfect rather than NaN", () => {
    // This is the clean-control case and it must be countable.
    const m = computeMetrics({ tp: 0, fp: 0, fn: 0, errors: 0 });
    expect(m.precision).toBe(1);
    expect(m.recall).toBe(1);
    expect(m.f1).toBe(1);
  });

  it("scores an engine that reports only noise at zero", () => {
    const m = computeMetrics({ tp: 0, fp: 5, fn: 2, errors: 0 });
    expect(m.precision).toBe(0);
    expect(m.recall).toBe(0);
    expect(m.f1).toBe(0);
  });

  it("handles perfect precision with partial recall", () => {
    const m = computeMetrics({ tp: 1, fp: 0, fn: 3, errors: 0 });
    expect(m.precision).toBe(1);
    expect(m.recall).toBeCloseTo(0.25);
    expect(m.f1).toBeCloseTo(0.4);
  });
});

describe("addTally", () => {
  it("sums component-wise", () => {
    expect(
      addTally({ tp: 1, fp: 2, fn: 3, errors: 4 }, { tp: 10, fp: 20, fn: 30, errors: 40 })
    ).toEqual({ tp: 11, fp: 22, fn: 33, errors: 44 });
  });
});
