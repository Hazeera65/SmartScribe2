import type { Severity, VulnerabilityFinding } from "@/types/analysis";

const SEVERITY_RANK: Record<Severity, number> = {
  critical: 5,
  high: 4,
  medium: 3,
  low: 2,
  informational: 1,
  gas: 0,
};

const VALID_SEVERITIES = new Set(Object.keys(SEVERITY_RANK));

export function sanitizeSeverity(value: unknown, fallback: Severity = "informational"): Severity {
  if (typeof value === "string" && VALID_SEVERITIES.has(value)) {
    return value as Severity;
  }
  return fallback;
}

/** Highest-severity finding wins for the report-level `overallRisk`. */
export function aggregateRisk(findings: Pick<VulnerabilityFinding, "severity">[]): Severity {
  if (findings.length === 0) return "informational";
  return findings.reduce<Severity>((worst, f) => {
    return SEVERITY_RANK[f.severity] > SEVERITY_RANK[worst] ? f.severity : worst;
  }, "informational");
}

/** Solhint rules that indicate an actual security issue rather than a style nit. */
const SECURITY_RULE_SEVERITY: Record<string, Severity> = {
  reentrancy: "high",
  "avoid-tx-origin": "high",
  "avoid-low-level-calls": "medium",
  "check-send-result": "medium",
  "not-rely-on-time": "low",
  "state-visibility": "low",
  "func-visibility": "low",
  "compiler-version": "informational",
};

export function severityForSolhintRule(ruleId: string, rawSeverity: number): Severity {
  if (SECURITY_RULE_SEVERITY[ruleId]) return SECURITY_RULE_SEVERITY[ruleId];
  return rawSeverity === 2 ? "medium" : "informational";
}
