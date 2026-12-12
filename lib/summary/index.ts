import { compileToAst, type CompileOptions } from "../ast-parser";
import { extractContractSummary } from "./extract";
import { enhanceNarrative, type NarrativeDeps } from "./narrative";
import type { ContractSummary } from "@/types/summary";

export { extractContractSummary } from "./extract";
export { enhanceNarrative } from "./narrative";

/**
 * Summary for a source string. The structural part always runs; the AI
 * narrative is optional and only attempted when `withAi` is true.
 */
export async function summarizeContract(
  sourceCode: string,
  options: { withAi?: boolean; deps?: NarrativeDeps; compile?: CompileOptions } = {}
): Promise<ContractSummary> {
  const compiled = await compileToAst(sourceCode, options.compile);
  const summary = extractContractSummary(compiled);
  if (!options.withAi || summary.compileError) return summary;
  return enhanceNarrative(summary, options.deps);
}
