"use client";

import type { ContractSummary as Summary, PermissionStatus } from "@/types/summary";
import { summaryToMarkdown } from "@/lib/summary/report";

const STATUS_LABEL: Record<PermissionStatus, string> = {
  "explicitly-authorized": "Allowed",
  "explicitly-denied": "Denied",
  "publicly-accessible": "Open",
  inherited: "Allowed (inherited)",
  conditional: "Conditional",
  unknown: "Unknown",
};

const STATUS_CLASS: Record<PermissionStatus, string> = {
  "explicitly-authorized": "text-ok",
  "explicitly-denied": "text-danger",
  "publicly-accessible": "text-slate-300",
  inherited: "text-ok",
  conditional: "text-warn",
  unknown: "text-slate-500",
};

function Section({ title, children, defaultOpen = false }: { title: string; children: React.ReactNode; defaultOpen?: boolean }) {
  return (
    <details open={defaultOpen} className="group rounded-lg border border-border bg-panel">
      <summary className="cursor-pointer select-none list-none px-5 py-4 font-medium marker:hidden">
        <span className="mr-2 inline-block transition group-open:rotate-90">›</span>
        {title}
      </summary>
      <div className="border-t border-border px-5 py-4 text-sm text-slate-300">{children}</div>
    </details>
  );
}

function downloadMarkdown(filename: string, text: string) {
  const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function ContractSummary({ summary }: { summary: Summary }) {
  const { permissionMatrix: matrix } = summary;

  if (summary.compileError) {
    return (
      <div className="rounded-lg border border-danger/30 bg-danger/10 p-4 text-sm">
        <p className="mb-1 font-medium text-danger">The summary could not be built.</p>
        <p className="text-slate-300">{summary.limitations[0]}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-panel p-5">
        <div>
          <h2 className="font-semibold">{summary.contractName ?? "Contract"} — summary</h2>
          <p className="mt-1 text-xs text-slate-500">
            Narrative: {summary.narrative.source === "ai" ? `AI (${summary.narrative.model ?? "model"})` : "deterministic"}
            {summary.narrative.fallbackReason ? ` · ${summary.narrative.fallbackReason}` : ""}
          </p>
        </div>
        <button
          type="button"
          onClick={() =>
            downloadMarkdown(`${summary.contractName ?? "contract"}-summary.md`, summaryToMarkdown(summary))
          }
          className="rounded-md border border-border px-3 py-1.5 text-sm transition hover:border-accent"
        >
          Download report (.md)
        </button>
      </div>

      <Section title="Overview" defaultOpen>
        <p className="mb-3 text-base leading-relaxed text-slate-200">{summary.overview || "No overview available."}</p>
      </Section>

      <Section title="Role and permission matrix" defaultOpen>
        {matrix.actions.length === 0 ? (
          <p className="text-slate-500">No externally callable functions were found.</p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[480px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-slate-400">
                    <th className="py-2 pr-3 font-medium">Function</th>
                    {matrix.roles.map((r) => (
                      <th key={r} className="px-2 py-2 font-medium">
                        {r}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {matrix.actions.map((action) => (
                    <tr key={action} className="border-b border-border/60">
                      <td className="py-2 pr-3 font-mono text-slate-200">{action}</td>
                      {matrix.roles.map((role) => {
                        const e = matrix.entries.find((x) => x.functionName === action && x.role === role);
                        if (!e) return <td key={role} className="px-2 py-2 text-slate-600">—</td>;
                        return (
                          <td key={role} className="px-2 py-2" title={e.explanation}>
                            <span className={STATUS_CLASS[e.status]}>{STATUS_LABEL[e.status]}</span>
                            {e.evidence?.line ? (
                              <span className="ml-1 font-mono text-[10px] text-slate-600">L{e.evidence.line}</span>
                            ) : null}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-4 flex flex-col gap-2 text-xs text-slate-500">
              {matrix.entries
                .filter((e) => e.evidence && e.role === matrix.roles[0])
                .map((e) => (
                  <p key={`${e.functionName}-${e.evidence?.line}`}>
                    <span className="font-mono text-slate-400">{e.functionName}</span>
                    {e.evidence?.line ? ` · line ${e.evidence.line}` : ""}: <code>{e.evidence?.snippet}</code>
                  </p>
                ))}
            </div>
          </>
        )}
      </Section>

      <Section title="Functions">
        <div className="flex flex-col gap-4">
          {summary.functions.map((f) => (
            <div key={f.name} className="rounded border border-border/70 p-3">
              <div className="mb-1 flex flex-wrap items-center gap-2">
                <span className="font-mono text-slate-100">{f.name}</span>
                <span className="rounded border border-border px-1.5 py-0.5 text-[11px] text-slate-500">
                  {f.visibility}
                </span>
                {f.line ? <span className="font-mono text-[11px] text-slate-600">line {f.line}</span> : null}
              </div>
              <p className="text-slate-300">{f.explanation}</p>
            </div>
          ))}
        </div>
      </Section>

      <Section title="State variables">
        <ul className="flex flex-col gap-2">
          {summary.stateVariables.map((v) => (
            <li key={v.name}>
              <span className="font-mono text-slate-100">{v.name}</span>{" "}
              <span className="text-slate-500">({v.type})</span> — {v.explanation}
            </li>
          ))}
          {summary.stateVariables.length === 0 && <li className="text-slate-500">No state variables.</li>}
        </ul>
      </Section>

      <Section title="Financial operations">
        <ul className="flex flex-col gap-1">
          <li>Payable functions: {summary.financialOperations.payableFunctions.join(", ") || "none"}</li>
          {summary.financialOperations.etherTransfers.map((t) => (
            <li key={t}>Ether: {t}</li>
          ))}
          {summary.financialOperations.tokenTransfers.map((t) => (
            <li key={t}>Tokens: {t}</li>
          ))}
        </ul>
      </Section>

      <Section title="External interactions">
        {summary.externalInteractions.length === 0 ? (
          <p className="text-slate-500">No calls to other contracts were detected.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {summary.externalInteractions.map((e, i) => (
              <li key={`${e.function}-${i}`}>
                <span className="font-mono">{e.function}</span> calls <span className="font-mono">{e.target}.{e.memberName}</span>
                {e.line ? <span className="text-slate-600"> · line {e.line}</span> : null}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Inheritance, access and upgradeability">
        <ul className="flex flex-col gap-1">
          <li>Inherits: {summary.inheritance.join(", ") || "nothing"}</li>
          <li>Imports: {summary.imports.join(", ") || "none"}</li>
          <li>Access mechanisms: {summary.accessControlMechanisms.join(", ") || "none detected"}</li>
          <li>Upgradeability: {summary.upgradeability.isUpgradeable ? summary.upgradeability.indicators.join("; ") : "no indicators"}</li>
        </ul>
      </Section>

      <Section title="Security observations">
        {summary.securityObservations.length === 0 ? (
          <p className="text-slate-500">No pattern-level observations.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {summary.securityObservations.map((o, i) => (
              <li key={i}>
                <span className="mr-2 rounded border border-border px-1.5 py-0.5 text-[11px] text-slate-500">{o.severityHint}</span>
                {o.text}
                {o.line ? <span className="text-slate-600"> · line {o.line}</span> : null}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Limitations">
        <ul className="list-disc space-y-1 pl-5 text-slate-400">
          {summary.limitations.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      </Section>
    </div>
  );
}
