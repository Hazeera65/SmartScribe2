import { describe, expect, it, vi } from "vitest";
import { staticOnlyAnalyze } from "@/lib/engines";
import { generateCorrectionReport, NothingToFixError } from "@/lib/correction";
import { CorrectionFormatError, parseCorrectionReply } from "@/lib/correction/generate";
import { checkPreservation } from "@/lib/correction/preserve";
import { compareAnalyses, compareSolhint } from "@/lib/correction/compare";
import type { AnalysisResult, VulnerabilityFinding } from "@/types/analysis";

const VULNERABLE = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Vault {
    mapping(address => uint256) public balances;
    function deposit() external payable {
        balances[msg.sender] += msg.value;
    }
    function withdraw(uint256 amount) external {
        require(balances[msg.sender] >= amount, "insufficient");
        (bool ok, ) = msg.sender.call{value: amount}("");
        require(ok, "send failed");
        balances[msg.sender] -= amount;
    }
}`;

const FIXED = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Vault {
    mapping(address => uint256) public balances;
    function deposit() external payable {
        balances[msg.sender] += msg.value;
    }
    function withdraw(uint256 amount) external {
        require(balances[msg.sender] >= amount, "insufficient");
        balances[msg.sender] -= amount;
        (bool ok, ) = msg.sender.call{value: amount}("");
        require(ok, "send failed");
    }
}`;

// Removes the public withdraw() function entirely: an unrequested breaking change.
const BREAKING = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Vault {
    mapping(address => uint256) public balances;
    function deposit() external payable {
        balances[msg.sender] += msg.value;
    }
}`;

function reply(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    correctedSource: FIXED,
    vulnerabilitiesAddressed: [{ title: "Reentrancy", swcId: "SWC-107", functionName: "withdraw", explanation: "State is updated before the call." }],
    modifications: [{ functionName: "withdraw", description: "Moved the balance update above the call.", reason: "checks-effects-interactions" }],
    interfaceChanges: [],
    compatibilityNotes: [],
    assumptions: [],
    unresolved: [],
    ...overrides,
  });
}

function finding(partial: Partial<VulnerabilityFinding>): VulnerabilityFinding {
  return {
    id: "f",
    title: "Reentrancy",
    severity: "critical",
    swcId: "SWC-107",
    functionName: "withdraw",
    line: 1,
    evidence: "msg.sender.call{value: amount}",
    explanation: "",
    risk: "",
    recommendedFix: "",
    source: "detector",
    ...partial,
  };
}

function analysis(findings: VulnerabilityFinding[], overrides: Partial<AnalysisResult> = {}): AnalysisResult {
  return {
    contractName: "Vault",
    findings,
    gasOptimizations: [],
    overallRisk: findings.length ? "critical" : "informational",
    summary: "",
    staticAnalysis: [],
    astSummary: {
      contractName: "Vault",
      solidityVersion: "^0.8.20",
      functions: [],
      stateVariables: [],
      modifiers: [],
      inherits: [],
      usesExternalCalls: true,
      usesDelegateCall: false,
    },
    retrievedContext: [],
    meta: { analyzedAt: "", engine: "hybrid", providersUsed: ["solc-js", "ast-detectors"] },
    ...overrides,
  };
}

describe("parseCorrectionReply (schema validation of model output)", () => {
  it("accepts a well-formed reply", () => {
    const parsed = parseCorrectionReply(reply());
    expect(parsed.correctedSource).toBe(FIXED);
    expect(parsed.vulnerabilitiesAddressed[0].swcId).toBe("SWC-107");
  });

  it("accepts a reply wrapped in markdown fences", () => {
    expect(parseCorrectionReply("```json\n" + reply() + "\n```").correctedSource).toBe(FIXED);
  });

  it("rejects non-JSON prose", () => {
    expect(() => parseCorrectionReply("Here is your fixed contract: ...")).toThrow(CorrectionFormatError);
  });

  it("rejects an empty correctedSource", () => {
    expect(() => parseCorrectionReply(reply({ correctedSource: "" }))).toThrow(/correctedSource/);
  });

  it("rejects a reply missing the corrected source entirely", () => {
    const withoutSource = JSON.parse(reply());
    delete withoutSource.correctedSource;
    expect(() => parseCorrectionReply(JSON.stringify(withoutSource))).toThrow(CorrectionFormatError);
  });
});

describe("compareAnalyses (statuses come from analysis results)", () => {
  it("marks a detector finding resolved when the corrected analysis no longer reports it", () => {
    const before = analysis([finding({})]);
    const after = analysis([]);
    const report = compareAnalyses(before, after);
    expect(report.items).toEqual([expect.objectContaining({ status: "resolved" })]);
    expect(report.counts.resolved).toBe(1);
    expect(report.severity.before.critical).toBe(1);
    expect(report.severity.after.critical).toBe(0);
  });

  it("matches the same issue despite a shifted line number", () => {
    const before = analysis([finding({ line: 7 })]);
    const after = analysis([finding({ line: 19 })]);
    const report = compareAnalyses(before, after);
    expect(report.items.map((i) => i.status)).toEqual(["remaining"]);
  });

  it("reports a detector finding that appears only after the fix as newly introduced", () => {
    const before = analysis([]);
    const after = analysis([finding({ swcId: "SWC-115", title: "tx.origin", functionName: "owner", evidence: "tx.origin" })]);
    const report = compareAnalyses(before, after);
    expect(report.items).toEqual([expect.objectContaining({ status: "newly-introduced" })]);
    expect(report.counts.newlyIntroduced).toBe(1);
  });

  it("does not count an LLM-only finding as resolved or introduced", () => {
    const aiOnly = finding({ source: "ai", swcId: "SWC-999", functionName: undefined });
    const resolvedCheck = compareAnalyses(analysis([aiOnly]), analysis([]));
    expect(resolvedCheck.items[0].status).toBe("inconclusive");
    expect(resolvedCheck.counts.resolved).toBe(0);

    const introducedCheck = compareAnalyses(analysis([]), analysis([aiOnly]));
    expect(introducedCheck.items[0].status).toBe("inconclusive");
    expect(introducedCheck.counts.newlyIntroduced).toBe(0);
    expect(introducedCheck.counts.unverified).toBe(1);
  });

  it("makes every status inconclusive when the corrected code does not compile", () => {
    const broken = analysis([], {
      astSummary: { ...analysis([]).astSummary, compileError: "ParserError: expected ;" },
    });
    const report = compareAnalyses(analysis([finding({})]), broken);
    expect(report.correctedAnalyzable).toBe(false);
    expect(report.items.every((i) => i.status === "inconclusive")).toBe(true);
    expect(report.correctedAnalysisNote).toMatch(/did not compile/);
  });
});

describe("checkPreservation (recompiles both versions)", () => {
  it("finds no breaking change when the surface and storage are intact", async () => {
    const report = await checkPreservation(VULNERABLE, FIXED, []);
    expect(report.checked).toBe(true);
    expect(report.issues.filter((i) => i.breaking)).toEqual([]);
    expect(report.requiresReview).toBe(false);
  });

  it("flags a removed public function that the proposal did not declare", async () => {
    const report = await checkPreservation(VULNERABLE, BREAKING, []);
    expect(report.issues).toEqual([
      expect.objectContaining({ kind: "function-removed", breaking: true, declared: false }),
    ]);
    expect(report.requiresReview).toBe(true);
  });

  it("does not require review when the removal is explicitly declared", async () => {
    const report = await checkPreservation(VULNERABLE, BREAKING, ["withdraw() was removed because it was unsafe"]);
    expect(report.issues[0].declared).toBe(true);
    expect(report.requiresReview).toBe(false);
  });

  it("detects storage reordering, which changes slot positions", async () => {
    const reordered = `pragma solidity ^0.8.20;
contract Vault {
    uint256 public total;
    mapping(address => uint256) public balances;
    function deposit() external payable { balances[msg.sender] += msg.value; total += msg.value; }
    function withdraw(uint256 amount) external { require(balances[msg.sender] >= amount); balances[msg.sender] -= amount; }
}`;
    const withTotal = `pragma solidity ^0.8.20;
contract Vault {
    mapping(address => uint256) public balances;
    uint256 public total;
    function deposit() external payable { balances[msg.sender] += msg.value; total += msg.value; }
    function withdraw(uint256 amount) external { require(balances[msg.sender] >= amount); balances[msg.sender] -= amount; }
}`;
    const report = await checkPreservation(reordered, withTotal, []);
    expect(report.issues.map((i) => i.kind)).toContain("state-variable-reordered");
  });

  it("reports that the check did not run when a version does not compile", async () => {
    const report = await checkPreservation(VULNERABLE, "contract Broken { function f( }", []);
    expect(report.checked).toBe(false);
    expect(report.compileErrors.corrected).toBeTruthy();
  });
});

describe("generateCorrectionReport (end to end with a controlled model double)", () => {
  // Real deterministic analysis; the model is a test double returning a known reply.
  const deps = (text: string) => ({
    analyze: (src: string) => staticOnlyAnalyze(src),
    generate: vi.fn().mockResolvedValue({ text, providerId: "test-double", model: "double-1", fallbacksFrom: [] }),
  });

  it("resolves the reentrancy finding using reanalysis of the corrected code", async () => {
    const report = await generateCorrectionReport(VULNERABLE, deps(reply()));

    expect(report.originalAnalysis.findings.some((f) => f.swcId === "SWC-107")).toBe(true);
    expect(report.correctedAnalysis.findings.some((f) => f.swcId === "SWC-107")).toBe(false);
    expect(report.comparison.items.some((i) => i.status === "resolved" && i.original?.swcId === "SWC-107")).toBe(true);
    expect(report.comparison.counts.newlyIntroduced).toBe(0);
    expect(report.preservation.requiresReview).toBe(false);
    expect(report.warnings).toEqual([]);
    expect(report.disclaimer).toMatch(/not a guarantee of security/);
  });

  it("never reports the original source as modified", async () => {
    const before = VULNERABLE;
    const report = await generateCorrectionReport(VULNERABLE, deps(reply()));
    expect(VULNERABLE).toBe(before);
    expect(report.originalAnalysis.astSummary.compileError).toBeUndefined();
    expect(report.originalSourceHash).not.toBe(report.correctedSourceHash);
  });

  it("warns when the proposal silently removes a public function", async () => {
    const report = await generateCorrectionReport(VULNERABLE, deps(reply({ correctedSource: BREAKING })));
    expect(report.preservation.requiresReview).toBe(true);
    expect(report.warnings.some((w) => /without declaring it/.test(w))).toBe(true);
  });

  it("rejects a reply that returns the original source unchanged", async () => {
    await expect(generateCorrectionReport(VULNERABLE, deps(reply({ correctedSource: VULNERABLE })))).rejects.toThrow(
      /unchanged/
    );
  });

  it("surfaces malformed model output instead of applying it", async () => {
    await expect(generateCorrectionReport(VULNERABLE, deps("sorry, I cannot help"))).rejects.toBeInstanceOf(
      CorrectionFormatError
    );
  });

  it("refuses to generate a fix for a contract with no findings", async () => {
    const clean = `pragma solidity ^0.8.20;
contract Safe { uint256 public x; function set(uint256 v) external { x = v; } }`;
    await expect(generateCorrectionReport(clean, deps(reply()))).rejects.toBeInstanceOf(NothingToFixError);
  });
});

describe("compareSolhint (warnings compared by rule, not by line)", () => {
  const solhint = (ruleId: string, line: number) => ({ ruleId, severity: 1, message: "m", line, column: 1 });
  const withSolhint = (issues: ReturnType<typeof solhint>[], status: "ok" | "failed" = "ok") =>
    analysis([], { staticAnalysis: issues, meta: { analyzedAt: "", engine: "hybrid", providersUsed: [], solhintStatus: status } });

  it("resolves a rule that disappears, even when lines shift", () => {
    const r = compareSolhint(withSolhint([solhint("no-empty-blocks", 4)]), withSolhint([]));
    expect(r.items).toEqual([expect.objectContaining({ ruleId: "no-empty-blocks", status: "resolved" })]);
  });

  it("keeps a rule with the same count as remaining even when its line moved", () => {
    const r = compareSolhint(withSolhint([solhint("max-line-length", 4)]), withSolhint([solhint("max-line-length", 40)]));
    expect(r.items[0].status).toBe("remaining");
  });

  it("reports a new rule as newly introduced", () => {
    const r = compareSolhint(withSolhint([]), withSolhint([solhint("reason-string", 9)]));
    expect(r.items[0]).toEqual(expect.objectContaining({ status: "newly-introduced", correctedCount: 1 }));
  });

  it("counts partial reductions as resolved occurrences", () => {
    const r = compareSolhint(
      withSolhint([solhint("no-empty-blocks", 1), solhint("no-empty-blocks", 2)]),
      withSolhint([solhint("no-empty-blocks", 1)])
    );
    expect(r.items[0].status).toBe("resolved");
    expect(r.items[0].basis).toMatch(/1 fewer/);
  });

  it("is inconclusive for every rule when Solhint failed on either side", () => {
    const r = compareSolhint(withSolhint([solhint("a", 1)], "failed"), withSolhint([]));
    expect(r.comparable).toBe(false);
    expect(r.items.every((i) => i.status === "inconclusive")).toBe(true);
  });
});
