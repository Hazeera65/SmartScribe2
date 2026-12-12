import { randomUUID } from "node:crypto";
import { hybridAnalyze } from "../engines";
import { generateSecureFix, type SecureFixProposal, type GenerateDeps } from "./generate";
import { checkPreservation, type PreservationReport } from "./preserve";
import { compareAnalyses, type ComparisonReport } from "./compare";
import { hashSourceCode } from "../supabase";
import type { AnalysisResult } from "@/types/analysis";

/**
 * Secure-fix pipeline. The stages run in this order and every stage is real:
 *
 *   1. hybridAnalyze(original)           the normal security pipeline
 *   2. generateSecureFix(...)            LLM proposes a complete corrected file
 *   3. checkPreservation(original, fix)  recompiles both, compares public surface and storage
 *   4. hybridAnalyze(corrected)          THE SAME pipeline, not a simplified check
 *   5. compareAnalyses(before, after)    statuses come from analysis results only
 *
 * The original source is never modified here. Applying the fix is a separate
 * user action in the UI.
 */

export const CORRECTION_DISCLAIMER =
  "AI-generated corrections are suggestions, not a guarantee of security. Review, test and independently audit the corrected contract before deployment.";

export interface CorrectionReport {
  id: string;
  /** True when the run is stored in the database, so a decision can be recorded. */
  persisted?: boolean;
  createdAt: string;
  originalSourceHash: string;
  correctedSourceHash: string;
  correctedSource: string;
  originalAnalysis: AnalysisResult;
  correctedAnalysis: AnalysisResult;
  proposal: Omit<SecureFixProposal, "correctedSource">;
  provider: { id: string; model: string };
  preservation: PreservationReport;
  comparison: ComparisonReport;
  warnings: string[];
  disclaimer: string;
}

export class NothingToFixError extends Error {
  constructor() {
    super("The analysis found no vulnerabilities, so there is nothing to correct.");
    this.name = "NothingToFixError";
  }
}

export interface CorrectionDeps extends GenerateDeps {
  analyze?: (sourceCode: string) => Promise<AnalysisResult>;
}

export async function generateCorrectionReport(sourceCode: string, deps: CorrectionDeps = {}): Promise<CorrectionReport> {
  const analyze = deps.analyze ?? hybridAnalyze;

  const originalAnalysis = await analyze(sourceCode);
  if (originalAnalysis.findings.length === 0) throw new NothingToFixError();

  const { proposal, providerId, model } = await generateSecureFix(sourceCode, originalAnalysis, deps);
  const { correctedSource, ...rest } = proposal;

  const preservation = await checkPreservation(sourceCode, correctedSource, proposal.interfaceChanges);
  const correctedAnalysis = await analyze(correctedSource);
  const comparison = compareAnalyses(originalAnalysis, correctedAnalysis);

  const warnings: string[] = [];
  if (!preservation.checked) {
    warnings.push("The original or corrected source did not compile, so interface and storage preservation could not be checked.");
  }
  if (preservation.requiresReview) {
    warnings.push(
      "The proposal changes the public interface or storage layout without declaring it. Review every breaking change before using this code."
    );
  }
  if (comparison.counts.newlyIntroduced > 0) {
    warnings.push(`The corrected code introduces ${comparison.counts.newlyIntroduced} new deterministic finding(s).`);
  }
  if (comparison.counts.inconclusive > 0) {
    warnings.push(`${comparison.counts.inconclusive} status(es) are inconclusive and cannot be confirmed by the analysis.`);
  }
  if (comparison.correctedAnalysisNote) warnings.push(comparison.correctedAnalysisNote);

  return {
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    originalSourceHash: hashSourceCode(sourceCode),
    correctedSourceHash: hashSourceCode(correctedSource),
    correctedSource,
    originalAnalysis,
    correctedAnalysis,
    proposal: rest,
    provider: { id: providerId, model },
    preservation,
    comparison,
    warnings,
    disclaimer: CORRECTION_DISCLAIMER,
  };
}
