/**
 * Database checks for accounts, per-user data, shared rate limits and statistics,
 * run against the real local database. The check creates a temporary account,
 * writes fixture rows for it, verifies isolation between two accounts, and
 * deletes the account (which cascades to everything it owns).
 *
 *   npx tsx scripts/harness/db-history-check.ts
 */
import { hashPassword, verifyPassword, hashSessionToken, newSessionToken } from "../../lib/auth";
import {
  getSupabaseAdmin,
  createAccount,
  findAccountByEmail,
  createSessionRow,
  userForSessionHash,
  deleteSessionRow,
  deleteAccountRow,
  saveCorrectionReport,
  recordCorrectionDecision,
  listCorrectionHistory,
  vulnerabilityStats,
  vulnerabilityTrend,
  sharedRateLimitHit,
  saveChatConversation,
  getChatConversation,
  createSavedVersion,
  listSavedVersions,
  getSavedVersion,
  deleteSavedVersion,
} from "../../lib/supabase";

const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, detail = "") => results.push([name, ok, detail]);

(async () => {
  const supabase = getSupabaseAdmin();
  const tag = Date.now().toString(36);
  const emailA = `fixture-a-${tag}@example.test`;
  const emailB = `fixture-b-${tag}@example.test`;

  // 1. Accounts: create, look up, verify the password, reject a wrong one.
  const hashA = await hashPassword("correct-horse-battery");
  const accountA = await createAccount(emailA, hashA);
  const accountB = await createAccount(emailB, await hashPassword("another-long-password"));
  if (accountA === "exists" || accountB === "exists") throw new Error("fixture accounts already exist");
  check("account created", typeof accountA === "object");
  check("duplicate email is refused", (await createAccount(emailA, hashA)) === "exists");
  const found = await findAccountByEmail(emailA);
  check("password verifies", Boolean(found && (await verifyPassword("correct-horse-battery", found.password_hash))));
  check("wrong password is refused", Boolean(found && !(await verifyPassword("wrong-password-here", found.password_hash))));
  check("password is not stored in plain text", Boolean(found && !found.password_hash.includes("correct-horse")));

  // 2. Sessions: a token resolves to its user; only its hash is stored; logout ends it.
  const token = newSessionToken();
  await createSessionRow(accountA.id, hashSessionToken(token), new Date(Date.now() + 3600_000));
  const who = await userForSessionHash(hashSessionToken(token));
  check("session resolves to its user", who?.id === accountA.id);
  const raw = await supabase.from("app_sessions").select("token_hash").eq("user_id", accountA.id);
  check("session token is stored only as a hash", (raw.data ?? []).every((r) => r.token_hash !== token));
  await deleteSessionRow(hashSessionToken(token));
  check("logout ends the session", (await userForSessionHash(hashSessionToken(token))) === null);

  // 3. Ownership: account A's correction is invisible to account B and cannot be decided by B.
  const corrId = await saveCorrectionReport(
    {
      originalSourceHash: `${tag}-o`,
      correctedSourceHash: `${tag}-c`,
      provider: { id: "fixture", model: "fixture" },
      comparison: { counts: { resolved: 2, remaining: 0, newlyIntroduced: 0, inconclusive: 0 }, severity: { before: {}, after: {} } },
      proposal: { modifications: [{ functionName: "withdraw", description: "Moved the update.", reason: "CEI" }] },
    },
    accountA.id
  );
  check("owner sees their correction", (await listCorrectionHistory(accountA.id, 50)).some((r) => r.id === corrId));
  check("other account does not see it", !(await listCorrectionHistory(accountB.id, 50)).some((r) => r.id === corrId));
  let bDecided = false;
  try {
    await recordCorrectionDecision(corrId, "accepted", accountB.id);
    bDecided = true;
  } catch {
    bDecided = false;
  }
  check("other account cannot record a decision", !bDecided);
  await recordCorrectionDecision(corrId, "accepted", accountA.id);
  const mine = (await listCorrectionHistory(accountA.id, 50)).find((r) => r.id === corrId);
  check("owner records a decision", mine?.decision === "accepted");

  // 4. Statistics and trend are per user.
  const scanA = await supabase.from("contract_scan_reports").insert({
    user_id: accountA.id, source_hash: `${tag}-scan`, contract_name: "FixtureA", source_length: 10,
    overall_risk: "critical", finding_count: 1, engine: "fixture",
    analysis: { findings: [{ swcId: "SWC-107", title: "Reentrancy" }] },
  });
  if (scanA.error) throw new Error(scanA.error.message);
  const statsA = await vulnerabilityStats(accountA.id, 500);
  const statsB = await vulnerabilityStats(accountB.id, 500);
  check("owner's statistics include their finding", statsA.some((s) => s.swc_id === "SWC-107"));
  check("other account's statistics do not", !statsB.some((s) => s.swc_id === "SWC-107"));
  const trendA = await vulnerabilityTrend(accountA.id, 14);
  check("owner's trend includes today", trendA.some((t) => t.swc_id === "SWC-107"));
  check("other account's trend is empty", (await vulnerabilityTrend(accountB.id, 14)).length === 0);

  // 5. Chat conversations: replace, read back, cap, and isolate by user.
  const convHash = `${tag}-chat`;
  await saveChatConversation(accountA.id, convHash, [
    { role: "user", content: "What is the risk?" },
    { role: "assistant", content: "Reentrancy in withdraw." },
  ]);
  const chat = await getChatConversation(accountA.id, convHash);
  check("chat is stored and read back in order", chat.map((m) => m.role).join(",") === "user,assistant");
  check("chat is not visible to another account", (await getChatConversation(accountB.id, convHash)).length === 0);
  await saveChatConversation(accountA.id, convHash, []);
  check("saving an empty conversation clears it", (await getChatConversation(accountA.id, convHash)).length === 0);

  // 6. Saved versions: create, list, read, delete; other accounts are refused.
  const versionId = await createSavedVersion(accountA.id, "Fixture fix", "contract A {}", corrId);
  check("version is listed for its owner", (await listSavedVersions(accountA.id)).some((v) => v.id === versionId));
  check("version source is readable by its owner", (await getSavedVersion(accountA.id, versionId))?.source_code === "contract A {}");
  check("version is hidden from another account", (await getSavedVersion(accountB.id, versionId)) === null);
  check("another account cannot delete it", !(await deleteSavedVersion(accountB.id, versionId)));
  check("owner can delete it", await deleteSavedVersion(accountA.id, versionId));

  // 7. Shared rate limit.
  const key = `fixture:${tag}`;
  const rl = [];
  for (let i = 0; i < 4; i++) rl.push(await sharedRateLimitHit(key, 3, 60_000));
  check("shared limit allows up to the limit", rl.slice(0, 3).every((r) => r.allowed));
  check("shared limit refuses the next request", !rl[3].allowed && rl[3].retryAfterSeconds >= 1);
  await supabase.from("rate_limits").delete().eq("key", key);

  // Clean up: deleting the accounts cascades to every fixture row they own.
  await deleteAccountRow(accountA.id);
  await deleteAccountRow(accountB.id);
  check("cascade removed the owner's correction", (await supabase.from("correction_reports").select("id").eq("id", corrId)).data?.length === 0);
  check("cascade removed the owner's scan", (await supabase.from("contract_scan_reports").select("id").eq("user_id", accountA.id)).data?.length === 0);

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
