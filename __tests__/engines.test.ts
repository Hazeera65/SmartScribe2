import { describe, expect, it } from "vitest";
import { mergeFindings, solhintOnlyAnalyze, staticOnlyAnalyze } from "@/lib/engines";
import fs from "node:fs";
import path from "node:path";
import type { VulnerabilityFinding } from "@/types/analysis";

const CONTRACTS = path.join(__dirname, "../eval/contracts");

function finding(overrides: Partial<VulnerabilityFinding> = {}): VulnerabilityFinding {
  return {
    id: "f",
    title: "t",
    severity: "medium",
    evidence: "e",
    explanation: "x",
    risk: "r",
    recommendedFix: "fix",
    source: "detector",
    ...overrides,
  };
}

describe("mergeFindings", () => {
  it("keeps a detector finding the model failed to mention", () => {
    // The whole point of merging: the model cannot silently erase a proven bug.
    const detector = [finding({ swcId: "SWC-107", line: 10, title: "Reentrancy" })];
    const merged = mergeFindings(detector, []);

    expect(merged).toHaveLength(1);
    expect(merged[0].swcId).toBe("SWC-107");
    expect(merged[0].source).toBe("hybrid");
  });

  it("does not duplicate a finding both layers report", () => {
    const detector = [finding({ swcId: "SWC-107", line: 10 })];
    const ai = [finding({ swcId: "SWC-107", line: 10, source: "ai" })];

    expect(mergeFindings(detector, ai)).toHaveLength(1);
  });

  it("keeps the detector's proven severity and line when both report it", () => {
    const detector = [finding({ swcId: "SWC-107", line: 10, severity: "critical" })];
    const ai = [finding({ swcId: "SWC-107", line: 10, severity: "low", source: "ai" })];

    const merged = mergeFindings(detector, ai);
    expect(merged[0].severity).toBe("critical");
    expect(merged[0].line).toBe(10);
  });

  it("adopts the model's richer prose", () => {
    const detector = [finding({ swcId: "SWC-107", line: 10, explanation: "short" })];
    const ai = [
      finding({
        swcId: "SWC-107",
        line: 10,
        explanation: "a considerably longer and more useful explanation",
        source: "ai",
      }),
    ];

    expect(mergeFindings(detector, ai)[0].explanation).toBe(
      "a considerably longer and more useful explanation"
    );
  });

  it("keeps AI-only findings the detectors don't cover", () => {
    const ai = [finding({ swcId: "SWC-128", line: 42, source: "ai" })];
    const merged = mergeFindings([], ai);

    expect(merged).toHaveLength(1);
    expect(merged[0].source).toBe("ai");
  });

  it("treats the same SWC on a different line as a separate finding", () => {
    const detector = [finding({ swcId: "SWC-107", line: 10 })];
    const ai = [finding({ swcId: "SWC-107", line: 99, source: "ai" })];

    expect(mergeFindings(detector, ai)).toHaveLength(2);
  });

  it("sorts worst-severity first", () => {
    const merged = mergeFindings(
      [finding({ swcId: "A", line: 1, severity: "low" })],
      [
        finding({ swcId: "B", line: 2, severity: "critical", source: "ai" }),
        finding({ swcId: "C", line: 3, severity: "medium", source: "ai" }),
      ]
    );

    expect(merged.map((f) => f.severity)).toEqual(["critical", "medium", "low"]);
  });
});

describe("solhintOnlyAnalyze", () => {
  it("reports the engine honestly rather than claiming to be hybrid", async () => {
    const result = await solhintOnlyAnalyze("contract A { }");
    expect(result.meta.engine).toBe("solhint-only");
    expect(result.meta.providersUsed).toEqual(["solhint"]);
  });

  it("finds no security issue in the vulnerable reentrancy contract", async () => {
    // Documents the gap the detectors exist to close: Solhint's reentrancy rule
    // only tracks .send/.transfer, so a .call{value:} violation reads as clean.
    const source = fs.readFileSync(path.join(CONTRACTS, "reentrancy.sol"), "utf-8");
    const result = await solhintOnlyAnalyze(source);

    const security = result.findings.filter((f) => !f.title.startsWith("gas-"));
    expect(security).toHaveLength(0);
  });
});

describe("staticOnlyAnalyze", () => {
  it("runs with no API keys and still returns real findings", async () => {
    const source = fs.readFileSync(path.join(CONTRACTS, "reentrancy.sol"), "utf-8");
    const result = await staticOnlyAnalyze(source);

    expect(result.meta.engine).toBe("static-only");
    expect(result.meta.providersUsed).not.toContain("gemini");
    expect(result.findings.some((f) => f.swcId === "SWC-107")).toBe(true);
    expect(result.overallRisk).toBe("critical");
  });

  it("returns a clean result for the safe control contract", async () => {
    const source = fs.readFileSync(path.join(CONTRACTS, "safe-vault.sol"), "utf-8");
    const result = await staticOnlyAnalyze(source);

    expect(result.findings).toEqual([]);
    expect(result.overallRisk).toBe("informational");
  });

  it("records a duration for the evaluation write-up", async () => {
    const result = await staticOnlyAnalyze("contract A { }");
    expect(result.meta.durationMs).toBeGreaterThanOrEqual(0);
  });
});
