/**
 * Measures the deterministic detectors on the SmartBugs-Curated dataset.
 *
 *   SMARTBUGS_DIR=/path/to/smartbugs-curated npx tsx scripts/bench/smartbugs-eval.ts
 *
 * Labels are FOLDER-level: a file in folder X is labelled X. The dataset's
 * vulnerabilities.json has line-level labels, which are not used here.
 * Only categories with a matching detector are scored. Files that do not compile
 * with the bundled solc (0.8.x) are reported as skipped, not as negatives.
 */
import fs from "node:fs";
import path from "node:path";
import { compileToAst } from "../../lib/ast-parser";
import { runDetectors } from "../../lib/detectors";

const DIR = process.env.SMARTBUGS_DIR;
if (!DIR) {
  console.error("Set SMARTBUGS_DIR to the smartbugs-curated checkout.");
  process.exit(1);
}

// Detector SWC IDs that correspond to each evaluated DASP folder.
const MAPPING: Record<string, string[]> = {
  reentrancy: ["SWC-107"],
  arithmetic: ["SWC-101"],
  unchecked_low_level_calls: ["SWC-104"],
  access_control: ["SWC-105", "SWC-106", "SWC-112", "SWC-115"],
};

interface Row { folder: string; file: string; compiled: boolean; swcs: Set<string> }

async function main() {
  const root = path.join(DIR!, "dataset");
  const rows: Row[] = [];
  for (const folder of fs.readdirSync(root)) {
    const dir = path.join(root, folder);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".sol"))) {
      const src = fs.readFileSync(path.join(dir, f), "utf-8");
      const compiled = await compileToAst(src);
      if (!compiled.ast) {
        rows.push({ folder, file: f, compiled: false, swcs: new Set() });
        continue;
      }
      const findings = runDetectors(compiled);
      rows.push({ folder, file: f, compiled: true, swcs: new Set(findings.map((x) => x.swcId).filter(Boolean) as string[]) });
    }
  }

  const total = rows.length;
  const compiled = rows.filter((r) => r.compiled);
  console.log(`Files: ${total}. Compiled with bundled solc: ${compiled.length} (${((100 * compiled.length) / total).toFixed(1)}%). Skipped: ${total - compiled.length}.`);
  console.log("\nSkipped by folder:");
  const skipped = new Map<string, number>();
  for (const r of rows.filter((x) => !x.compiled)) skipped.set(r.folder, (skipped.get(r.folder) ?? 0) + 1);
  for (const [k, v] of [...skipped].sort()) console.log(`  ${k}: ${v}`);

  console.log("\nPer category (compiled files only; file-level, folder labels):");
  console.log("category                    n_pos  TP  FP  FN  TN   precision  recall   F1");
  for (const [cat, swcs] of Object.entries(MAPPING)) {
    let tp = 0, fp = 0, fn = 0, tn = 0, pos = 0;
    for (const r of compiled) {
      const label = r.folder === cat;
      const predicted = swcs.some((s) => r.swcs.has(s));
      if (label) pos++;
      if (label && predicted) tp++;
      else if (label && !predicted) fn++;
      else if (!label && predicted) fp++;
      else tn++;
    }
    const p = tp + fp ? tp / (tp + fp) : 0;
    const rc = tp + fn ? tp / (tp + fn) : 0;
    const f1 = p + rc ? (2 * p * rc) / (p + rc) : 0;
    console.log(`${cat.padEnd(26)} ${String(pos).padStart(5)} ${String(tp).padStart(3)} ${String(fp).padStart(3)} ${String(fn).padStart(3)} ${String(tn).padStart(3)}   ${p.toFixed(2).padStart(9)}  ${rc.toFixed(2).padStart(6)}  ${f1.toFixed(2).padStart(5)}`);
  }
  console.log("\nNot scored (no matching detector): " + ["bad_randomness", "denial_of_service", "front_running", "short_addresses", "time_manipulation", "other"].join(", "));
}

main().catch((err) => { console.error(err); process.exit(1); });
