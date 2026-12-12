/**
 * Runs retrieval and the full analysis pipeline against whatever Supabase is
 * configured in the environment. It PRINTS what the stack returns. It does not
 * judge semantic quality. Use it to confirm the wiring works on a real database.
 */
import fs from "node:fs";
import path from "node:path";
import { retrieveWithDiagnostics } from "../../lib/rag";
import { hybridAnalyze } from "../../lib/engines";

const ROOT = path.resolve(__dirname, "../..");
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf-8");

const OLD_OVERFLOW = `// SPDX-License-Identifier: MIT
pragma solidity ^0.7.6;
contract Token {
    mapping(address => uint256) public balances;
    function transfer(address to, uint256 amount) external {
        balances[msg.sender] -= amount;
        balances[to] += amount;
    }
}`;

async function show(label: string, source: string) {
  const out = await retrieveWithDiagnostics(source, 5);
  console.log(`\n[retrieval] ${label}`);
  console.log(`  skipped: ${out.skippedReason ?? "no"}  excludedByCompiler: ${out.excludedByCompiler ?? 0}`);
  for (const r of out.results) {
    console.log(`  ${r.similarity.toFixed(4)}  ${r.id}  (${r.metadata.swcId ?? "-"}, range ${r.metadata.compilerRange ?? "none"})`);
  }
  return out;
}

(async () => {
  await show("eval/contracts/reentrancy.sol", read("eval/contracts/reentrancy.sol"));
  await show("eval/contracts/integer-overflow.sol", read("eval/contracts/integer-overflow.sol"));
  const old = await show("inline ^0.7.6 overflow contract (pre-0.8)", OLD_OVERFLOW);
  const ids = old.results.map((r) => r.id);
  console.log(`  overflow record present for pre-0.8 contract: ${ids.includes("kb-swc-101-integer-overflow")}`);

  console.log("\n[pipeline] hybridAnalyze(eval/contracts/reentrancy.sol)");
  const result = await hybridAnalyze(read("eval/contracts/reentrancy.sol"));
  console.log(`  findings: ${result.findings.map((f) => `${f.swcId}@${f.line}`).join(", ")}`);
  console.log(`  retrievedContext: ${result.retrievedContext.map((r) => r.id).join(", ") || "(none)"}`);
  console.log(`  providersUsed: ${result.meta.providersUsed.join(", ")}  overallRisk: ${result.overallRisk}`);
})().catch((err) => {
  console.error("retrieve-check failed:", err);
  process.exit(1);
});
