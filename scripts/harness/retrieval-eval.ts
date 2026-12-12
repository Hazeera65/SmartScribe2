/**
 * Retrieval evaluation over the labelled contracts in eval/rag-labels.json.
 * Uses the production retrieval path (retrieveWithDiagnostics) and the same
 * production similarity threshold. Writes a Markdown report to eval/results/.
 *
 * Labels come from eval/ground-truth.json, the same contracts the detectors were
 * developed against, so these numbers are not an independent benchmark.
 */
import fs from "node:fs";
import path from "node:path";
import { retrieveWithDiagnostics } from "../../lib/rag";
import { precisionAtK, recallAtK, reciprocalRank, meanReciprocalRank, duplicateCount } from "../../lib/kb/metrics";

const ROOT = path.resolve(__dirname, "../..");
const K = 5;
const EMBEDDER_LABEL = process.env.RAG_EVAL_EMBEDDER ?? "unspecified";
/** Production threshold unless overridden. A threshold of 0 measures ranking alone. */
const THRESHOLD = process.env.RAG_EVAL_THRESHOLD !== undefined ? Number(process.env.RAG_EVAL_THRESHOLD) : 0.72;

interface Label { file: string; relevant: string[] }

(async () => {
  const labels: Label[] = JSON.parse(fs.readFileSync(path.join(ROOT, "eval/rag-labels.json"), "utf-8"));
  const rows: string[] = [];
  const perQuery: Array<{ retrieved: string[]; relevant: Set<string> }> = [];
  let duplicates = 0;
  let excluded = 0;

  for (const label of labels) {
    const source = fs.readFileSync(path.join(ROOT, label.file), "utf-8");
    const out = await retrieveWithDiagnostics(source, K, THRESHOLD);
    if (out.skippedReason) throw new Error(`${label.file}: ${out.skippedReason}`);
    const retrieved = out.results.map((r) => r.id);
    const relevant = new Set(label.relevant);
    duplicates += duplicateCount(retrieved);
    excluded += out.excludedByCompiler ?? 0;
    perQuery.push({ retrieved, relevant });
    const p = precisionAtK(retrieved, relevant, K);
    const rec = recallAtK(retrieved, relevant, K);
    const rr = reciprocalRank(retrieved, relevant);
    rows.push(
      `| ${path.basename(label.file)} | ${label.relevant.join(", ") || "(none)"} | ${retrieved.join(", ") || "(none)"} | ${p.toFixed(2)} | ${rec === null ? "n/a" : rec.toFixed(2)} | ${rr.toFixed(2)} |`
    );
  }

  const labelled = perQuery.filter((q) => q.relevant.size > 0);
  const meanP = perQuery.reduce((s, q) => s + precisionAtK(q.retrieved, q.relevant, K), 0) / perQuery.length;
  const meanR = labelled.reduce((s, q) => s + (recallAtK(q.retrieved, q.relevant, K) ?? 0), 0) / labelled.length;
  const mrr = meanReciprocalRank(labelled);

  const report = [
    "# Retrieval evaluation (knowledge base)",
    "",
    `Embedder: ${EMBEDDER_LABEL}. Similarity threshold ${THRESHOLD}${THRESHOLD === 0.72 ? " (production)" : ""}. k=${K}.`,
    "P@5 for a contract with no labelled record is 0 by convention, and it is still counted in the mean.",
    "",
    "> Labels come from eval/ground-truth.json, the contracts the detectors were developed on. This is not an independent benchmark. The embedder is listed above. A lexical stand-in does not measure semantic retrieval.",
    "",
    "| Contract | Relevant record(s) | Retrieved (top 5) | P@5 | R@5 | RR |",
    "|---|---|---|---|---|---|",
    ...rows,
    "",
    `Mean P@5 over all ${perQuery.length} contracts: ${meanP.toFixed(3)}`,
    `Mean R@5 over ${labelled.length} labelled contracts: ${meanR.toFixed(3)}`,
    `MRR over ${labelled.length} labelled contracts: ${mrr.toFixed(3)}`,
    `Duplicate record ids returned: ${duplicates}`,
    `Records removed by compiler-version filtering: ${excluded}`,
    "",
  ].join("\n");

  const outFile = path.join(ROOT, process.env.RAG_EVAL_OUT ?? `eval/results/rag-latest.md`);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, report);
  console.log(report);
})().catch((err) => {
  console.error("retrieval-eval failed:", err);
  process.exit(1);
});
