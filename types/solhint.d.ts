declare module "solhint/lib/index.js" {
  interface SolhintMessage {
    ruleId: string;
    severity: number;
    message: string;
    line: number;
    column: number;
  }
  interface SolhintReport {
    messages: SolhintMessage[];
  }
  interface SolhintLinter {
    processStr(code: string, config: unknown): SolhintReport;
  }
  const linter: SolhintLinter;
  export default linter;
}
