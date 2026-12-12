"use client";

import { useState } from "react";
import { ContractInput } from "@/components/ContractInput";
import { AnalysisResults } from "@/components/AnalysisResults";
import { AnalysisSkeleton } from "@/components/Skeleton";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { ContractSummary } from "@/components/ContractSummary";
import { SecureFix } from "@/components/SecureFix";
import type { AnalysisResult } from "@/types/analysis";
import type { ContractSummary as Summary } from "@/types/summary";
import type { CorrectionReport } from "@/lib/correction";

type Tab = "report" | "summary" | "fix";
const TABS: Array<{ id: Tab; label: string }> = [
  { id: "report", label: "Security report" },
  { id: "summary", label: "Contract summary" },
  { id: "fix", label: "Secure fix" },
];

interface ApiError {
  message: string;
  code: string;
}

/** Turns the API's error codes into something a user can act on. */
function describeError(code: string, message: string): string {
  switch (code) {
    case "provider_unconfigured":
      return `${message} Deterministic analysis (Solhint + AST detectors) still works without any keys — see /api/health for what's configured.`;
    case "rate_limited":
      return `${message} The analysis endpoint allows 10 requests per minute.`;
    case "payload_too_large":
      return `${message} Try analyzing a single contract file rather than a full flattened bundle.`;
    case "upstream_failed":
      return `${message} Check the address is correct, verified on the block explorer, and on the chain you selected.`;
    case "timeout":
      return message;
    default:
      return message;
  }
}

export default function AnalyzePage() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [tab, setTab] = useState<Tab>("report");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [summaryBusy, setSummaryBusy] = useState(false);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  // Source of the analysed contract: for address lookups the API returns it.
  const [analysedSource, setAnalysedSource] = useState<string | null>(null);
  // Every file of a multi-file contract (null for one file), and which file is the entry.
  const [analysedSources, setAnalysedSources] = useState<Record<string, string> | null>(null);
  const [analysedEntry, setAnalysedEntry] = useState<string | null>(null);
  const [, setCorrectionForChat] = useState<null | object>(null);

  async function loadSummary(source: string, sources: Record<string, string> | null, entry: string | null) {
    setSummaryBusy(true);
    setSummaryError(null);
    try {
      const res = await fetch("/api/summary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceCode: source, sources: sources ?? undefined, entryFile: entry ?? undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSummaryError(data.error ?? `Summary failed with status ${res.status}.`);
        return;
      }
      setSummary(data as Summary);
      sessionStorage.setItem("smartscribe:lastSummary", JSON.stringify(data));
    } catch {
      setSummaryError("Could not reach the summary endpoint.");
    } finally {
      setSummaryBusy(false);
    }
  }

  /** Keeps only what the chatbot needs: statuses and counts, not full source copies. */
  function storeCorrectionForChat(report: CorrectionReport | null) {
    if (!report) {
      sessionStorage.removeItem("smartscribe:lastCorrection");
      setCorrectionForChat(null);
      return;
    }
    const slim = {
      warnings: report.warnings,
      solhint: {
        comparable: report.comparison.solhint.comparable,
        counts: report.comparison.solhint.counts,
        items: report.comparison.solhint.items.map((i) => ({ ruleId: i.ruleId, status: i.status, originalCount: i.originalCount, correctedCount: i.correctedCount })),
      },
      preservation: { checked: report.preservation.checked, requiresReview: report.preservation.requiresReview, issues: report.preservation.issues },
      comparison: {
        correctedAnalyzable: report.comparison.correctedAnalyzable,
        counts: report.comparison.counts,
        severity: report.comparison.severity,
        items: report.comparison.items.map((i) => ({
          status: i.status,
          title: (i.corrected ?? i.original)?.title,
          swcId: (i.corrected ?? i.original)?.swcId ?? null,
          functionName: (i.corrected ?? i.original)?.functionName ?? null,
          basis: i.basis,
        })),
      },
      proposal: {
        vulnerabilitiesAddressed: report.proposal.vulnerabilitiesAddressed,
        modifications: report.proposal.modifications,
        interfaceChanges: report.proposal.interfaceChanges,
        unresolved: report.proposal.unresolved,
      },
    };
    sessionStorage.setItem("smartscribe:lastCorrection", JSON.stringify(slim));
    setCorrectionForChat(slim);
  }

  function selectTab(next: Tab) {
    setTab(next);
    if (next === "summary" && !summary && !summaryBusy && analysedSource) void loadSummary(analysedSource, analysedSources, analysedEntry);
  }

  async function handleAnalyze(input: { sourceCode?: string; address?: string }) {
    setBusy(true);
    setError(null);
    setResult(null);
    setSummary(null);
    setAnalysedSource(null);
    setCorrectionForChat(null);
    sessionStorage.removeItem("smartscribe:lastSummary");
    sessionStorage.removeItem("smartscribe:lastCorrection");
    setTab("report");

    try {
      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });

      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        setError({
          code: data.code ?? "internal",
          message: data.error ?? `Analysis failed with status ${res.status}.`,
        });
        return;
      }

      setResult(data);
      setAnalysedSource(typeof data.sourceCode === "string" ? data.sourceCode : input.sourceCode ?? null);
      setAnalysedSources(data.sources ?? null);
      setAnalysedEntry(data.entryFile ?? null);
      try {
        sessionStorage.setItem("smartscribe:lastAnalysis", JSON.stringify(data));
        if (input.sourceCode) sessionStorage.setItem("smartscribe:lastSource", input.sourceCode);
      } catch {
        // Storage full or disabled: the chatbot just won't be pre-loaded with
        // this contract. Not worth failing a completed analysis over.
      }
    } catch {
      setError({
        code: "network",
        message: "Could not reach the analysis endpoint. Check your connection and try again.",
      });
    } finally {
      setBusy(false);
    }
  }

  // The AI leg is optional; say so plainly rather than presenting a partial
  // report as if it were the full pipeline.
  const degraded = result != null && !result.meta.providersUsed.includes("gemini");

  return (
    <div className="flex flex-col gap-10">
      <div>
        <h1 className="mb-2 text-2xl font-bold">Analyze a Contract</h1>
        <p className="text-slate-400">
          Paste Solidity source or a verified contract address. Runs Solhint, a solc-js AST parse
          with security detectors, RAG retrieval against known vulnerabilities, and Gemini
          reasoning.
        </p>
      </div>

      <ContractInput onAnalyze={handleAnalyze} busy={busy} />

      {error && (
        <div className="rounded-lg border border-danger/30 bg-danger/10 p-4">
          <p className="mb-1 font-medium text-danger">Analysis failed</p>
          <p className="text-sm text-slate-300">{describeError(error.code, error.message)}</p>
          <p className="mt-2 font-mono text-xs text-slate-500">code: {error.code}</p>
        </div>
      )}

      {busy && <AnalysisSkeleton />}

      {degraded && !busy && (
        <div className="rounded-lg border border-warn/30 bg-warn/10 p-4 text-sm text-slate-300">
          <span className="font-medium text-warn">Deterministic results only. </span>
          No AI provider is configured, so these findings come from the AST detectors and Solhint
          alone — there is no LLM explanation or gas-optimization pass. Set{" "}
          <code className="rounded bg-bg px-1 py-0.5 text-xs">GEMINI_API_KEY</code> to enable the
          full pipeline.
        </div>
      )}

      {result && !busy && (
        <div className="flex flex-col gap-6">
          <p className="text-xs text-slate-500">Analyses and corrections are stored only when you are signed in. <a href="/account" className="text-accent underline">Account</a></p>
          <div role="tablist" aria-label="Analysis views" className="flex flex-wrap gap-2 border-b border-border pb-3">
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                type="button"
                aria-selected={tab === t.id}
                onClick={() => selectTab(t.id)}
                className={`rounded-md px-3 py-1.5 text-sm transition ${
                  tab === t.id ? "bg-panel text-slate-100 ring-1 ring-accent" : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {tab === "report" && (
            <ErrorBoundary>
              <AnalysisResults result={result} />
            </ErrorBoundary>
          )}

          {tab === "summary" && (
            <ErrorBoundary>
              {summaryBusy && <p className="text-sm text-slate-500">Building the contract summary…</p>}
              {summaryError && <p className="text-sm text-danger">{summaryError}</p>}
              {summary && <ContractSummary summary={summary} />}
              {!summaryBusy && !summary && !summaryError && !analysedSource && (
                <p className="text-sm text-slate-500">The contract source is not available for this analysis.</p>
              )}
            </ErrorBoundary>
          )}

          {tab === "fix" && (
            <ErrorBoundary>
              {analysedSource ? (
                <SecureFix sourceCode={analysedSource} onReport={storeCorrectionForChat} fileCount={analysedSources ? Object.keys(analysedSources).length : 1} />
              ) : (
                <p className="text-sm text-slate-500">The contract source is not available for this analysis.</p>
              )}
            </ErrorBoundary>
          )}
        </div>
      )}
    </div>
  );
}
