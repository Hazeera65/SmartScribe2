import type { AnalysisResult } from "@/types/analysis";
import { SeverityBadge } from "./SeverityBadge";

export function AnalysisResults({ result }: { result: AnalysisResult }) {
  return (
    <div className="flex flex-col gap-8">
      <div className="rounded-lg border border-border bg-panel p-6">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-semibold">
            {result.contractName ?? "Contract"} — Overall Risk
          </h2>
          <SeverityBadge severity={result.overallRisk} />
        </div>
        <p className="text-sm text-slate-400">{result.summary}</p>
        <div className="mt-4 flex flex-wrap gap-2 text-xs text-slate-500">
          {result.meta.providersUsed.map((p) => (
            <span key={p} className="rounded border border-border px-2 py-0.5 font-mono">
              {p}
            </span>
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-4">
        <h3 className="font-semibold">
          Findings <span className="text-slate-500">({result.findings.length})</span>
        </h3>
        {result.findings.length === 0 && (
          <p className="text-sm text-slate-500">No vulnerabilities were identified from the provided evidence.</p>
        )}
        {result.findings.map((f) => (
          <div key={f.id} className="rounded-lg border border-border bg-panel p-5">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <SeverityBadge severity={f.severity} />
              {f.swcId && (
                <span className="rounded border border-border px-2 py-0.5 font-mono text-xs text-slate-400">
                  {f.swcId}
                </span>
              )}
              {typeof f.line === "number" && (
                <span className="font-mono text-xs text-slate-500">line {f.line}</span>
              )}
              <h4 className="font-medium">{f.title}</h4>
            </div>
            <pre className="mb-3 overflow-x-auto rounded bg-bg p-3 font-mono text-xs text-slate-300">
              {f.evidence || "(no evidence snippet provided)"}
            </pre>
            <p className="mb-2 text-sm text-slate-300">{f.explanation}</p>
            <p className="mb-2 text-sm text-slate-400">
              <span className="font-medium text-slate-300">Risk: </span>
              {f.risk}
            </p>
            <p className="text-sm text-ok">
              <span className="font-medium">Recommended fix: </span>
              {f.recommendedFix}
            </p>
          </div>
        ))}
      </div>

      {result.gasOptimizations.length > 0 && (
        <div className="flex flex-col gap-4">
          <h3 className="font-semibold">Gas Optimizations</h3>
          {result.gasOptimizations.map((tip, i) => (
            <div key={i} className="rounded-lg border border-border bg-panel p-4">
              <div className="mb-1 flex items-center gap-2">
                <SeverityBadge severity="gas" />
                <h4 className="font-medium">{tip.title}</h4>
                {typeof tip.line === "number" && (
                  <span className="font-mono text-xs text-slate-500">line {tip.line}</span>
                )}
              </div>
              <div className="mb-2 flex flex-wrap gap-2 text-xs text-slate-500">
                <span className="rounded border border-border px-2 py-0.5 capitalize">
                  {tip.confidence} confidence
                </span>
                <span className="rounded border border-border px-2 py-0.5 capitalize">
                  {tip.evidence}
                </span>
              </div>
              <p className="text-sm text-slate-400">{tip.explanation}</p>
              {tip.estimatedSavings ? (
                <p className="mt-1 text-xs text-ok">Measured/estimated savings: {tip.estimatedSavings}</p>
              ) : (
                <p className="mt-1 text-xs text-slate-500">
                  Savings not measured yet; treat this as an applicable optimization candidate.
                </p>
              )}
            </div>
          ))}
        </div>
      )}

      {result.retrievedContext.length > 0 && (
        <div className="flex flex-col gap-3">
          <h3 className="font-semibold">Retrieved Precedents (RAG)</h3>
          {result.retrievedContext.map((r) => (
            <div key={r.id} className="rounded-lg border border-border bg-panel p-4 text-sm">
              <div className="mb-1 flex items-center gap-2 text-xs text-slate-500">
                <span>{r.metadata.vulnerabilityType}</span>
                {r.metadata.swcId && <span>· {r.metadata.swcId}</span>}
                <span>· similarity {r.similarity.toFixed(2)}</span>
              </div>
              <p className="text-slate-400">{r.content.slice(0, 240)}...</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
