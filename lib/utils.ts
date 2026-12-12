import type { Severity } from "@/types/analysis";

export function cx(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(" ");
}

export const SEVERITY_STYLES: Record<Severity, { label: string; className: string }> = {
  critical: { label: "Critical", className: "bg-danger/15 text-danger border-danger/30" },
  high: { label: "High", className: "bg-danger/10 text-danger border-danger/20" },
  medium: { label: "Medium", className: "bg-warn/15 text-warn border-warn/30" },
  low: { label: "Low", className: "bg-accent/10 text-accent border-accent/20" },
  informational: { label: "Info", className: "bg-slate-500/10 text-slate-300 border-slate-500/20" },
  gas: { label: "Gas", className: "bg-ok/10 text-ok border-ok/20" },
};
