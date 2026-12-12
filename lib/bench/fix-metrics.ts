/**
 * Aggregates secure-fix outcomes into rates. Pure: no I/O, no model calls.
 * Each outcome is one labelled contract run through generateCorrectionReport.
 */

export interface FixOutcome {
  file: string;
  /** Labelled SWC identifiers this contract should have fixed. */
  expectedSwcIds: string[];
  /** False when generation or validation failed; reason says why. */
  generated: boolean;
  failureReason?: string;
  /** The proposed file differs from the original. */
  changed: boolean;
  /** Recompiles cleanly (both versions were checked and the fix compiles). */
  correctedCompiles: boolean;
  /** SWC identifiers whose comparison status is "resolved". */
  resolvedSwcIds: string[];
  /** Count of detector findings newly introduced by the fix. */
  newlyIntroduced: number;
  /** Undeclared breaking interface or storage change. */
  requiresReview: boolean;
}

export interface FixMetrics {
  contracts: number;
  generated: number;
  generationRate: number;
  changedRate: number;
  compileRate: number;
  expectedPairs: number;
  resolvedPairs: number;
  resolutionRate: number | null;
  regressionRate: number;
  reviewRate: number;
  failures: Array<{ file: string; reason: string }>;
}

const ratio = (n: number, d: number) => (d === 0 ? 0 : n / d);

export function aggregateFixOutcomes(outcomes: FixOutcome[]): FixMetrics {
  const generated = outcomes.filter((o) => o.generated);
  const expectedPairs = outcomes.reduce((s, o) => s + o.expectedSwcIds.length, 0);
  let resolvedPairs = 0;
  for (const o of outcomes) {
    for (const swc of o.expectedSwcIds) if (o.resolvedSwcIds.includes(swc)) resolvedPairs++;
  }
  const withRegression = generated.filter((o) => o.newlyIntroduced > 0).length;

  return {
    contracts: outcomes.length,
    generated: generated.length,
    generationRate: ratio(generated.length, outcomes.length),
    changedRate: ratio(generated.filter((o) => o.changed).length, generated.length),
    compileRate: ratio(generated.filter((o) => o.correctedCompiles).length, generated.length),
    expectedPairs,
    resolvedPairs,
    resolutionRate: expectedPairs === 0 ? null : ratio(resolvedPairs, expectedPairs),
    regressionRate: ratio(withRegression, generated.length),
    reviewRate: ratio(generated.filter((o) => o.requiresReview).length, generated.length),
    failures: outcomes.filter((o) => !o.generated).map((o) => ({ file: o.file, reason: o.failureReason ?? "unknown" })),
  };
}
