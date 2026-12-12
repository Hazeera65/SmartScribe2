import { describe, expect, it } from "vitest";
import { aggregateFixOutcomes, type FixOutcome } from "@/lib/bench/fix-metrics";
import { scoreChatReply, aggregateChatScores } from "@/lib/bench/chat-score";

const base: FixOutcome = {
  file: "a.sol",
  expectedSwcIds: ["SWC-107"],
  generated: true,
  changed: true,
  correctedCompiles: true,
  resolvedSwcIds: ["SWC-107"],
  newlyIntroduced: 0,
  requiresReview: false,
};

describe("aggregateFixOutcomes (hand-computed)", () => {
  it("computes resolution, regression, compile and review rates", () => {
    const m = aggregateFixOutcomes([
      base,
      { ...base, file: "b.sol", expectedSwcIds: ["SWC-104", "SWC-107"], resolvedSwcIds: ["SWC-104"] },
      { ...base, file: "c.sol", newlyIntroduced: 1, requiresReview: true, correctedCompiles: false },
      { ...base, file: "d.sol", generated: false, failureReason: "model reply malformed", changed: false, correctedCompiles: false, resolvedSwcIds: [] },
    ]);
    expect(m.contracts).toBe(4);
    expect(m.generated).toBe(3);
    expect(m.generationRate).toBe(0.75);
    // Labelled pairs: 1 + 2 + 1 + 1 = 5. Resolved: 1 (a) + 1 (b, SWC-104 only) + 1 (c) + 0 (d) = 3.
    expect(m.expectedPairs).toBe(5);
    expect(m.resolvedPairs).toBe(3);
    expect(m.resolutionRate).toBe(0.6);
    expect(m.regressionRate).toBeCloseTo(1 / 3);
    expect(m.reviewRate).toBeCloseTo(1 / 3);
    expect(m.compileRate).toBeCloseTo(2 / 3);
    expect(m.failures).toEqual([{ file: "d.sol", reason: "model reply malformed" }]);
  });

  it("reports resolution as null when there are no labelled expectations", () => {
    expect(aggregateFixOutcomes([{ ...base, expectedSwcIds: [] }]).resolutionRate).toBeNull();
  });

  it("does not count failed generations as regressions or compiles", () => {
    const m = aggregateFixOutcomes([{ ...base, generated: false, newlyIntroduced: 5, correctedCompiles: true }]);
    expect(m.regressionRate).toBe(0);
    expect(m.compileRate).toBe(0);
  });
});

describe("scoreChatReply", () => {
  it("passes when every required term is present, case-insensitively", () => {
    const s = scoreChatReply("The Vault.withdraw() function has a REENTRANCY risk.", { mustMention: ["withdraw", "reentrancy"] });
    expect(s.passed).toBe(true);
    expect(s.coverage).toBe(1);
  });

  it("fails and lists what is missing", () => {
    const s = scoreChatReply("It looks fine.", { mustMention: ["withdraw", "reentrancy"] });
    expect(s.passed).toBe(false);
    expect(s.missing).toEqual(["withdraw", "reentrancy"]);
  });

  it("fails when a forbidden claim appears", () => {
    const s = scoreChatReply("The reentrancy issue is resolved.", { mustMention: ["reentrancy"], mustNotMention: ["resolved"] });
    expect(s.passed).toBe(false);
    expect(s.forbiddenFound).toEqual(["resolved"]);
  });

  it("aggregates pass rate and mean coverage", () => {
    const agg = aggregateChatScores([
      { coverage: 1, missing: [], forbiddenFound: [], passed: true },
      { coverage: 0.5, missing: ["x"], forbiddenFound: [], passed: false },
    ]);
    expect(agg.passRate).toBe(0.5);
    expect(agg.meanCoverage).toBe(0.75);
  });
});

import { detectorMetrics } from "@/lib/bench/detector-metrics";

describe("detectorMetrics (hand-computed)", () => {
  it("counts TP, FP, FN and TN per identifier, and computes precision, recall and F1", () => {
    const m = detectorMetrics(
      [
        { file: "a", expected: ["SWC-107"], predicted: ["SWC-107"] }, // TP for 107
        { file: "b", expected: ["SWC-107"], predicted: [] }, // FN for 107
        { file: "c", expected: [], predicted: ["SWC-107"] }, // FP for 107
        { file: "d", expected: [], predicted: [] }, // TN for 107
        { file: "e", expected: ["SWC-104"], predicted: ["SWC-104"] }, // TP for 104
      ],
      ["SWC-107", "SWC-104"]
    );
    const r107 = m.perClass.find((c) => c.swc === "SWC-107")!;
    expect([r107.tp, r107.fp, r107.fn, r107.tn]).toEqual([1, 1, 1, 2]);
    expect(r107.precision).toBe(0.5);
    expect(r107.recall).toBe(0.5);
    expect(r107.f1).toBe(0.5);
    const r104 = m.perClass.find((c) => c.swc === "SWC-104")!;
    expect(r104.precision).toBe(1);
    expect(r104.recall).toBe(1);
    expect(m.micro.tp).toBe(2);
    expect(m.micro.fp).toBe(1);
    expect(m.micro.fn).toBe(1);
  });

  it("returns null for precision or recall where the denominator is zero", () => {
    const m = detectorMetrics([{ file: "a", expected: [], predicted: [] }], ["SWC-120"]);
    expect(m.perClass[0].precision).toBeNull();
    expect(m.perClass[0].recall).toBeNull();
  });
});
