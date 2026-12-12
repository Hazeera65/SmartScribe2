import type { CompileOptions } from "./ast-parser";
import type {
  AnalysisResult,
  AstSummary,
  GasOptimizationTip,
  VulnerabilityFinding,
} from "@/types/analysis";
import { runSolhint } from "./solhint-analysis";
import { compileToAst, summarizeAst } from "./ast-parser";
import { runDetectors } from "./detectors";
import { retrieveSimilarVulnerabilities } from "./rag";
import { generateReasoning } from "./ai";
import { ANALYSIS_SYSTEM_PROMPT, buildAnalysisPrompt } from "./prompts";
import { extractJSON } from "./json-utils";
import { aggregateRisk, sanitizeSeverity, severityForSolhintRule } from "./severity";

const EMPTY_AST: AstSummary = {
  contractName: null,
  solidityVersion: null,
  functions: [],
  stateVariables: [],
  modifiers: [],
  inherits: [],
  usesExternalCalls: false,
  usesDelegateCall: false,
};

function sanitizeFindings(raw: unknown, source: VulnerabilityFinding["source"]): VulnerabilityFinding[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((f) => f && typeof f === "object" && typeof f.title === "string")
    .map((f: any, i: number) => ({
      id: typeof f.id === "string" && f.id ? f.id : `finding-${i}`,
      title: f.title,
      severity: sanitizeSeverity(f.severity),
      swcId: typeof f.swcId === "string" ? f.swcId : undefined,
      line: typeof f.line === "number" && Number.isFinite(f.line) ? f.line : undefined,
      evidence: typeof f.evidence === "string" ? f.evidence : "",
      explanation: typeof f.explanation === "string" ? f.explanation : "",
      risk: typeof f.risk === "string" ? f.risk : "",
      recommendedFix: typeof f.recommendedFix === "string" ? f.recommendedFix : "",
      source,
    }));
}

function sanitizeGasTips(raw: unknown): GasOptimizationTip[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((t) => t && typeof t === "object" && typeof t.title === "string")
    .map((t: any) => ({
      title: t.title,
      line: typeof t.line === "number" && Number.isFinite(t.line) ? t.line : undefined,
      explanation: typeof t.explanation === "string" ? t.explanation : "",
      estimatedSavings:
        typeof t.estimatedSavings === "string" || t.estimatedSavings === null
          ? t.estimatedSavings
          : null,
      confidence:
        t.confidence === "high" || t.confidence === "medium" || t.confidence === "low"
          ? t.confidence
          : "low",
      evidence:
        t.evidence === "heuristic" || t.evidence === "compiler" || t.evidence === "benchmark"
          ? t.evidence
          : "heuristic",
    }));
}

/**
 * Merges deterministic detector findings with the model's findings.
 *
 * Detector findings are authoritative and always survive: each was proven
 * against the compiled AST, so if the model restates one we keep the
 * detector's line/severity and adopt the model's richer prose. The dedupe key
 * is (SWC id + line), which is what "the same bug" means here — the model
 * routinely re-words a title for an issue the detector already pinned.
 */
export function mergeFindings(
  detectorFindings: VulnerabilityFinding[],
  aiFindings: VulnerabilityFinding[]
): VulnerabilityFinding[] {
  const keyOf = (f: VulnerabilityFinding) =>
    `${(f.swcId ?? "").toUpperCase()}::${f.line ?? "?"}`;

  const merged: VulnerabilityFinding[] = [];
  const claimed = new Map<string, number>();

  for (const finding of detectorFindings) {
    claimed.set(keyOf(finding), merged.length);
    merged.push({ ...finding, source: "hybrid" });
  }

  for (const finding of aiFindings) {
    const idx = claimed.get(keyOf(finding));
    if (idx !== undefined) {
      const base = merged[idx];
      // Keep the detector's proven line/severity/evidence; take the model's
      // explanation only where it's actually more substantial.
      merged[idx] = {
        ...base,
        explanation:
          finding.explanation.length > base.explanation.length ? finding.explanation : base.explanation,
        recommendedFix:
          finding.recommendedFix.length > base.recommendedFix.length
            ? finding.recommendedFix
            : base.recommendedFix,
        risk: finding.risk.length > base.risk.length ? finding.risk : base.risk,
      };
      continue;
    }
    merged.push(finding);
  }

  const rank: Record<string, number> = {
    critical: 5,
    high: 4,
    medium: 3,
    low: 2,
    informational: 1,
    gas: 0,
  };
  return merged.sort(
    (a, b) => (rank[b.severity] ?? 0) - (rank[a.severity] ?? 0) || (a.line ?? 0) - (b.line ?? 0)
  );
}

/**
 * The full pipeline: Solhint + solc-js AST + AST detectors + pgvector RAG all
 * feed one Gemini reasoning call, and the model's output is merged back over
 * the deterministic findings so a hallucinated omission can't erase a proven
 * bug. This is SmartScribe's primary mode and the "hybrid" arm of the
 * evaluation in scripts/evaluate.ts.
 */
export async function hybridAnalyze(
  sourceCode: string,
  options: CompileOptions = {}
): Promise<AnalysisResult> {
  const startedAt = Date.now();

  const compiled = await compileToAst(sourceCode, options);
  const astSummary = summarizeAst(compiled);
  const detectorFindings = runDetectors(compiled);

  let solhintStatus: "ok" | "failed" = "ok";
  const [solhintIssues, retrievedContext] = await Promise.all([
    runSolhint(sourceCode).catch((err) => {
      console.error("[engines] solhint failed:", (err as Error).message);
      solhintStatus = "failed";
      return [];
    }),
    retrieveSimilarVulnerabilities(sourceCode),
  ]);

  const prompt = buildAnalysisPrompt({
    sourceCode,
    solhintIssues,
    detectorFindings,
    astSummary,
    retrievedContext,
  });

  let aiFindings: VulnerabilityFinding[] = [];
  let gasOptimizations: GasOptimizationTip[] = [];
  let summary = "";
  let modelRisk: unknown;
  let contractName: string | null = astSummary.contractName;
  let aiAvailable = true;
  let aiProvider: string | null = null;
  let aiModel: string | null = null;
  let fellBackFrom: string[] = [];

  try {
    const completion = await generateReasoning(prompt, ANALYSIS_SYSTEM_PROMPT);
    const parsed = extractJSON<any>(completion.text);

    aiProvider = completion.providerId;
    aiModel = completion.model;
    fellBackFrom = completion.fallbacksFrom;

    aiFindings = sanitizeFindings(parsed.findings, "ai");
    gasOptimizations = sanitizeGasTips(parsed.gasOptimizations);
    summary = typeof parsed.summary === "string" ? parsed.summary : "";
    modelRisk = parsed.overallRisk;
    if (typeof parsed.contractName === "string") contractName = parsed.contractName;
  } catch (err) {
    // The deterministic layer still has real results; degrade to those rather
    // than failing the whole analysis because every provider was down or unkeyed.
    aiAvailable = false;
    console.error("[engines] AI reasoning unavailable:", (err as Error).message);
    summary =
      `AI reasoning was unavailable (${(err as Error).message}). ` +
      `Showing ${detectorFindings.length} finding(s) from deterministic AST detectors and Solhint only.`;
  }

  const findings = mergeFindings(detectorFindings, aiFindings);

  return {
    contractName,
    findings,
    gasOptimizations,
    overallRisk: aiAvailable
      ? sanitizeSeverity(modelRisk, aggregateRisk(findings))
      : aggregateRisk(findings),
    summary,
    staticAnalysis: solhintIssues,
    astSummary,
    retrievedContext,
    meta: {
      analyzedAt: new Date().toISOString(),
      engine: "hybrid",
      solhintStatus,
      providersUsed: [
        "solhint",
        "solc-js",
        "ast-detectors",
        ...(retrievedContext.length > 0 ? ["supabase-pgvector"] : []),
        ...(aiProvider ? [aiProvider] : []),
      ],
      aiProvider: aiProvider ?? undefined,
      aiModel: aiModel ?? undefined,
      // Non-empty when an earlier provider failed and the waterfall moved on.
      // Worth surfacing: a silent fallback changes which model produced the
      // reasoning, and that shouldn't be invisible in a security report.
      aiFallbackFrom: fellBackFrom.length > 0 ? fellBackFrom : undefined,
      durationMs: Date.now() - startedAt,
    },
  };
}

/**
 * Evaluation baseline: the model reads the raw contract with no Solhint
 * report, no detector findings, no AST, and no retrieved precedents.
 *
 * Named "llm-only" because it runs whichever provider the waterfall picks, not
 * necessarily Gemini — the point of the arm is "unaided model", not a
 * particular vendor. `geminiOnlyAnalyze` remains as an alias so existing
 * callers and write-ups don't break.
 */
export async function llmOnlyAnalyze(sourceCode: string): Promise<AnalysisResult> {
  const startedAt = Date.now();

  const prompt = buildAnalysisPrompt({
    sourceCode,
    solhintIssues: [],
    detectorFindings: [],
    astSummary: EMPTY_AST,
    retrievedContext: [],
  });

  const completion = await generateReasoning(prompt, ANALYSIS_SYSTEM_PROMPT);
  const parsed = extractJSON<any>(completion.text);
  const findings = sanitizeFindings(parsed.findings, "ai");

  return {
    contractName: typeof parsed.contractName === "string" ? parsed.contractName : null,
    findings,
    gasOptimizations: sanitizeGasTips(parsed.gasOptimizations),
    overallRisk: sanitizeSeverity(parsed.overallRisk, aggregateRisk(findings)),
    summary: typeof parsed.summary === "string" ? parsed.summary : "",
    staticAnalysis: [],
    astSummary: EMPTY_AST,
    retrievedContext: [],
    meta: {
      analyzedAt: new Date().toISOString(),
      engine: "llm-only",
      providersUsed: [completion.providerId],
      aiProvider: completion.providerId,
      aiModel: completion.model,
      aiFallbackFrom: completion.fallbacksFrom.length > 0 ? completion.fallbacksFrom : undefined,
      durationMs: Date.now() - startedAt,
    },
  };
}

/** @deprecated Use `llmOnlyAnalyze` — the arm is provider-agnostic now. */
export const geminiOnlyAnalyze = llmOnlyAnalyze;

/**
 * Evaluation baseline: Solhint alone, no AI, no detectors. This is what a
 * developer gets from a conventional Solidity linter — the comparison point
 * the whole project exists to beat.
 */
export async function solhintOnlyAnalyze(sourceCode: string): Promise<AnalysisResult> {
  const startedAt = Date.now();
  const solhintIssues = await runSolhint(sourceCode);

  const findings: VulnerabilityFinding[] = solhintIssues.map((issue, i) => ({
    id: `solhint-${i}-${issue.ruleId}`,
    title: issue.ruleId,
    severity: severityForSolhintRule(issue.ruleId, issue.severity),
    line: issue.line,
    evidence: `line ${issue.line}: ${issue.message}`,
    explanation: issue.message,
    risk: "Not assessed — Solhint reports the pattern, not its exploit impact.",
    recommendedFix: "Review the flagged line against the Solhint rule documentation.",
    source: "solhint",
  }));

  return {
    contractName: null,
    findings,
    gasOptimizations: [],
    overallRisk: aggregateRisk(findings),
    summary: `Solhint reported ${findings.length} issue(s). This baseline has no AI reasoning layer.`,
    staticAnalysis: solhintIssues,
    astSummary: EMPTY_AST,
    retrievedContext: [],
    meta: {
      analyzedAt: new Date().toISOString(),
      engine: "solhint-only",
      providersUsed: ["solhint"],
      durationMs: Date.now() - startedAt,
    },
  };
}

/**
 * Evaluation baseline: the whole deterministic layer (Solhint + AST
 * detectors) with no AI at all. This isolates how much the LLM actually adds
 * on top of static analysis — without it, a hybrid-vs-Solhint win can't be
 * attributed between the detectors and the model.
 */
export async function staticOnlyAnalyze(
  sourceCode: string,
  options: CompileOptions = {}
): Promise<AnalysisResult> {
  const startedAt = Date.now();

  const compiled = await compileToAst(sourceCode, options);
  const astSummary = summarizeAst(compiled);
  const detectorFindings = runDetectors(compiled);
  let staticSolhintStatus: "ok" | "failed" = "ok";
  const solhintIssues = await runSolhint(sourceCode).catch(() => {
    staticSolhintStatus = "failed";
    return [];
  });

  return {
    contractName: astSummary.contractName,
    findings: detectorFindings,
    gasOptimizations: [],
    overallRisk: aggregateRisk(detectorFindings),
    summary:
      `Deterministic analysis only: ${detectorFindings.length} AST detector finding(s) and ` +
      `${solhintIssues.length} Solhint issue(s). No AI reasoning was used.`,
    staticAnalysis: solhintIssues,
    astSummary,
    retrievedContext: [],
    meta: {
      analyzedAt: new Date().toISOString(),
      engine: "static-only",
      solhintStatus: staticSolhintStatus,
      providersUsed: ["solhint", "solc-js", "ast-detectors"],
      durationMs: Date.now() - startedAt,
    },
  };
}
