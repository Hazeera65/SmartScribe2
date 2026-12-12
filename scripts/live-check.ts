/**
 * Checks every external service with a real call, using the values in .env.
 * Prints PASS or FAIL for each, with the reason. It never prints a key.
 *
 *   npx tsx scripts/live-check.ts
 */
import path from "node:path";
import dotenv from "dotenv";

dotenv.config({ path: path.join(__dirname, "../.env.local") });
dotenv.config({ path: path.join(__dirname, "../.env") });

type Row = { name: string; ok: boolean; detail: string };
const rows: Row[] = [];
const record = (name: string, ok: boolean, detail: string) => rows.push({ name, ok, detail });

const SAMPLE = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Vault {
    mapping(address => uint256) public balances;
    function deposit() external payable { balances[msg.sender] += msg.value; }
    function withdraw(uint256 amount) external {
        require(balances[msg.sender] >= amount, "insufficient");
        (bool ok, ) = msg.sender.call{value: amount}("");
        require(ok, "send failed");
        balances[msg.sender] -= amount;
    }
}`;

async function main() {
  // 1. Configuration present (values are never printed).
  const need = ["GEMINI_API_KEY", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "ETHERSCAN_API_KEY"];
  for (const k of need) record(`config ${k}`, Boolean(process.env[k]?.trim()), process.env[k]?.trim() ? "set" : "missing in .env");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  record("config Supabase URL is a project URL", /^https:\/\/[a-z0-9]+\.supabase\.co\/?$/i.test(url), url ? "format checked, value not shown" : "missing");

  // 2. Gemini: a chat call and an embedding call.
  try {
    const { generateChatReply } = await import("../lib/ai");
    const reply = await generateChatReply([{ role: "user", content: "Reply with the single word: ready" }], "You are a test.");
    record("Gemini chat", reply.text.trim().length > 0, `model ${reply.model}`);
  } catch (err) {
    record("Gemini chat", false, (err as Error).message);
  }
  try {
    const { embedText } = await import("../lib/ai");
    const e = await embedText("reentrancy test sentence");
    record("Gemini embeddings", e.vector.length === 768, `${e.vector.length} dimensions (schema requires 768)`);
  } catch (err) {
    record("Gemini embeddings", false, (err as Error).message);
  }

  // 3. Supabase: the knowledge base table answers, and has been seeded.
  try {
    const { getSupabaseAdmin } = await import("../lib/supabase");
    const { count, error } = await getSupabaseAdmin().from("kb_records").select("id", { count: "exact", head: true });
    if (error) throw new Error(error.message);
    record("Supabase kb_records", (count ?? 0) > 0, `${count ?? 0} records (run npm run seed:kb if 0)`);
  } catch (err) {
    record("Supabase kb_records", false, (err as Error).message);
  }

  // 4. Etherscan: fetch the verified source of a well-known contract.
  try {
    const { fetchVerifiedContract } = await import("../lib/etherscan");
    const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
    const got = await fetchVerifiedContract(WETH, 1);
    record("Etherscan verified source", got.sourceCode.length > 0, `${got.contractName || "contract"} (${got.sourceCode.length} characters)`);
  } catch (err) {
    record("Etherscan verified source", false, (err as Error).message);
  }

  // 5. Full analysis of a sample contract, with the AI step.
  try {
    const { hybridAnalyze } = await import("../lib/engines");
    const result = await hybridAnalyze(SAMPLE);
    const reentrancy = result.findings.some((f) => f.swcId === "SWC-107");
    record("Analysis with AI", result.meta.aiProvider !== undefined && reentrancy, `provider ${result.meta.aiProvider ?? "none"}; SWC-107 ${reentrancy ? "found" : "not found"}`);
  } catch (err) {
    record("Analysis with AI", false, (err as Error).message);
  }

  // 6. Secure fix end to end, with the AI step and re-analysis.
  try {
    const { generateCorrectionReport } = await import("../lib/correction");
    const report = await generateCorrectionReport(SAMPLE);
    record(
      "Secure fix with re-analysis",
      report.preservation.checked,
      `${report.comparison.counts.resolved} resolved, ${report.comparison.counts.remaining} remaining, ${report.comparison.counts.newlyIntroduced} new`
    );
  } catch (err) {
    record("Secure fix with re-analysis", false, (err as Error).message);
  }

  for (const r of rows) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name.padEnd(36)} ${r.detail}`);
  const failed = rows.filter((r) => !r.ok).length;
  console.log(`\n${rows.length - failed}/${rows.length} passed.`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
