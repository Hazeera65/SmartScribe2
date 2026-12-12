import { NextRequest, NextResponse } from "next/server";
import { hybridAnalyze } from "@/lib/engines";
import { fetchVerifiedContract } from "@/lib/etherscan";
import { isSupabaseConfigured, saveAnalysisReport } from "@/lib/supabase";
import { currentUser } from "@/lib/auth";
import {
  analyzeRequestSchema,
  formatZodError,
  MAX_SOURCE_LENGTH,
} from "@/lib/api/validation";
import { checkRateLimit, clientKey } from "@/lib/api/rate-limit";
import {
  apiError,
  classifyError,
  contentLengthExceeded,
  rateLimitHeaders,
} from "@/lib/api/respond";

export const runtime = "nodejs";
export const maxDuration = 60;

// Analysis is the expensive path (compile + lint + embed + LLM), so it gets
// the tightest budget of the three endpoints.
const RATE_LIMIT = 10;
const RATE_WINDOW_MS = 60_000;
const MAX_BODY_BYTES = MAX_SOURCE_LENGTH + 4_096;

export async function POST(req: NextRequest) {
  const limit = await checkRateLimit(`analyze:${clientKey(req)}`, RATE_LIMIT, RATE_WINDOW_MS);
  const headers = rateLimitHeaders(limit);

  if (!limit.allowed) {
    return apiError(
      "rate_limited",
      `Rate limit exceeded. Retry in ${limit.retryAfterSeconds}s.`,
      headers
    );
  }

  if (contentLengthExceeded(req, MAX_BODY_BYTES)) {
    return apiError("payload_too_large", "Request body exceeds the analysis size limit.", headers);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("invalid_request", "Request body must be valid JSON.", headers);
  }

  const parsed = analyzeRequestSchema.safeParse(body);
  if (!parsed.success) {
    return apiError("invalid_request", formatZodError(parsed.error), headers);
  }

  let sourceCode = parsed.data.sourceCode;
  let files: Record<string, string> | undefined = parsed.data.sources;
  let entryFile: string | undefined = parsed.data.entryFile;

  if (!sourceCode && parsed.data.address) {
    try {
      const fetched = await fetchVerifiedContract(parsed.data.address, parsed.data.chainId ?? 1);
      sourceCode = fetched.sourceCode;
      files = fetched.files;
      entryFile = fetched.entryFile;
    } catch (err) {
      const { code, message } = classifyError(err);
      return apiError(code, message, headers);
    }
  }

  if (!sourceCode) {
    return apiError("invalid_request", "No contract source could be resolved.", headers);
  }

  if (files) {
    const { validateSourceFiles } = await import("@/lib/sources");
    // When no entry file is named, the file whose text equals sourceCode is the entry.
    entryFile = entryFile ?? Object.keys(files).find((k) => files![k] === sourceCode);
    const problem = validateSourceFiles(files);
    if (problem) return apiError("invalid_request", problem, headers);
    if (entryFile && !(entryFile in files)) {
      return apiError("invalid_request", `entryFile "${entryFile}" is not one of the files.`, headers);
    }
  }

  if (sourceCode.length > MAX_SOURCE_LENGTH) {
    return apiError(
      "payload_too_large",
      `Resolved source is ${sourceCode.length} characters, over the ${MAX_SOURCE_LENGTH} limit.`,
      headers
    );
  }

  try {
    // hybridAnalyze degrades to deterministic-only rather than throwing when
    // no AI provider is configured, so a 5xx here means something genuinely broke.
    const result = await hybridAnalyze(sourceCode, { entryFile, files });

    // Saved to the signed-in user's history only. Anonymous analyses are not stored.
    const user = await currentUser(req);
    if (user && isSupabaseConfigured()) saveAnalysisReport(sourceCode, result, user.id).catch((err) => {
      // Saving scan history should never block the actual analysis response.
      console.warn("[api/analyze] failed to persist scan report:", err);
    });

    // The resolved source is returned so the client can request a summary or a
    // secure fix for contracts that were analyzed by address.
    return NextResponse.json({ ...result, sourceCode, sources: files ?? null, entryFile: entryFile ?? null }, { headers });
  } catch (err) {
    console.error("[api/analyze] unexpected failure:", err);
    const { code, message } = classifyError(err);
    return apiError(code, message, headers);
  }
}
