import type { AnalysisResult, Severity, VulnerabilityFinding } from "@/types/analysis";

/**
 * Compares two analyses produced by the SAME pipeline (hybridAnalyze).
 *
 * A status is a claim about what the analyzers observed, never about what the
 * LLM said it changed:
 *
 *   resolved          a detector-proven finding is not reproduced in the
 *                     corrected analysis, which compiled and ran normally
 *   remaining         a finding matches one in the corrected analysis
 *   newly-introduced  a detector-proven finding appears only in the corrected code
 *   inconclusive      the result cannot be established: the corrected code did not
 *                     compile, or the finding is LLM-only (unverified) and so its
 *                     absence or presence proves nothing
 *
 * Matching uses the SWC identifier, the enclosing function name and the
 * overlap of evidence tokens. Line numbers are not used because edits shift them.
 */

export type ComparisonStatus = "resolved" | "remaining" | "newly-introduced" | "inconclusive";

export interface ComparisonItem {
  status: ComparisonStatus;
  original?: VulnerabilityFinding;
  corrected?: VulnerabilityFinding;
  /** Why this status was assigned, in plain English. */
  basis: string;
  /** True when the finding came only from the LLM (not a detector). */
  unverified: boolean;
}

export interface SeverityCounts {
  critical: number;
  high: number;
  medium: number;
  low: number;
  informational: number;
  gas: number;
  total: number;
}

export interface SolhintComparisonItem {
  ruleId: string;
  status: ComparisonStatus;
  originalCount: number;
  correctedCount: number;
  basis: string;
}

export interface SolhintComparison {
  /** False when Solhint did not run on one side, so its warnings cannot be compared. */
  comparable: boolean;
  items: SolhintComparisonItem[];
  counts: { resolved: number; remaining: number; newlyIntroduced: number; inconclusive: number };
}

export interface ComparisonReport {
  /** False when the corrected code could not be analyzed, so no status is conclusive. */
  correctedAnalyzable: boolean;
  /** Solhint warnings compared by rule. Line numbers are not used. */
  solhint: SolhintComparison;
  correctedAnalysisNote?: string;
  items: ComparisonItem[];
  counts: {
    resolved: number;
    remaining: number;
    newlyIntroduced: number;
    inconclusive: number;
    unverified: number;
  };
  severity: { before: SeverityCounts; after: SeverityCounts };
  overallRisk: { before: Severity; after: Severity };
}

const SEVERITIES: Array<keyof Omit<SeverityCounts, "total">> = [
  "critical",
  "high",
  "medium",
  "low",
  "informational",
  "gas",
];

export function countBySeverity(findings: VulnerabilityFinding[]): SeverityCounts {
  const counts: SeverityCounts = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    informational: 0,
    gas: 0,
    total: findings.length,
  };
  for (const f of findings) {
    if (SEVERITIES.includes(f.severity as keyof Omit<SeverityCounts, "total">)) {
      counts[f.severity as keyof Omit<SeverityCounts, "total">] += 1;
    }
  }
  return counts;
}

/** Whether a finding was proven by a deterministic detector (directly or merged). */
export function isDetectorProven(f: VulnerabilityFinding): boolean {
  return f.source === "detector" || f.source === "hybrid";
}

function tokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9_]+/)
      .filter((t) => t.length > 2)
  );
}

function jaccard(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}

/** Two findings describe the same issue if they agree on the SWC class and function, and their evidence overlaps. */
function sameIssue(a: VulnerabilityFinding, b: VulnerabilityFinding): boolean {
  if (a.swcId && b.swcId) {
    if (a.swcId.toUpperCase() !== b.swcId.toUpperCase()) return false;
  } else if (jaccard(a.title, b.title) < 0.5) {
    return false;
  }
  if (a.functionName && b.functionName && a.functionName !== b.functionName) return false;
  return true;
}

function similarity(a: VulnerabilityFinding, b: VulnerabilityFinding): number {
  let score = jaccard(a.evidence, b.evidence) + jaccard(a.title, b.title) * 0.5;
  if (a.functionName && a.functionName === b.functionName) score += 1;
  return score;
}

/**
 * Compares Solhint warnings rule by rule. Counts are compared, not lines,
 * because edits move lines. A rule that disappears is "resolved" only when
 * Solhint ran successfully on both versions.
 */
export function compareSolhint(original: AnalysisResult, corrected: AnalysisResult): SolhintComparison {
  const comparable = original.meta.solhintStatus === "ok" && corrected.meta.solhintStatus === "ok";
  const count = (issues: AnalysisResult["staticAnalysis"]) => {
    const m = new Map<string, number>();
    for (const i of issues) m.set(i.ruleId, (m.get(i.ruleId) ?? 0) + 1);
    return m;
  };
  const before = count(original.staticAnalysis);
  const after = count(corrected.staticAnalysis);
  const rules = [...new Set([...before.keys(), ...after.keys()])].sort();

  const items: SolhintComparisonItem[] = rules.map((ruleId) => {
    const originalCount = before.get(ruleId) ?? 0;
    const correctedCount = after.get(ruleId) ?? 0;
    if (!comparable) {
      return { ruleId, status: "inconclusive", originalCount, correctedCount, basis: "Solhint did not run on one of the versions, so its warnings cannot be compared." };
    }
    if (originalCount > 0 && correctedCount === 0) {
      return { ruleId, status: "resolved", originalCount, correctedCount, basis: "Solhint no longer reports this rule." };
    }
    if (originalCount > correctedCount && correctedCount > 0) {
      return { ruleId, status: "resolved", originalCount, correctedCount, basis: `Solhint reports ${originalCount - correctedCount} fewer occurrence(s) of this rule.` };
    }
    if (correctedCount > originalCount) {
      return { ruleId, status: "newly-introduced", originalCount, correctedCount, basis: `Solhint reports ${correctedCount - originalCount} more occurrence(s) of this rule.` };
    }
    return { ruleId, status: "remaining", originalCount, correctedCount, basis: "Solhint still reports this rule with the same count." };
  });

  return {
    comparable,
    items,
    counts: {
      resolved: items.filter((i) => i.status === "resolved").length,
      remaining: items.filter((i) => i.status === "remaining").length,
      newlyIntroduced: items.filter((i) => i.status === "newly-introduced").length,
      inconclusive: items.filter((i) => i.status === "inconclusive").length,
    },
  };
}

export function compareAnalyses(original: AnalysisResult, corrected: AnalysisResult): ComparisonReport {
  const correctedAnalyzable = !corrected.astSummary.compileError;
  const correctedAiAvailable = Boolean(corrected.meta.aiProvider);

  const items: ComparisonItem[] = [];
  const unmatchedCorrected = new Set(corrected.findings.map((_, i) => i));

  for (const orig of original.findings) {
    let best: { index: number; score: number } | null = null;
    corrected.findings.forEach((cand, index) => {
      if (!unmatchedCorrected.has(index) || !sameIssue(orig, cand)) return;
      const score = similarity(orig, cand);
      if (!best || score > best.score) best = { index, score };
    });

    if (best) {
      const matchIndex = (best as { index: number }).index;
      unmatchedCorrected.delete(matchIndex);
      items.push({
        status: "remaining",
        original: orig,
        corrected: corrected.findings[matchIndex],
        basis: "The same issue is still reported in the corrected code.",
        unverified: !isDetectorProven(orig) && !isDetectorProven(corrected.findings[matchIndex]),
      });
      continue;
    }

    if (!correctedAnalyzable) {
      items.push({
        status: "inconclusive",
        original: orig,
        basis: "The corrected code did not compile, so the analysis cannot tell whether this issue is gone.",
        unverified: !isDetectorProven(orig),
      });
      continue;
    }

    if (!isDetectorProven(orig)) {
      items.push({
        status: "inconclusive",
        original: orig,
        basis:
          "This finding came only from the AI reasoning step, which is not deterministic. Its absence in the corrected analysis does not prove it was fixed.",
        unverified: true,
      });
      continue;
    }

    items.push({
      status: "resolved",
      original: orig,
      basis: "A deterministic detector no longer reports this issue in the corrected code.",
      unverified: false,
    });
  }

  for (const index of unmatchedCorrected) {
    const cand = corrected.findings[index];
    if (!correctedAnalyzable) {
      items.push({
        status: "inconclusive",
        corrected: cand,
        basis: "The corrected code did not compile, so new findings cannot be assessed.",
        unverified: !isDetectorProven(cand),
      });
    } else if (!isDetectorProven(cand)) {
      items.push({
        status: "inconclusive",
        corrected: cand,
        basis: "This finding came only from the AI reasoning step in the corrected analysis. It is unverified and not counted as introduced.",
        unverified: true,
      });
    } else {
      items.push({
        status: "newly-introduced",
        corrected: cand,
        basis: "A deterministic detector reports this issue only in the corrected code.",
        unverified: false,
      });
    }
  }

  // Corrected code without AI reasoning cannot confirm AI-only original findings either.
  const note =
    !correctedAnalyzable
      ? `The corrected code did not compile: ${corrected.astSummary.compileError?.split("\n")[0] ?? "unknown error"}`
      : !correctedAiAvailable && original.meta.aiProvider
        ? "AI reasoning was unavailable for the corrected analysis, so AI-only findings could not be re-checked."
        : undefined;

  const counts = {
    resolved: items.filter((i) => i.status === "resolved").length,
    remaining: items.filter((i) => i.status === "remaining").length,
    newlyIntroduced: items.filter((i) => i.status === "newly-introduced").length,
    inconclusive: items.filter((i) => i.status === "inconclusive").length,
    unverified: items.filter((i) => i.unverified).length,
  };

  return {
    correctedAnalyzable,
    correctedAnalysisNote: note,
    solhint: compareSolhint(original, corrected),
    items,
    counts,
    severity: {
      before: countBySeverity(original.findings),
      after: countBySeverity(corrected.findings),
    },
    overallRisk: { before: original.overallRisk, after: corrected.overallRisk },
  };
}
