import type { VulnerabilityFinding } from "@/types/analysis";

export interface ExpectedVuln {
  swcId: string;
  keywords: string[];
}

export interface GroundTruthEntry {
  file: string;
  expected: ExpectedVuln[];
}

export interface ScoreTally {
  tp: number;
  fp: number;
  fn: number;
  errors: number;
}

export interface Metrics {
  precision: number;
  recall: number;
  f1: number;
}

export const EMPTY_TALLY: ScoreTally = { tp: 0, fp: 0, fn: 0, errors: 0 };

function findingText(f: VulnerabilityFinding): string {
  return `${f.title} ${f.explanation} ${f.evidence} ${f.swcId ?? ""}`.toLowerCase();
}

/** A finding matches an expectation on SWC id, or on any labeled keyword. */
export function matchesExpectation(finding: VulnerabilityFinding, expected: ExpectedVuln): boolean {
  if (finding.swcId && finding.swcId.toUpperCase() === expected.swcId.toUpperCase()) return true;
  const text = findingText(finding);
  return expected.keywords.some((kw) => text.includes(kw.toLowerCase()));
}

/**
 * Scores one contract's findings against its labels.
 *
 * Each expectation can be satisfied at most once, so an engine that reports
 * "reentrancy" five times for one labeled reentrancy bug scores 1 TP and 4 FP
 * rather than inflating recall. Findings that match no label count as false
 * positives — see the caveat in scripts/evaluate.ts about what that does and
 * doesn't prove.
 */
export function scoreContract(
  findings: VulnerabilityFinding[],
  expected: ExpectedVuln[]
): ScoreTally {
  const remaining = [...expected];
  let tp = 0;
  let fp = 0;

  for (const finding of findings) {
    const idx = remaining.findIndex((e) => matchesExpectation(finding, e));
    if (idx >= 0) {
      tp++;
      remaining.splice(idx, 1);
    } else {
      fp++;
    }
  }

  return { tp, fp, fn: remaining.length, errors: 0 };
}

export function addTally(a: ScoreTally, b: ScoreTally): ScoreTally {
  return {
    tp: a.tp + b.tp,
    fp: a.fp + b.fp,
    fn: a.fn + b.fn,
    errors: a.errors + b.errors,
  };
}

/**
 * Precision/recall/F1 with the degenerate cases pinned explicitly:
 * an engine that reports nothing on a corpus with nothing to find scores 1.0,
 * not NaN — that's the safe-contract control case and it has to be countable.
 */
export function computeMetrics(t: ScoreTally): Metrics {
  const precision = t.tp + t.fp === 0 ? 1 : t.tp / (t.tp + t.fp);
  const recall = t.tp + t.fn === 0 ? 1 : t.tp / (t.tp + t.fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return { precision, recall, f1 };
}

export function formatMarkdownReport(
  rows: Array<{ engine: string; tally: ScoreTally; metrics: Metrics }>,
  runAt = new Date()
): string {
  return [
    "# SmartScribe Evaluation Results",
    "",
    `Run: ${runAt.toISOString()}`,
    "",
    "| Engine | TP | FP | FN | Errors | Precision | Recall | F1 |",
    "|---|---|---|---|---|---|---|---|",
    ...rows.map(
      ({ engine, tally, metrics }) =>
        `| ${engine} | ${tally.tp} | ${tally.fp} | ${tally.fn} | ${tally.errors} | ` +
        `${metrics.precision.toFixed(2)} | ${metrics.recall.toFixed(2)} | ${metrics.f1.toFixed(2)} |`
    ),
    "",
    "## How to read these numbers",
    "",
    "**This is an internal regression benchmark, not an independent validation.**",
    "The AST detectors were written against these same vulnerability categories,",
    "so a high score on this corpus is partly overfitting by construction. It",
    "demonstrates the detectors do what they claim and guards against regressions;",
    "it does NOT establish real-world detection rates. For a defensible external",
    "result, run the same harness against an independent labeled corpus such as",
    "SmartBugs-curated or SolidiFI and report those numbers instead.",
    "",
    "Matching is SWC-ID-or-keyword against each finding's title/explanation/evidence.",
    "A finding that matches no label counts as a false positive — on this small",
    "hand-labeled corpus that penalizes genuine-but-unlabeled discoveries, so FP",
    "here means 'unlabeled', not necessarily 'wrong'.",
  ].join("\n");
}
