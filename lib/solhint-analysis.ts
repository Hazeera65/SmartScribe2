import type { SolhintIssue } from "@/types/analysis";

const SOLHINT_CONFIG = {
  extends: ["solhint:recommended"],
  rules: {
    "compiler-version": ["error", "^0.8.0"],
    "func-visibility": ["warn", { ignoreConstructors: true }],
    "reentrancy": "error",
    "avoid-low-level-calls": "warn",
    "avoid-tx-origin": "error",
    "not-rely-on-time": "warn",
    "state-visibility": "warn",
    "check-send-result": "error",
  },
};

/**
 * Runs Solhint's programmatic linter against raw Solidity source and
 * normalizes its report into SolhintIssue[]. This is the deterministic
 * layer of the hybrid pipeline — it never calls out to any AI provider,
 * so it's also the fallback when Gemini/Supabase are unavailable.
 */
export async function runSolhint(sourceCode: string): Promise<SolhintIssue[]> {
  const { default: linter } = await import("solhint/lib/index.js");

  const report = linter.processStr(sourceCode, SOLHINT_CONFIG);

  return (report.messages ?? []).map((msg: any) => ({
    ruleId: msg.ruleId ?? "unknown",
    severity: msg.severity ?? 1,
    message: msg.message,
    line: msg.line ?? 0,
    column: msg.column ?? 0,
  }));
}
