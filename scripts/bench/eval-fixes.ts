/**
 * Secure-fix evaluation over the labelled contracts in eval/ground-truth.json.
 *
 *   npx tsx scripts/bench/eval-fixes.ts
 *
 * Needs a configured AI provider. Without one it exits without writing results,
 * because a run with no model would only measure the failure path.
 * Labels are the same contracts the detectors were developed on, so this is not
 * an independent benchmark.
 */
import fs from "node:fs";
import path from "node:path";
import { generateCorrectionReport } from "../../lib/correction";
import { hasChatProvider } from "../../lib/ai";
import { aggregateFixOutcomes, type FixOutcome } from "../../lib/bench/fix-metrics";

const ROOT = path.resolve(__dirname, "../..");

async function main() {
  if (!hasChatProvider()) {
    console.error("No AI provider is configured. Set GEMINI_API_KEY (or another provider) in .env, then re-run.");
    process.exit(2);
  }
  const truth: Array<{ file: string; expected: Array<{ swcId: string }> }> = JSON.parse(
    fs.readFileSync(path.join(ROOT, "eval/ground-truth.json"), "utf-8")
  );
  const outcomes: FixOutcome[] = [];

  for (const entry of truth) {
    const expectedSwcIds = entry.expected.map((e) => e.swcId);
    if (expectedSwcIds.length === 0) continue;
    const source = fs.readFileSync(path.join(ROOT, "eval/contracts", entry.file), "utf-8");
    process.stdout.write(`${entry.file} ... `);
    try {
      const report = await generateCorrectionReport(source);
      const resolvedSwcIds = report.comparison.items
        .filter((i) => i.status === "resolved" && i.original?.swcId)
        .map((i) => i.original!.swcId as string);
      outcomes.push({
        file: entry.file,
        expectedSwcIds,
        generated: true,
        changed: report.correctedSource.trim() !== source.trim(),
        correctedCompiles: report.preservation.checked && !report.preservation.compileErrors.corrected,
        resolvedSwcIds,
        newlyIntroduced: report.comparison.counts.newlyIntroduced,
        requiresReview: report.preservation.requiresReview,
      });
      console.log("ok");
    } catch (err) {
      outcomes.push({
        file: entry.file,
        expectedSwcIds,
        generated: false,
        failureReason: (err as Error).message,
        changed: false,
        correctedCompiles: false,
        resolvedSwcIds: [],
        newlyIntroduced: 0,
        requiresReview: false,
      });
      console.log(`failed: ${(err as Error).message}`);
    }
  }

  const m = aggregateFixOutcomes(outcomes);
  const pct = (x: number | null) => (x === null ? "n/a" : `${(100 * x).toFixed(1)}%`);
  const report = [
    "# Secure-fix evaluation",
    "",
    `Labels: eval/ground-truth.json (in-sample for the detectors, not an independent benchmark). Run: ${new Date().toISOString()}.`,
    "",
    `Contracts: ${m.contracts}. Fix generated: ${m.generated} (${pct(m.generationRate)}).`,
    `Changed the file: ${pct(m.changedRate)} of generated fixes. Compiles: ${pct(m.compileRate)} of generated fixes.`,
    `Labelled issues resolved (re-analysis): ${m.resolvedPairs}/${m.expectedPairs} (${pct(m.resolutionRate)}).`,
    `Regressions (new detector findings): ${pct(m.regressionRate)} of generated fixes.`,
    `Needs review (undeclared interface or storage change): ${pct(m.reviewRate)} of generated fixes.`,
    "",
    "## Failures",
    ...(m.failures.length ? m.failures.map((f) => `- ${f.file}: ${f.reason}`) : ["None."]),
    "",
  ].join("\n");
  const out = path.join(ROOT, `eval/results/fix-eval-${new Date().toISOString().slice(0, 10)}.md`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, report);
  console.log(`\n${report}\nWritten to ${path.relative(ROOT, out)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
