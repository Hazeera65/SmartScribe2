"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

interface Modification { position: number; function_name: string | null; description: string; reason: string | null }
interface CorrectionRun {
  id: string;
  created_at: string;
  provider_id: string | null;
  model: string | null;
  decision: "accepted" | "rejected" | null;
  counts: Record<string, number>;
  modifications: Modification[];
}
interface SavedVersion { id: string; name: string; source_hash: string; correction_id: string | null; created_at: string }
interface DashboardResponse {
  configured: boolean;
  user?: { email: string };
  totals?: { analyses: number; corrections: number };
  riskDistribution?: Record<string, number>;
  riskSampleSize?: number;
  recent?: Array<{ id: string; contract_name: string | null; overall_risk: string; finding_count: number; engine: string; created_at: string }>;
  vulnerabilities?: Array<{ swc_id: string; title: string; findings: number; scans: number }>;
  trend?: Array<{ day: string; swc_id: string; findings: number }>;
  corrections?: CorrectionRun[];
  versions?: SavedVersion[];
}

export default function DashboardPage() {
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function reload() {
    const res = await fetch("/api/dashboard");
    const body = await res.json().catch(() => ({}));
    if (res.status === 401) return setSignedOut(true);
    if (!res.ok) return setError(body.error ?? `Dashboard failed (${res.status}).`);
    setData(body as DashboardResponse);
  }

  useEffect(() => {
    fetch("/api/dashboard")
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (res.status === 401) return setSignedOut(true);
        if (!res.ok) return setError(body.error ?? `Dashboard failed (${res.status}).`);
        setData(body as DashboardResponse);
      })
      .catch(() => setError("Could not reach the server."));
  }, []);

  async function downloadVersion(v: SavedVersion) {
    const res = await fetch(`/api/versions/${v.id}`);
    if (!res.ok) return setError("The saved version could not be opened.");
    const { source_code, name } = await res.json();
    const url = URL.createObjectURL(new Blob([source_code], { type: "text/plain;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${name.replace(/[^a-z0-9-_]+/gi, "-") || "version"}.sol`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function deleteVersion(v: SavedVersion) {
    if (!confirm(`Delete “${v.name}”? This removes its source from your account.`)) return;
    await fetch(`/api/versions/${v.id}`, { method: "DELETE" });
    await reload();
  }

  // Trend: one row per day, one column per SWC identifier.
  const trendDays = [...new Set((data?.trend ?? []).map((t) => t.day))].sort().reverse();
  const trendSwcs = [...new Set((data?.trend ?? []).map((t) => t.swc_id))].sort();
  const trendCell = (day: string, swc: string) => (data?.trend ?? []).find((t) => t.day === day && t.swc_id === swc)?.findings ?? 0;

  return (
    <div className="flex flex-col gap-10">
      <section>
        <h1 className="text-3xl font-semibold">Dashboard</h1>
        <p className="mt-2 max-w-2xl text-slate-400">
          Your own figures, read from the database. Only signed-in users have analyses and corrections saved.
        </p>
      </section>

      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {!data && !error && !signedOut && <p className="text-sm text-slate-500">Loading…</p>}

      {signedOut && (
        <div className="rounded-lg border border-border bg-panel p-5 text-sm text-slate-300">
          Sign in to see your dashboard. <Link href="/account" className="text-accent underline">Sign in or create an account</Link>.
        </div>
      )}

      {data && !data.configured && (
        <div className="rounded-lg border border-border bg-panel p-5 text-sm text-slate-300">
          Accounts need the database, so there is no history to show. Analysis still works without it.
        </div>
      )}

      {data?.configured && (
        <>
          <p className="text-sm text-slate-400">Signed in as <span className="font-mono text-slate-200">{data.user?.email}</span>.</p>
          <section className="grid gap-4 sm:grid-cols-2">
            <Stat label="Your saved analyses" value={data.totals?.analyses ?? 0} />
            <Stat label="Your saved correction runs" value={data.totals?.corrections ?? 0} />
          </section>

          <Panel title="Findings per day (last 14 days)">
            {trendDays.length === 0 ? (
              <p className="text-sm text-slate-500">No findings in the last 14 days.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[480px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-border text-slate-400">
                      <th className="py-2 font-medium">Day (UTC)</th>
                      {trendSwcs.map((s) => <th key={s} className="py-2 text-right font-mono text-xs font-medium">{s}</th>)}
                      <th className="py-2 text-right font-medium">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {trendDays.map((day) => {
                      const total = trendSwcs.reduce((s, swc) => s + trendCell(day, swc), 0);
                      return (
                        <tr key={day} className="border-b border-border/60">
                          <td className="py-2 font-mono text-xs">{day}</td>
                          {trendSwcs.map((swc) => <td key={swc} className="py-2 text-right font-mono">{trendCell(day, swc) || "·"}</td>)}
                          <td className="py-2 text-right font-mono">{total}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          <Panel title="Vulnerabilities found (your last 500 analyses)">
            {(data.vulnerabilities ?? []).length === 0 ? (
              <p className="text-sm text-slate-500">No findings saved yet.</p>
            ) : (
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-border text-slate-400">
                    <th className="py-2 font-medium">SWC</th>
                    <th className="py-2 font-medium">Title</th>
                    <th className="py-2 text-right font-medium">Findings</th>
                    <th className="py-2 text-right font-medium">Contracts</th>
                  </tr>
                </thead>
                <tbody>
                  {data.vulnerabilities!.map((v) => (
                    <tr key={v.swc_id} className="border-b border-border/60">
                      <td className="py-2 font-mono text-xs text-slate-300">{v.swc_id}</td>
                      <td className="py-2">{v.title}</td>
                      <td className="py-2 text-right font-mono">{v.findings}</td>
                      <td className="py-2 text-right font-mono">{v.scans}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>

          <Panel title="Saved versions">
            {(data.versions ?? []).length === 0 ? (
              <p className="text-sm text-slate-500">Nothing saved. After a secure fix, use “Save to my account”.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-border/60 text-sm">
                {data.versions!.map((v) => (
                  <li key={v.id} className="flex flex-wrap items-center gap-3 py-3">
                    <span className="font-medium text-slate-200">{v.name}</span>
                    <span className="font-mono text-xs text-slate-500">{v.created_at.replace("T", " ").slice(0, 16)}</span>
                    <span className="ml-auto flex gap-2">
                      <button type="button" onClick={() => downloadVersion(v)} className="rounded-md border border-border px-2.5 py-1 text-xs hover:border-accent">Download</button>
                      <button type="button" onClick={() => deleteVersion(v)} className="rounded-md border border-border px-2.5 py-1 text-xs text-slate-400 hover:border-danger hover:text-danger">Delete</button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Correction history">
            {(data.corrections ?? []).length === 0 ? (
              <p className="text-sm text-slate-500">No correction runs saved yet.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-border/60">
                {data.corrections!.map((run) => (
                  <li key={run.id} className="py-3 text-sm">
                    <details>
                      <summary className="cursor-pointer">
                        <span className="font-mono text-xs text-slate-500">{run.created_at.replace("T", " ").slice(0, 16)}</span>{" "}
                        <span className="text-slate-300">{run.provider_id ?? "unknown provider"}</span>{" "}
                        <span className={run.decision === "accepted" ? "text-ok" : run.decision === "rejected" ? "text-danger" : "text-slate-500"}>{run.decision ?? "no decision"}</span>{" "}
                        <span className="text-xs text-slate-500">resolved {run.counts.resolved ?? 0} · remaining {run.counts.remaining ?? 0} · new {run.counts.newlyIntroduced ?? 0}</span>
                      </summary>
                      <ol className="mt-2 list-decimal space-y-1 pl-6 text-slate-400">
                        {run.modifications.length === 0 && <li>No modifications were recorded.</li>}
                        {run.modifications.map((m) => (
                          <li key={m.position}>
                            <span className="font-mono text-xs text-slate-300">{m.function_name ?? "contract"}</span>: {m.description}
                            {m.reason ? <span className="text-slate-600"> ({m.reason})</span> : null}
                          </li>
                        ))}
                      </ol>
                    </details>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Overall risk">
            {(data.riskSampleSize ?? 0) === 0 ? (
              <p className="text-sm text-slate-500">No analyses saved yet.</p>
            ) : (
              <ul className="flex flex-col gap-2 text-sm">
                {Object.entries(data.riskDistribution ?? {}).sort((a, b) => b[1] - a[1]).map(([risk, count]) => (
                  <li key={risk} className="flex items-center gap-3">
                    <span className="w-24 capitalize text-slate-300">{risk}</span>
                    <span className="font-mono text-slate-400">{count}</span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Recent analyses">
            {(data.recent ?? []).length === 0 ? (
              <p className="text-sm text-slate-500">Nothing saved yet. Run an analysis while signed in to see it here.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[480px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-border text-slate-400">
                      <th className="py-2 font-medium">Contract</th>
                      <th className="py-2 font-medium">Risk</th>
                      <th className="py-2 font-medium">Findings</th>
                      <th className="py-2 font-medium">Engine</th>
                      <th className="py-2 font-medium">When (UTC)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.recent!.map((r) => (
                      <tr key={r.id} className="border-b border-border/60">
                        <td className="py-2">{r.contract_name ?? "unnamed"}</td>
                        <td className="py-2 capitalize">{r.overall_risk}</td>
                        <td className="py-2 font-mono">{r.finding_count}</td>
                        <td className="py-2 text-slate-400">{r.engine}</td>
                        <td className="py-2 font-mono text-xs text-slate-500">{r.created_at.replace("T", " ").slice(0, 16)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </>
      )}

      <div className="flex gap-3">
        <Link href="/analyze" className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-bg">New analysis</Link>
        <Link href="/chat" className="rounded-md border border-border px-4 py-2 text-sm">Chatbot</Link>
      </div>
    </div>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-border bg-panel p-5">
      <h2 className="mb-3 font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg border border-border bg-panel p-5">
      <p className="text-xs uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-2 font-mono text-3xl text-slate-100">{value}</p>
    </div>
  );
}
