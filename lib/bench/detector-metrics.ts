/**
 * Precision, recall and F1 for detector output, per SWC identifier and overall.
 * Pure: takes each file's expected and predicted identifiers, restricted to the
 * scope being evaluated. A file counts as a true negative for an identifier when
 * neither lists it.
 */

export interface FileResult {
  file: string;
  expected: string[];
  predicted: string[];
}

export interface ClassMetrics {
  swc: string;
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  precision: number | null;
  recall: number | null;
  f1: number | null;
}

const div = (a: number, b: number): number | null => (b === 0 ? null : a / b);

export function detectorMetrics(results: FileResult[], scope: string[]): { perClass: ClassMetrics[]; micro: ClassMetrics } {
  const perClass: ClassMetrics[] = scope.map((swc) => {
    let tp = 0, fp = 0, fn = 0, tn = 0;
    for (const r of results) {
      const e = r.expected.includes(swc);
      const p = r.predicted.includes(swc);
      if (e && p) tp++;
      else if (!e && p) fp++;
      else if (e && !p) fn++;
      else tn++;
    }
    const precision = div(tp, tp + fp);
    const recall = div(tp, tp + fn);
    const f1 = precision === null || recall === null || precision + recall === 0 ? null : (2 * precision * recall) / (precision + recall);
    return { swc, tp, fp, fn, tn, precision, recall, f1 };
  });
  const sum = (k: "tp" | "fp" | "fn" | "tn") => perClass.reduce((s, c) => s + c[k], 0);
  const tp = sum("tp"), fp = sum("fp"), fn = sum("fn"), tn = sum("tn");
  const precision = div(tp, tp + fp);
  const recall = div(tp, tp + fn);
  const f1 = precision === null || recall === null || precision + recall === 0 ? null : (2 * precision * recall) / (precision + recall);
  return { perClass, micro: { swc: "all", tp, fp, fn, tn, precision, recall, f1 } };
}
