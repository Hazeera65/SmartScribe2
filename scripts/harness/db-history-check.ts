/**
 * Database check for the features added in this round, run against the real
 * local database. It writes FIXTURE rows (marked in their hashes), checks the
 * results, and deletes what it wrote. Nothing here is user data.
 *
 *   npx tsx scripts/harness/db-history-check.ts
 */
import { getSupabaseAdmin, saveCorrectionReport, recordCorrectionDecision, listCorrectionHistory, vulnerabilityStats, sharedRateLimitHit } from "../../lib/supabase";

const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, detail = "") => results.push([name, ok, detail]);

(async () => {
  const supabase = getSupabaseAdmin();
  const tag = `fixture-${Date.now()}`;
  const fixtureIds: string[] = [];

  // 1. Shared rate limit: same key, limit 3 -> 3 allowed, 4th denied.
  const rl = [];
  for (let i = 0; i < 4; i++) rl.push(await sharedRateLimitHit(`fixture:${tag}`, 3, 60_000));
  check("shared rate limit allows up to the limit", rl.slice(0, 3).every((r) => r.allowed));
  check("shared rate limit denies the next request", !rl[3].allowed && rl[3].retryAfterSeconds >= 1, `retryAfter=${rl[3].retryAfterSeconds}`);
  await supabase.from("rate_limits").delete().eq("key", `fixture:${tag}`);

  // 2. Correction run with modifications, then a decision.
  const id = await saveCorrectionReport({
    originalSourceHash: `${tag}-orig`,
    correctedSourceHash: `${tag}-fixed`,
    provider: { id: "fixture", model: "fixture" },
    comparison: { counts: { resolved: 1, remaining: 0, newlyIntroduced: 0, inconclusive: 0 }, severity: { before: {}, after: {} } },
    proposal: {
      modifications: [
        { functionName: "withdraw", description: "Moved the balance update before the call.", reason: "checks-effects-interactions" },
        { functionName: "setOwner", description: "Added an owner check.", reason: "access control" },
      ],
    },
  });
  fixtureIds.push(id);
  await recordCorrectionDecision(id, "accepted");

  const history = await listCorrectionHistory(50);
  const run = history.find((h) => h.id === id);
  check("history returns the saved run", Boolean(run));
  check("history keeps modifications in order", run?.modifications.map((m) => m.function_name).join(",") === "withdraw,setOwner", run?.modifications.map((m) => m.function_name).join(","));
  check("history records the decision", run?.decision === "accepted", String(run?.decision));
  check("history keeps comparison counts", run?.counts.resolved === 1);

  // 3. Decision on an unknown id must fail, not silently succeed.
  let unknownFailed = false;
  try {
    await recordCorrectionDecision("00000000-0000-4000-8000-000000000000", "rejected");
  } catch {
    unknownFailed = true;
  }
  check("decision on an unknown run fails", unknownFailed);

  // 4. Vulnerability statistics run over real stored findings.
  const stats = await vulnerabilityStats(500);
  check("vulnerability statistics query runs", Array.isArray(stats), `${stats.length} SWC groups`);
  check("statistics are sorted by count", stats.every((s, i) => i === 0 || stats[i - 1].findings >= s.findings));

  // Clean up fixture rows.
  await supabase.from("correction_reports").delete().in("id", fixtureIds);
  await supabase.from("rate_limits").delete().like("key", "fixture:%");

  let failed = 0;
  for (const [name, ok, detail] of results) {
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
    if (!ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} checks passed.`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error("db-history-check crashed:", err);
  process.exit(1);
});
