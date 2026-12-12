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
