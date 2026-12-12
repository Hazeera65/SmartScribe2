/**
 * Scores the deterministic detectors on the labelled corpus in eval/detector-labels.json.
 *
 *   npx tsx scripts/bench/eval-detectors.ts
 *
 * The corpus was written for this project, with one positive and one negative case
 * per detector. These numbers describe performance on those designed cases only.
 * They are not an estimate of accuracy on contracts written by others.
 */
import fs from "node:fs";
import path from "node:path";
import { compileToAst } from "../../lib/ast-parser";
import { runDetectors } from "../../lib/detectors";
import { detectorMetrics, type FileResult } from "../../lib/bench/detector-metrics";

const ROOT = path.resolve(__dirname, "../..");
const pct = (x: number | null) => (x === null ? "n/a" : `${(100 * x).toFixed(0)}%`);

async function main() {
  const labels: Array<{ file: string; expected: string[] }> = JSON.parse(
    fs.readFileSync(path.join(ROOT, "eval/detector-labels.json"), "utf-8")
  );
  const scope = [...new Set(labels.flatMap((l) => l.expected))].sort();
  const allDetectorIds = ["SWC-107", "SWC-104", "SWC-115", "SWC-112", "SWC-106", "SWC-105", "SWC-101", "SWC-120", "SWC-116", "SWC-113", "SWC-128", "SWC-114"];
  const evaluated = [...new Set([...scope, ...allDetectorIds])].sort();

  const results: FileResult[] = [];
  const compileFailures: string[] = [];
  for (const l of labels) {
    const src = fs.readFileSync(path.join(ROOT, l.file), "utf-8");
    const c = await compileToAst(src);
    if (c.compileError) {
      compileFailures.push(`${path.basename(l.file)}: ${c.compileError.split("\n")[0]}`);
      continue;
    }
    const predicted = [...new Set(runDetectors(c).map((f) => f.swcId).filter(Boolean) as string[])];
    results.push({ file: path.basename(l.file), expected: l.expected, predicted });
  }

  const m = detectorMetrics(results, evaluated);
  const rows = m.perClass.map(
    (c) => `| ${c.swc} | ${c.tp} | ${c.fp} | ${c.fn} | ${c.tn} | ${pct(c.precision)} | ${pct(c.recall)} | ${pct(c.f1)} |`
  );
  const failures = results.filter((r) => r.expected.join() !== r.predicted.filter((p) => evaluated.includes(p)).sort().join() && r.expected.length + r.predicted.length > 0);
  const report = [
    "# Detector evaluation on the labelled corpus",
    "",
    `Files: ${labels.length} (${results.length} compiled). Run: ${new Date().toISOString()}.`,
    "",
    "The corpus was written for this project: one positive and one negative case per detector. These figures describe performance on those designed cases only, not on contracts written by others, and they are not an independent benchmark.",
    "",
    "| SWC | TP | FP | FN | TN | Precision | Recall | F1 |",
    "|---|---|---|---|---|---|---|---|",
    ...rows,
    "",
    `Overall (micro): precision ${pct(m.micro.precision)}, recall ${pct(m.micro.recall)}, F1 ${pct(m.micro.f1)}.`,
    "",
    "## Files that did not match their labels",
    ...(failures.length ? failures.map((f) => `- ${f.file}: expected ${f.expected.join(", ") || "none"}, predicted ${f.predicted.join(", ") || "none"}`) : ["None."]),
    "",
    "## Files that did not compile",
    ...(compileFailures.length ? compileFailures.map((f) => `- ${f}`) : ["None."]),
    "",
  ].join("\n");
  const out = path.join(ROOT, "eval/results/detector-corpus.md");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, report);
  console.log(report);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
