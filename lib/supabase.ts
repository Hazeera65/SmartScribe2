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

export async function saveAnalysisReport(sourceCode: string, analysis: AnalysisResult): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { error } = await supabase.from("contract_scan_reports").insert({
    source_hash: hashSourceCode(sourceCode),
    contract_name: analysis.contractName,
    source_length: sourceCode.length,
    overall_risk: analysis.overallRisk,
    engine: analysis.meta.engine,
    providers_used: analysis.meta.providersUsed,
    finding_count: analysis.findings.length,
    analysis,
  });

  if (error) {
    throw new Error(`Failed to save analysis report: ${error.message}`);
  }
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
}): Promise<string> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("correction_reports")
    .insert({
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

export async function recordCorrectionDecision(id: string, decision: "accepted" | "rejected"): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("correction_reports")
    .update({ decision, decided_at: new Date().toISOString() })
    .eq("id", id)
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
export async function listCorrectionHistory(limit = 20): Promise<CorrectionHistoryRow[]> {
  const supabase = getSupabaseAdmin();
  const runs = await supabase
    .from("correction_reports")
    .select("id, created_at, provider_id, model, decision, decided_at, comparison_summary")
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
export async function vulnerabilityStats(scanLimit = 500): Promise<VulnerabilityStatRow[]> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.rpc("vulnerability_stats", { p_scan_limit: scanLimit });
  if (error) throw new Error(`Vulnerability statistics query failed: ${error.message}`);
  return (data ?? []) as VulnerabilityStatRow[];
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
export async function dashboardData(limit = 10) {
  const supabase = getSupabaseAdmin();
  const [scans, corrections, recent, risk] = await Promise.all([
    supabase.from("contract_scan_reports").select("id", { count: "exact", head: true }),
    supabase.from("correction_reports").select("id", { count: "exact", head: true }),
    supabase
      .from("contract_scan_reports")
      .select("id, contract_name, overall_risk, finding_count, engine, created_at")
      .order("created_at", { ascending: false })
      .limit(limit),
    supabase.from("contract_scan_reports").select("overall_risk").limit(5000),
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
