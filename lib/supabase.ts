import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import type { AnalysisResult } from "@/types/analysis";

let client: SupabaseClient | null = null;

export function isSupabaseConfigured(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !key) return false;

  try {
    const parsed = new URL(url);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && Boolean(key);
  } catch {
    return false;
  }
}

/**
 * Service-role client for server-only code (API routes, scripts).
 * Never import this from a client component — the service role key
 * must not reach the browser bundle.
 */
export function getSupabaseAdmin(): SupabaseClient {
  if (client) return client;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !key || !isSupabaseConfigured()) {
    throw new Error(
      "Supabase is not configured. Set a valid HTTP(S) NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY."
    );
  }

  client = createClient(url, key, {
    auth: { persistSession: false },
  });
  return client;
}

export function hashSourceCode(sourceCode: string): string {
  return createHash("sha256").update(sourceCode).digest("hex");
}

export async function saveAnalysisReport(sourceCode: string, analysis: AnalysisResult, userId: string): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { error } = await supabase.from("contract_scan_reports").insert({
    user_id: userId,
    source_hash: hashSourceCode(sourceCode),
    contract_name: analysis.contractName,
    source_length: sourceCode.length,
    overall_risk: analysis.overallRisk,
    finding_count: analysis.findings.length,
    engine: analysis.meta.engine,
    analysis,
  });
  if (error) throw new Error(`Failed to save scan report: ${error.message}`);
}

/**
 * Saves a correction run and its proposed modifications. Returns the database id.
 * Stores hashes, comparison counts and the modification list. Source code is
 * stored only through saveSourceVersions, and only when explicitly enabled.
 */
export async function saveCorrectionReport(report: {
  originalSourceHash: string;
  correctedSourceHash: string;
  provider: { id: string; model: string };
  comparison: { counts: Record<string, number>; severity: { before: unknown; after: unknown } };
  proposal: { modifications: Array<{ functionName?: string | null; description: string; reason?: string }> };
}, userId: string): Promise<string> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("correction_reports")
    .insert({
      user_id: userId,
      original_source_hash: report.originalSourceHash,
      corrected_source_hash: report.correctedSourceHash,
      provider_id: report.provider.id,
      model: report.provider.model,
      comparison_summary: { counts: report.comparison.counts, severity: report.comparison.severity },
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(`Failed to save correction report: ${error?.message ?? "no row returned"}`);
  const id = data.id as string;

  const modifications = report.proposal.modifications.map((m, position) => ({
    correction_id: id,
    position,
    function_name: m.functionName ?? null,
    description: m.description,
    reason: m.reason ?? null,
  }));
  if (modifications.length > 0) {
    const { error: modErr } = await supabase.from("correction_modifications").insert(modifications);
    if (modErr) throw new Error(`Failed to save modifications: ${modErr.message}`);
  }
  return id;
}

export async function recordCorrectionDecision(id: string, decision: "accepted" | "rejected", userId: string): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("correction_reports")
    .update({ decision, decided_at: new Date().toISOString() })
    .eq("id", id)
    .eq("user_id", userId)
    .select("id");
  if (error) throw new Error(`Failed to record decision: ${error.message}`);
  if (!data || data.length === 0) throw new Error("No correction run with that id.");
}

export interface CorrectionHistoryRow {
  id: string;
  created_at: string;
  provider_id: string | null;
  model: string | null;
  decision: "accepted" | "rejected" | null;
  decided_at: string | null;
  counts: Record<string, number>;
  modifications: Array<{ position: number; function_name: string | null; description: string; reason: string | null }>;
}

/** Recent correction runs with their decision, counts and modifications. */
export async function listCorrectionHistory(userId: string, limit = 20): Promise<CorrectionHistoryRow[]> {
  const supabase = getSupabaseAdmin();
  const runs = await supabase
    .from("correction_reports")
    .select("id, created_at, provider_id, model, decision, decided_at, comparison_summary")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (runs.error) throw new Error(`History query failed: ${runs.error.message}`);
  const rows = runs.data ?? [];
  if (rows.length === 0) return [];

  const mods = await supabase
    .from("correction_modifications")
    .select("correction_id, position, function_name, description, reason")
    .in("correction_id", rows.map((r) => r.id))
    .order("position", { ascending: true });
  if (mods.error) throw new Error(`Modification query failed: ${mods.error.message}`);

  const byRun = new Map<string, CorrectionHistoryRow["modifications"]>();
  for (const m of mods.data ?? []) {
    const list = byRun.get(m.correction_id) ?? [];
    list.push({ position: m.position, function_name: m.function_name, description: m.description, reason: m.reason });
    byRun.set(m.correction_id, list);
  }

  return rows.map((r) => ({
    id: r.id,
    created_at: r.created_at,
    provider_id: r.provider_id,
    model: r.model,
    decision: r.decision,
    decided_at: r.decided_at,
    counts: ((r.comparison_summary as { counts?: Record<string, number> } | null)?.counts ?? {}) as Record<string, number>,
    modifications: byRun.get(r.id) ?? [],
  }));
}

export interface VulnerabilityStatRow {
  swc_id: string;
  title: string;
  findings: number;
  scans: number;
}

/** Counts of findings by SWC identifier over the most recent saved analyses. */
export async function vulnerabilityStats(userId: string, scanLimit = 500): Promise<VulnerabilityStatRow[]> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.rpc("vulnerability_stats", { p_user_id: userId, p_scan_limit: scanLimit });
  if (error) throw new Error(`Vulnerability statistics query failed: ${error.message}`);
  return (data ?? []) as VulnerabilityStatRow[];
}

export interface VulnerabilityTrendRow {
  day: string;
  swc_id: string;
  findings: number;
}

/** Findings per day and SWC identifier for the user, over the last `days` days. */
export async function vulnerabilityTrend(userId: string, days = 14): Promise<VulnerabilityTrendRow[]> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.rpc("vulnerability_trend", { p_user_id: userId, p_days: days });
  if (error) throw new Error(`Trend query failed: ${error.message}`);
  return (data ?? []) as VulnerabilityTrendRow[];
}

/**
 * Shared fixed-window rate limit backed by the rate_limit_hit SQL function.
 * Every server instance updates the same counter.
 */
export async function sharedRateLimitHit(key: string, limit: number, windowMs: number) {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.rpc("rate_limit_hit", {
    p_key: key,
    p_max: limit,
    p_window_seconds: Math.ceil(windowMs / 1000),
  });
  if (error || !data || data.length === 0) {
    throw new Error(`Shared rate limit failed: ${error?.message ?? "no result"}`);
  }
  const row = data[0] as { allowed: boolean; remaining: number; reset_in: number };
  const resetIn = Math.max(0, Number(row.reset_in));
  return {
    allowed: Boolean(row.allowed),
    limit,
    remaining: Math.max(0, Number(row.remaining)),
    resetAt: Date.now() + resetIn * 1000,
    retryAfterSeconds: row.allowed ? 0 : Math.max(1, resetIn),
  };
}

/**
 * Stores the original and corrected source. OFF unless SAVE_SOURCE_VERSIONS=true.
 * Source code is user data: enabling this makes the database hold copies of the
 * contracts people submit. Documented in the README; delete rows to honour a request.
 */
export async function saveSourceVersions(
  correctionId: string,
  versions: Array<{ kind: "original" | "corrected"; sourceCode: string }>
): Promise<void> {
  const supabase = getSupabaseAdmin();
  const rows = versions.map((v) => ({
    correction_id: correctionId,
    kind: v.kind,
    source_hash: hashSourceCode(v.sourceCode),
    source_code: v.sourceCode,
  }));
  const { error } = await supabase.from("contract_versions").insert(rows);
  if (error) throw new Error(`Failed to save source versions: ${error.message}`);
}

export interface ScanSummaryRow {
  id: string;
  contract_name: string | null;
  overall_risk: string;
  finding_count: number;
  engine: string;
  created_at: string;
}

/** Real counts and recent rows from the database. Nothing is estimated or invented. */
export async function dashboardData(userId: string, limit = 10) {
  const supabase = getSupabaseAdmin();
  const [scans, corrections, recent, risk] = await Promise.all([
    supabase.from("contract_scan_reports").select("id", { count: "exact", head: true }).eq("user_id", userId),
    supabase.from("correction_reports").select("id", { count: "exact", head: true }).eq("user_id", userId),
    supabase
      .from("contract_scan_reports")
      .select("id, contract_name, overall_risk, finding_count, engine, created_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(limit),
    supabase.from("contract_scan_reports").select("overall_risk").eq("user_id", userId).limit(5000),
  ]);
  for (const r of [scans, corrections, recent, risk]) {
    if (r.error) throw new Error(`Dashboard query failed: ${r.error.message}`);
  }
  const byRisk: Record<string, number> = {};
  for (const row of (risk.data ?? []) as Array<{ overall_risk: string }>) {
    byRisk[row.overall_risk] = (byRisk[row.overall_risk] ?? 0) + 1;
  }
  return {
    totals: { analyses: scans.count ?? 0, corrections: corrections.count ?? 0 },
    riskDistribution: byRisk,
    riskSampleSize: risk.data?.length ?? 0,
    recent: (recent.data ?? []) as ScanSummaryRow[],
  };
}

// ---------------------------------------------------------------------------
// Accounts, sessions, chat conversations and saved versions.
// ---------------------------------------------------------------------------

export async function createAccount(email: string, passwordHash: string): Promise<{ id: string; email: string } | "exists"> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("app_users")
    .insert({ email: email.toLowerCase(), password_hash: passwordHash })
    .select("id, email")
    .single();
  if (error) {
    if (error.code === "23505") return "exists";
    throw new Error(`Failed to create account: ${error.message}`);
  }
  return { id: data.id as string, email: data.email as string };
}

export async function findAccountByEmail(email: string): Promise<{ id: string; email: string; password_hash: string } | null> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("app_users")
    .select("id, email, password_hash")
    .eq("email", email.toLowerCase())
    .maybeSingle();
  if (error) throw new Error(`Account lookup failed: ${error.message}`);
  return (data as { id: string; email: string; password_hash: string } | null) ?? null;
}

export async function createSessionRow(userId: string, tokenHash: string, expiresAt: Date): Promise<void> {
  const { error } = await getSupabaseAdmin()
    .from("app_sessions")
    .insert({ user_id: userId, token_hash: tokenHash, expires_at: expiresAt.toISOString() });
  if (error) throw new Error(`Failed to create session: ${error.message}`);
}

export async function userForSessionHash(tokenHash: string): Promise<{ id: string; email: string } | null> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("app_sessions")
    .select("user_id, expires_at, app_users(id, email)")
    .eq("token_hash", tokenHash)
    .maybeSingle();
  if (error) throw new Error(`Session lookup failed: ${error.message}`);
  if (!data || new Date(data.expires_at as string).getTime() <= Date.now()) return null;
  const user = data.app_users as unknown as { id: string; email: string } | null;
  return user ? { id: user.id, email: user.email } : null;
}

export async function deleteSessionRow(tokenHash: string): Promise<void> {
  await getSupabaseAdmin().from("app_sessions").delete().eq("token_hash", tokenHash);
}

/** Removes the account and, through foreign-key cascades, every row the user owns. */
export async function deleteAccountRow(userId: string): Promise<void> {
  const { error } = await getSupabaseAdmin().from("app_users").delete().eq("id", userId);
  if (error) throw new Error(`Failed to delete account: ${error.message}`);
}

// --- Chat conversations (server-side, per user and contract) ----------------

const CHAT_RETENTION_DAYS = 30;
export const CHAT_CAP = 50;

export async function getChatConversation(userId: string, contractHash: string): Promise<Array<{ role: "user" | "assistant"; content: string }>> {
  const supabase = getSupabaseAdmin();
  const conv = await supabase
    .from("chat_conversations")
    .select("id, updated_at")
    .eq("user_id", userId)
    .eq("contract_hash", contractHash)
    .maybeSingle();
  if (conv.error) throw new Error(`Chat lookup failed: ${conv.error.message}`);
  if (!conv.data) return [];
  const stale = Date.now() - new Date(conv.data.updated_at as string).getTime() > CHAT_RETENTION_DAYS * 86400_000;
  if (stale) {
    await supabase.from("chat_conversations").delete().eq("id", conv.data.id);
    return [];
  }
  const msgs = await supabase
    .from("chat_messages")
    .select("role, content")
    .eq("conversation_id", conv.data.id)
    .order("position", { ascending: true });
  if (msgs.error) throw new Error(`Chat read failed: ${msgs.error.message}`);
  return (msgs.data ?? []) as Array<{ role: "user" | "assistant"; content: string }>;
}

/** Replaces the stored conversation. Keeps the most recent CHAT_CAP messages. */
export async function saveChatConversation(
  userId: string,
  contractHash: string,
  messages: Array<{ role: "user" | "assistant"; content: string }>
): Promise<void> {
  const supabase = getSupabaseAdmin();
  const kept = messages.slice(-CHAT_CAP);
  if (kept.length === 0) {
    await supabase.from("chat_conversations").delete().eq("user_id", userId).eq("contract_hash", contractHash);
    return;
  }
  const { data, error } = await supabase
    .from("chat_conversations")
    .upsert({ user_id: userId, contract_hash: contractHash, updated_at: new Date().toISOString() }, { onConflict: "user_id,contract_hash" })
    .select("id")
    .single();
  if (error || !data) throw new Error(`Chat save failed: ${error?.message ?? "no row"}`);
  const conversationId = data.id as string;
  await supabase.from("chat_messages").delete().eq("conversation_id", conversationId);
  const rows = kept.map((m, position) => ({ conversation_id: conversationId, position, role: m.role, content: m.content }));
  const ins = await supabase.from("chat_messages").insert(rows);
  if (ins.error) throw new Error(`Chat save failed: ${ins.error.message}`);
  // Retention: conversations not touched for CHAT_RETENTION_DAYS are removed.
  const cutoff = new Date(Date.now() - CHAT_RETENTION_DAYS * 86400_000).toISOString();
  await supabase.from("chat_conversations").delete().eq("user_id", userId).lt("updated_at", cutoff);
}

export async function clearChatConversation(userId: string, contractHash: string): Promise<void> {
  await getSupabaseAdmin().from("chat_conversations").delete().eq("user_id", userId).eq("contract_hash", contractHash);
}

// --- Saved versions (kept until the user deletes them) ----------------------

export interface SavedVersionRow {
  id: string;
  name: string;
  source_hash: string;
  correction_id: string | null;
  created_at: string;
}

export async function listSavedVersions(userId: string): Promise<SavedVersionRow[]> {
  const { data, error } = await getSupabaseAdmin()
    .from("saved_versions")
    .select("id, name, source_hash, correction_id, created_at")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw new Error(`Versions query failed: ${error.message}`);
  return (data ?? []) as SavedVersionRow[];
}

export async function createSavedVersion(userId: string, name: string, sourceCode: string, correctionId: string | null): Promise<string> {
  const { data, error } = await getSupabaseAdmin()
    .from("saved_versions")
    .insert({
      user_id: userId,
      name,
      source_code: sourceCode,
      source_hash: hashSourceCode(sourceCode),
      correction_id: correctionId,
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(`Failed to save version: ${error?.message ?? "no row"}`);
  return data.id as string;
}

export async function getSavedVersion(userId: string, id: string): Promise<{ id: string; name: string; source_code: string } | null> {
  const { data, error } = await getSupabaseAdmin()
    .from("saved_versions")
    .select("id, name, source_code")
    .eq("id", id)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(`Version lookup failed: ${error.message}`);
  return (data as { id: string; name: string; source_code: string } | null) ?? null;
}

export async function deleteSavedVersion(userId: string, id: string): Promise<boolean> {
  const { data, error } = await getSupabaseAdmin()
    .from("saved_versions")
    .delete()
    .eq("id", id)
    .eq("user_id", userId)
    .select("id");
  if (error) throw new Error(`Failed to delete version: ${error.message}`);
  return (data ?? []).length > 0;
}

// ---------------------------------------------------------------------------
// Account security: email verification and password reset.
// ---------------------------------------------------------------------------

export interface AccountSecurity {
  id: string;
  email: string;
  email_verified_at: string | null;
}

export async function getAccountSecurity(userId: string): Promise<AccountSecurity | null> {
  const { data, error } = await getSupabaseAdmin()
    .from("app_users")
    .select("id, email, email_verified_at")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw new Error(`Account lookup failed: ${error.message}`);
  return (data as AccountSecurity | null) ?? null;
}

/** Issues a one-time token. Earlier unused tokens for the same purpose are invalidated. */
export async function createAuthToken(userId: string, purpose: "verify_email" | "reset_password", tokenHash: string, expiresAt: Date): Promise<void> {
  const supabase = getSupabaseAdmin();
  await supabase.from("auth_tokens").update({ used_at: new Date().toISOString() }).eq("user_id", userId).eq("purpose", purpose).is("used_at", null);
  const { error } = await supabase
    .from("auth_tokens")
    .insert({ user_id: userId, purpose, token_hash: tokenHash, expires_at: expiresAt.toISOString() });
  if (error) throw new Error(`Failed to create token: ${error.message}`);
}

/**
 * Consumes a token atomically. Returns the user id once; a second use, an expired
 * token or an unknown token returns null.
 */
export async function consumeAuthToken(purpose: "verify_email" | "reset_password", tokenHash: string): Promise<string | null> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("auth_tokens")
    .select("id, user_id, expires_at, used_at")
    .eq("token_hash", tokenHash)
    .eq("purpose", purpose)
    .maybeSingle();
  if (error) throw new Error(`Token lookup failed: ${error.message}`);
  if (!data || data.used_at || new Date(data.expires_at as string).getTime() <= Date.now()) return null;
  const claimed = await supabase
    .from("auth_tokens")
    .update({ used_at: new Date().toISOString() })
    .eq("id", data.id)
    .is("used_at", null)
    .select("id");
  if (claimed.error || (claimed.data ?? []).length === 0) return null;
  return data.user_id as string;
}

export async function markEmailVerified(userId: string): Promise<void> {
  const { error } = await getSupabaseAdmin().from("app_users").update({ email_verified_at: new Date().toISOString() }).eq("id", userId);
  if (error) throw new Error(`Failed to verify the email: ${error.message}`);
}

/** Replaces the password and signs the user out everywhere. */
export async function resetPasswordHash(userId: string, passwordHash: string): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { error } = await supabase.from("app_users").update({ password_hash: passwordHash }).eq("id", userId);
  if (error) throw new Error(`Failed to set the password: ${error.message}`);
  await supabase.from("app_sessions").delete().eq("user_id", userId);
}

export async function findAccountByEmailAddress(email: string): Promise<{ id: string; email: string } | null> {
  const { data, error } = await getSupabaseAdmin().from("app_users").select("id, email").eq("email", email.toLowerCase()).maybeSingle();
  if (error) throw new Error(`Account lookup failed: ${error.message}`);
  return (data as { id: string; email: string } | null) ?? null;
}

// ---------------------------------------------------------------------------
// Sign-In with Ethereum: nonces and wallet-linked accounts.
// ---------------------------------------------------------------------------

export async function createWalletNonce(nonce: string, walletAddress: string, expiresAt: Date): Promise<void> {
  const { error } = await getSupabaseAdmin()
    .from("wallet_nonces")
    .insert({ nonce, wallet_address: walletAddress.toLowerCase(), expires_at: expiresAt.toISOString() });
  if (error) throw new Error(`Failed to create a sign-in challenge: ${error.message}`);
}

/** Consumes a nonce for one wallet. Returns false if it is unknown, used, expired, or issued to another wallet. */
export async function consumeWalletNonce(nonce: string, walletAddress: string): Promise<boolean> {
  const { data, error } = await getSupabaseAdmin()
    .from("wallet_nonces")
    .update({ used_at: new Date().toISOString() })
    .eq("nonce", nonce)
    .eq("wallet_address", walletAddress.toLowerCase())
    .is("used_at", null)
    .gt("expires_at", new Date().toISOString())
    .select("nonce");
  if (error) throw new Error(`Sign-in challenge check failed: ${error.message}`);
  return (data ?? []).length > 0;
}

export async function findAccountByWallet(walletAddress: string): Promise<{ id: string; email: string | null } | null> {
  const { data, error } = await getSupabaseAdmin()
    .from("app_users")
    .select("id, email")
    .eq("wallet_address", walletAddress.toLowerCase())
    .maybeSingle();
  if (error) throw new Error(`Wallet lookup failed: ${error.message}`);
  return (data as { id: string; email: string | null } | null) ?? null;
}

/** Creates an account for a wallet with no email or password. Returns "exists" if the wallet is already linked. */
export async function createWalletAccount(walletAddress: string): Promise<{ id: string; email: string | null } | "exists"> {
  const { data, error } = await getSupabaseAdmin()
    .from("app_users")
    .insert({ wallet_address: walletAddress.toLowerCase() })
    .select("id, email")
    .single();
  if (error) {
    if (error.code === "23505") return "exists";
    throw new Error(`Failed to create the account: ${error.message}`);
  }
  return data as { id: string; email: string | null };
}

/** Links a wallet to an existing account. Refuses if the wallet belongs to another account. */
export async function linkWalletToAccount(userId: string, walletAddress: string): Promise<"linked" | "in-use"> {
  const { error } = await getSupabaseAdmin()
    .from("app_users")
    .update({ wallet_address: walletAddress.toLowerCase() })
    .eq("id", userId)
    .is("wallet_address", null);
  if (error) {
    if (error.code === "23505") return "in-use";
    throw new Error(`Failed to link the wallet: ${error.message}`);
  }
  return "linked";
}

export async function getAccountById(userId: string): Promise<{ id: string; email: string | null; password_hash: string | null; wallet_address: string | null } | null> {
  const { data, error } = await getSupabaseAdmin()
    .from("app_users")
    .select("id, email, password_hash, wallet_address")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw new Error(`Account lookup failed: ${error.message}`);
  return (data as { id: string; email: string | null; password_hash: string | null; wallet_address: string | null } | null) ?? null;
}
