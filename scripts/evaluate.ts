/**
 * Research-evaluation harness: runs every contract in eval/contracts/ through
 * four engines and scores each against eval/ground-truth.json.
 *
 *   hybrid       Solhint + AST detectors + RAG + LLM  (the proposed system)
 *   static-only  Solhint + AST detectors, no AI       (isolates the AI's contribution)
 *   solhint-only Solhint alone                         (conventional linter baseline)
 *   llm-only     raw LLM, no evidence                  (unaided LLM baseline)
 *
 * The static-only arm matters: without it, a hybrid-beats-Solhint result can't
 * be attributed between the deterministic detectors and the language model.
 *
 * Usage:
 *   npm run eval                 # runs whatever the configured keys allow
 *   npm run eval -- --offline    # deterministic arms only, no API calls
 *
 * With no AI provider configured the AI arms are skipped (not failed), so the
 * deterministic comparison still runs in CI and offline. Which provider serves
 * the AI arms depends on the waterfall — see lib/ai/registry.ts — and the
 * provider/model that actually answered is recorded per contract in the JSON
 * output, since a result is not reproducible without it.
 *
 * CAVEAT on the numbers: ground-truth matching is SWC-ID-or-keyword against a
 * small hand-labeled corpus. A finding that matches no label is counted as a
 * false positive even when it is a real bug that simply wasn't labeled — that
 * happened during development, when the detectors correctly found a second
 * vulnerability (reentrancy in unchecked-call.sol) that the labels had missed.
 * Treat FP here as "unlabeled", and read the per-contract detail, not just the
 * summary table.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import {
  hybridAnalyze,
  llmOnlyAnalyze,
  solhintOnlyAnalyze,
  staticOnlyAnalyze,
} from "../lib/engines";
import {
  addTally,
  computeMetrics,
  EMPTY_TALLY,
  formatMarkdownReport,
  scoreContract,
  type GroundTruthEntry,
  type ScoreTally,
} from "../lib/eval-scoring";
import { hasChatProvider, providerSummary } from "../lib/ai";
import type { AnalysisResult } from "../types/analysis";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "../.env.local") });
dotenv.config({ path: path.join(__dirname, "../.env") });

const CONTRACTS_DIR = path.join(__dirname, "../eval/contracts");
const GROUND_TRUTH_PATH = path.join(__dirname, "../eval/ground-truth.json");
const RESULTS_DIR = path.join(__dirname, "../eval/results");

// Any configured provider enables the AI arms — not Gemini specifically.
const OFFLINE = process.argv.includes("--offline") || !hasChatProvider();

interface EngineSpec {
  key: string;
  label: string;
  needsAI: boolean;
  run: (source: string) => Promise<AnalysisResult>;
}

const ENGINES: EngineSpec[] = [
  {
    key: "hybrid",
    label: "Hybrid (Solhint + AST detectors + RAG + Gemini)",
    needsAI: true,
    run: hybridAnalyze,
  },
  {
    key: "static-only",
    label: "Static only (Solhint + AST detectors, no AI)",
    needsAI: false,
    run: staticOnlyAnalyze,
  },
  {
    key: "solhint-only",
    label: "Solhint only (conventional linter)",
    needsAI: false,
    run: solhintOnlyAnalyze,
  },
  {
    key: "llm-only",
    label: "LLM only (no evidence)",
    needsAI: true,
    run: llmOnlyAnalyze,
  },
];

async function main() {
  const groundTruth: GroundTruthEntry[] = JSON.parse(fs.readFileSync(GROUND_TRUTH_PATH, "utf-8"));
  fs.mkdirSync(RESULTS_DIR, { recursive: true });

  const engines = ENGINES.filter((e) => !e.needsAI || !OFFLINE);

  if (OFFLINE) {
    console.log("No AI provider configured (or --offline given): running deterministic arms only.\n");
  } else {
    const active = providerSummary().filter((p) => p.configured && p.supportsChat);
    console.log(
      `AI waterfall: ${active.map((p) => `${p.id} (${p.chatModel})`).join(" -> ")}\n`
    );
  }

  const totals = new Map<string, ScoreTally>(engines.map((e) => [e.key, { ...EMPTY_TALLY }]));
  const perContract: any[] = [];

  for (const entry of groundTruth) {
    const sourceCode = fs.readFileSync(path.join(CONTRACTS_DIR, entry.file), "utf-8");
    console.log(`\n=== ${entry.file} (expects ${entry.expected.length} finding[s]) ===`);

    const row: any = { file: entry.file, expectedCount: entry.expected.length };

    for (const engine of engines) {
      try {
        const result = await engine.run(sourceCode);
        const tally = scoreContract(result.findings, entry.expected);
        totals.set(engine.key, addTally(totals.get(engine.key)!, tally));
        row[engine.key] = {
          ...tally,
          findingCount: result.findings.length,
          durationMs: result.meta.durationMs,
          // Recorded because a benchmark number is meaningless without knowing
          // which model produced it.
          aiProvider: result.meta.aiProvider,
          aiModel: result.meta.aiModel,
        };
        console.log(
          `  ${engine.label.padEnd(48)} ${String(result.findings.length).padStart(2)} finding(s)` +
            `  TP ${tally.tp}  FP ${tally.fp}  FN ${tally.fn}`
        );
      } catch (err) {
        const current = totals.get(engine.key)!;
        totals.set(engine.key, { ...current, errors: current.errors + 1 });
        row[engine.key] = { error: (err as Error).message };
        console.error(`  ${engine.label}: ERROR — ${(err as Error).message}`);
      }
    }

    perContract.push(row);
  }

  const summaryRows = engines.map((engine) => {
    const tally = totals.get(engine.key)!;
    return { engine: engine.label, tally, metrics: computeMetrics(tally) };
  });

  console.log("\n\n=== SUMMARY ===");
  console.table(
    summaryRows.map(({ engine, tally, metrics }) => ({
      Engine: engine,
      TP: tally.tp,
      FP: tally.fp,
      FN: tally.fn,
      Errors: tally.errors,
      Precision: metrics.precision.toFixed(2),
      Recall: metrics.recall.toFixed(2),
      F1: metrics.f1.toFixed(2),
    }))
  );

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const jsonPath = path.join(RESULTS_DIR, `results-${timestamp}.json`);
  fs.writeFileSync(
    jsonPath,
    JSON.stringify({ offline: OFFLINE, summary: summaryRows, perContract }, null, 2)
  );

  const mdPath = path.join(RESULTS_DIR, "latest.md");
  fs.writeFileSync(mdPath, formatMarkdownReport(summaryRows));

  console.log(`\nWrote ${jsonPath}`);
  console.log(`Wrote ${mdPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
