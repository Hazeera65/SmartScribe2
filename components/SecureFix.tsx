"use client";

import { useEffect, useMemo, useState } from "react";
import type { AnalysisResult, Severity } from "@/types/analysis";
import type { CorrectionReport } from "@/lib/correction";
import type { ComparisonStatus } from "@/lib/correction/compare";
import { diffLines, toSideBySide } from "@/lib/diff";
import { SeverityBadge } from "./SeverityBadge";

type View = "corrected" | "original" | "diff";

const STATUS_META: Record<ComparisonStatus, { label: string; className: string }> = {
  resolved: { label: "Resolved", className: "text-ok" },
  remaining: { label: "Remaining", className: "text-warn" },
  "newly-introduced": { label: "Newly introduced", className: "text-danger" },
  inconclusive: { label: "Inconclusive", className: "text-slate-400" },
};

const SEVERITY_KEYS: Array<Exclude<Severity, "gas">> = ["critical", "high", "medium", "low", "informational"];

function download(filename: string, text: string, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function SecureFix({
  sourceCode,
  onReport,
  fileCount = 1,
}: {
  sourceCode: string;
  onReport?: (report: CorrectionReport | null) => void;
  /** Number of files in the contract. Secure fix works on one file at a time. */
  fileCount?: number;
}) {
  const [signedIn, setSignedIn] = useState(false);
  const [savedName, setSavedName] = useState<string | null>(null);
  const [report, setReportState] = useState<CorrectionReport | null>(null);
  const setReport = (next: CorrectionReport | null) => {
    setReportState(next);
    onReport?.(next);
  };
  const [busy, setBusy] = useState<null | "generate" | "reanalyze">(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>("diff");
  const [reanalysis, setReanalysis] = useState<AnalysisResult | null>(null);
  const [copied, setCopied] = useState(false);

  // The working copy starts as the submitted source. Accepting a fix replaces it;
  // `original` is kept so the user can always revert.
  const [working, setWorking] = useState<string | null>(null);
  const [original, setOriginal] = useState<string | null>(null);
  const currentSource = working ?? sourceCode;

  const rows = useMemo(() => {
    if (!report) return null;
    const ops = diffLines(sourceCode, report.correctedSource);
    return ops ? toSideBySide(ops) : null;
  }, [report, sourceCode]);

  async function generate() {
    setBusy("generate");
    setError(null);
    setReanalysis(null);
    try {
      const res = await fetch("/api/correct", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceCode: currentSource }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? `Correction failed with status ${res.status}.`);
        return;
      }
      setReport(data as CorrectionReport);
      setView("diff");
    } catch {
      setError("Could not reach the correction endpoint. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  }

  async function reanalyzeCorrected() {
    if (!report) return;
    setBusy("reanalyze");
    setError(null);
    try {
      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceCode: report.correctedSource }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? `Reanalysis failed with status ${res.status}.`);
        return;
      }
      setReanalysis(data as AnalysisResult);
    } catch {
      setError("Could not reach the analysis endpoint.");
    } finally {
      setBusy(null);
    }
  }

  async function copyCorrected() {
    if (!report) return;
    await navigator.clipboard.writeText(report.correctedSource);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  /** Records the decision when the run is stored. The local choice applies either way. */
  async function recordDecision(run: CorrectionReport, decision: "accepted" | "rejected") {
    if (!run.persisted) return;
    try {
      const res = await fetch(`/api/corrections/${run.id}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision }),
      });
      if (!res.ok) setError(`The ${decision} decision could not be saved (status ${res.status}). Your change in this page still applies.`);
    } catch {
      setError(`The ${decision} decision could not be saved. Your change in this page still applies.`);
    }
  }

  // Whether the user is signed in decides if an accepted version can be kept in their account.
  useEffect(() => {
    fetch("/api/auth/me")
      .then((r) => r.json())
      .then((d: { user: unknown }) => setSignedIn(Boolean(d.user)))
      .catch(() => setSignedIn(false));
  }, []);

  async function saveToAccount() {
    if (!working) return;
    const name = `Accepted fix ${new Date().toISOString().slice(0, 16).replace("T", " ")}`;
    const res = await fetch("/api/versions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, sourceCode: working, correctionId: report?.persisted ? report.id : null }),
    });
    if (!res.ok) {
      setError("The version could not be saved to your account.");
      return;
    }
    setSavedName(name);
  }

  function accept() {
    if (!report) return;
    void recordDecision(report, "accepted");
    setOriginal(currentSource);
    setWorking(report.correctedSource);
    // Keep the comparison: it still describes the accepted version for the chatbot.
    setReportState(null);
    setReanalysis(null);
  }

  function revert() {
    if (original === null) return;
    setWorking(original);
    setOriginal(null);
  }

  if (fileCount > 1) {
    return (
      <div className="rounded-lg border border-border bg-panel p-5 text-sm text-slate-300">
        This contract has {fileCount} files. Secure fix works on one file at a time, because a corrected file must still
        compile against the others. Analysis and the contract summary do support multi-file contracts.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="rounded-lg border border-warn/40 bg-warn/10 p-4 text-sm text-slate-200">
        <span className="font-medium text-warn">Suggestions, not a guarantee. </span>
        AI-generated corrections are suggestions, not a guarantee of security. Review, test and independently audit the
        corrected contract before deployment. Nothing here is deployed automatically.
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={generate}
          disabled={busy !== null}
          className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-bg transition hover:opacity-90 disabled:opacity-50"
        >
          {busy === "generate" ? "Generating secure fix…" : "Generate Secure Fix"}
        </button>
        {original !== null && (
          <button type="button" onClick={revert} className="rounded-md border border-border px-4 py-2 text-sm transition hover:border-accent">
            Revert to original source
          </button>
        )}
        {working !== null && (
          <span className="text-xs text-ok">An accepted correction is the current working copy. The original is kept for revert.</span>
        )}
        {working !== null && signedIn && !savedName && (
          <button type="button" onClick={saveToAccount} className="rounded-md border border-accent px-4 py-2 text-sm text-accent transition hover:bg-accent hover:text-bg">
            Save to my account
          </button>
        )}
        {savedName && <span className="text-xs text-ok">Saved to your account as “{savedName}”.</span>}
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-danger/30 bg-danger/10 p-4 text-sm text-slate-300">
          {error}
        </div>
      )}

      {busy === "generate" && (
        <p className="text-sm text-slate-500" aria-live="polite">
          Analyzing the original, asking the model for a complete corrected file, checking the public interface, and
          reanalyzing the corrected code through the same pipeline. This can take a minute.
        </p>
      )}

      {report && (
        <div className="flex flex-col gap-6">
          {report.warnings.length > 0 && (
            <div className="rounded-lg border border-warn/40 bg-warn/10 p-4 text-sm text-slate-300">
              <p className="mb-2 font-medium text-warn">Review before using this code</p>
              <ul className="list-disc space-y-1 pl-5">
                {report.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          )}

          <section aria-labelledby="comparison-heading" className="rounded-lg border border-border bg-panel p-5">
            <h3 id="comparison-heading" className="mb-4 font-semibold">
              Before and after
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[420px] text-left text-sm">
                <thead>
                  <tr className="border-b border-border text-slate-400">
                    <th className="py-2 font-medium">Severity</th>
                    <th className="py-2 font-medium">Original</th>
                    <th className="py-2 font-medium">Corrected</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b border-border/60">
                    <td className="py-2">Total findings</td>
                    <td className="py-2 font-mono">{report.comparison.severity.before.total}</td>
                    <td className="py-2 font-mono">{report.comparison.severity.after.total}</td>
                  </tr>
                  {SEVERITY_KEYS.map((k) => (
                    <tr key={k} className="border-b border-border/60">
                      <td className="py-2 capitalize">{k}</td>
                      <td className="py-2 font-mono">{report.comparison.severity.before[k]}</td>
                      <td className="py-2 font-mono">{report.comparison.severity.after[k]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-xs text-slate-500">
              Resolved {report.comparison.counts.resolved} · Remaining {report.comparison.counts.remaining} · Newly
              introduced {report.comparison.counts.newlyIntroduced} · Inconclusive {report.comparison.counts.inconclusive} ·
              Unverified (AI-only) {report.comparison.counts.unverified}
            </p>
          </section>

          <section aria-labelledby="items-heading" className="flex flex-col gap-3">
            <h3 id="items-heading" className="font-semibold">
              Findings by status
            </h3>
            {report.comparison.items.length === 0 && <p className="text-sm text-slate-500">No findings in either version.</p>}
            {report.comparison.items.map((item, i) => {
              const f = item.corrected ?? item.original;
              return (
                <div key={i} className="rounded-lg border border-border bg-panel p-4">
                  <div className="mb-1 flex flex-wrap items-center gap-2">
                    <span className={`text-sm font-medium ${STATUS_META[item.status].className}`}>
                      {STATUS_META[item.status].label}
                    </span>
                    {f && <SeverityBadge severity={f.severity} />}
                    {f?.swcId && <span className="font-mono text-xs text-slate-500">{f.swcId}</span>}
                    {f && <span className="text-sm text-slate-200">{f.title}</span>}
                  </div>
                  <p className="text-xs text-slate-500">{item.basis}</p>
                </div>
              );
            })}
          </section>

          <section aria-labelledby="solhint-heading" className="flex flex-col gap-3">
            <h3 id="solhint-heading" className="font-semibold">
              Solhint warnings by rule
            </h3>
            {!report.comparison.solhint.comparable && (
              <p className="text-sm text-warn">
                Solhint did not run on one of the two versions, so its warnings are not compared. Results below are inconclusive.
              </p>
            )}
            {report.comparison.solhint.items.length === 0 ? (
              <p className="text-sm text-slate-500">Solhint reported no warnings for either version.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[480px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-border text-slate-400">
                      <th className="py-2 font-medium">Rule</th>
                      <th className="py-2 font-medium">Status</th>
                      <th className="py-2 font-medium">Original</th>
                      <th className="py-2 font-medium">Corrected</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.comparison.solhint.items.map((i) => (
                      <tr key={i.ruleId} className="border-b border-border/60">
                        <td className="py-2 font-mono text-xs text-slate-200">{i.ruleId}</td>
                        <td className={`py-2 ${STATUS_META[i.status].className}`}>{STATUS_META[i.status].label}</td>
                        <td className="py-2 font-mono">{i.originalCount}</td>
                        <td className="py-2 font-mono">{i.correctedCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="text-xs text-slate-500">Solhint warnings are matched by rule and count, so moved lines do not change the result.</p>
          </section>

          <section aria-labelledby="explain-heading" className="flex flex-col gap-3 rounded-lg border border-border bg-panel p-5 text-sm">
            <h3 id="explain-heading" className="font-semibold">
              What the model changed
            </h3>
            {report.proposal.modifications.map((m, i) => (
              <p key={i} className="text-slate-300">
                <span className="font-mono text-slate-400">{m.functionName ?? "contract"}</span>: {m.description}{" "}
                <span className="text-slate-500">({m.reason})</span>
              </p>
            ))}
            {report.proposal.interfaceChanges.length > 0 && (
              <div>
                <p className="font-medium text-warn">Interface or storage changes (need your review)</p>
                <ul className="list-disc pl-5 text-slate-300">{report.proposal.interfaceChanges.map((c) => <li key={c}>{c}</li>)}</ul>
              </div>
            )}
            {report.proposal.compatibilityNotes.length > 0 && (
              <div>
                <p className="font-medium">Compatibility notes</p>
                <ul className="list-disc pl-5 text-slate-300">{report.proposal.compatibilityNotes.map((c) => <li key={c}>{c}</li>)}</ul>
              </div>
            )}
            {report.proposal.assumptions.length > 0 && (
              <div>
                <p className="font-medium">Assumptions</p>
                <ul className="list-disc pl-5 text-slate-300">{report.proposal.assumptions.map((c) => <li key={c}>{c}</li>)}</ul>
              </div>
            )}
            {report.proposal.unresolved.length > 0 && (
              <div>
                <p className="font-medium text-danger">Not fixed with confidence</p>
                <ul className="list-disc pl-5 text-slate-300">
                  {report.proposal.unresolved.map((u) => (
                    <li key={u.title}>
                      {u.title}: {u.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="text-xs text-slate-600">
              Generated by {report.provider.id} ({report.provider.model}). Preservation check:{" "}
              {report.preservation.checked ? (report.preservation.requiresReview ? "changes need review" : "no breaking change found") : "not run"}.
            </p>
          </section>

          <section aria-labelledby="code-heading" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <h3 id="code-heading" className="mr-auto font-semibold">
                Proposed code
              </h3>
              {(["diff", "original", "corrected"] as View[]).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setView(v)}
                  aria-pressed={view === v}
                  className={`rounded-md border px-3 py-1 text-xs transition ${
                    view === v ? "border-accent text-accent" : "border-border text-slate-400 hover:border-accent"
                  }`}
                >
                  {v === "diff" ? "Side-by-side diff" : v === "original" ? "Original" : "Corrected"}
                </button>
              ))}
            </div>

            {view === "diff" ? (
              rows ? (
                <div className="grid gap-2 md:grid-cols-2">
                  <CodeColumn title="Original" side="left" rows={rows} />
                  <CodeColumn title="Corrected" side="right" rows={rows} />
                </div>
              ) : (
                <p className="text-sm text-slate-500">The files are too large for an inline diff. Use the Original or Corrected view.</p>
              )
            ) : (
              <pre className="max-h-[520px] overflow-auto rounded-lg border border-border bg-bg p-4 font-mono text-xs text-slate-300">
                {view === "original" ? sourceCode : report.correctedSource}
              </pre>
            )}

            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={copyCorrected} className="rounded-md border border-border px-3 py-1.5 text-sm transition hover:border-accent">
                {copied ? "Copied" : "Copy corrected code"}
              </button>
              <button
                type="button"
                onClick={() => download("contract-secure.sol", report.correctedSource, "text/plain")}
                className="rounded-md border border-border px-3 py-1.5 text-sm transition hover:border-accent"
              >
                Download corrected .sol
              </button>
              <button
                type="button"
                onClick={reanalyzeCorrected}
                disabled={busy !== null}
                className="rounded-md border border-border px-3 py-1.5 text-sm transition hover:border-accent disabled:opacity-50"
              >
                {busy === "reanalyze" ? "Reanalyzing…" : "Reanalyze corrected code"}
              </button>
              <button type="button" onClick={accept} className="rounded-md bg-ok/90 px-3 py-1.5 text-sm font-medium text-bg transition hover:opacity-90">
                Accept corrected code
              </button>
              <button
                type="button"
                onClick={() => {
                  void recordDecision(report, "rejected");
                  setReport(null);
                  setReanalysis(null);
                }}
                className="rounded-md border border-border px-3 py-1.5 text-sm text-slate-400 transition hover:border-danger hover:text-danger"
              >
                Reject suggested changes
              </button>
            </div>

            {reanalysis && (
              <div className="rounded-lg border border-border bg-panel p-4 text-sm">
                <p className="text-slate-300">
                  Reanalysis of the corrected code: <span className="font-medium">{reanalysis.findings.length}</span> finding(s), overall risk{" "}
                  <span className="font-medium">{reanalysis.overallRisk}</span>. Engine: {reanalysis.meta.engine}
                  {reanalysis.meta.aiProvider ? ` · AI: ${reanalysis.meta.aiProvider}` : " · no AI reasoning"}.
                </p>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

function CodeColumn({
  title,
  side,
  rows,
}: {
  title: string;
  side: "left" | "right";
  rows: ReturnType<typeof toSideBySide>;
}) {
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-bg">
      <div className="border-b border-border px-3 py-2 text-xs font-medium text-slate-400">{title}</div>
      <div className="max-h-[520px] overflow-auto font-mono text-xs">
        {rows.map((row, i) => {
          const cell = row[side];
          return (
            <div
              key={i}
              className={`flex whitespace-pre px-2 ${
                cell?.changed ? (side === "left" ? "bg-danger/15" : "bg-ok/15") : ""
              }`}
            >
              <span className="w-8 shrink-0 select-none pr-2 text-right text-slate-600">{cell?.n ?? ""}</span>
              <span className="text-slate-300">{cell?.text ?? ""}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
