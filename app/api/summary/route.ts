import { NextRequest, NextResponse } from "next/server";
import { summarizeContract } from "@/lib/summary";
import { hasChatProvider } from "@/lib/ai";
import { MAX_SOURCE_LENGTH, formatZodError, summaryRequestSchema } from "@/lib/api/validation";
import { checkRateLimit, clientKey } from "@/lib/api/rate-limit";
import { apiError, classifyError, contentLengthExceeded, rateLimitHeaders } from "@/lib/api/respond";

export const runtime = "nodejs";
export const maxDuration = 60;

const RATE_LIMIT = 10;
const RATE_WINDOW_MS = 60_000;


/**
 * Contract summary and role/permission matrix. Works without any AI key:
 * the structure always comes from the compiled AST, and the AI narrative is
 * added only when a provider is configured and the caller has not opted out.
 */
export async function POST(req: NextRequest) {
  const limit = await checkRateLimit(`summary:${clientKey(req)}`, RATE_LIMIT, RATE_WINDOW_MS);
  const headers = rateLimitHeaders(limit);
  if (!limit.allowed) {
    return apiError("rate_limited", `Rate limit exceeded. Retry in ${limit.retryAfterSeconds}s.`, headers);
  }
  if (contentLengthExceeded(req, MAX_SOURCE_LENGTH + 4_096)) {
    return apiError("payload_too_large", "Request body exceeds the size limit.", headers);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("invalid_request", "Request body must be valid JSON.", headers);
  }
  const parsed = summaryRequestSchema.safeParse(body);
  if (!parsed.success) return apiError("invalid_request", formatZodError(parsed.error), headers);
  if (parsed.data.sources) {
    const { validateSourceFiles } = await import("@/lib/sources");
    const problem = validateSourceFiles(parsed.data.sources);
    if (problem) return apiError("invalid_request", problem, headers);
    if (parsed.data.entryFile && !(parsed.data.entryFile in parsed.data.sources)) {
      return apiError("invalid_request", `entryFile "${parsed.data.entryFile}" is not one of the files.`, headers);
    }
  }

  try {
    const withAi = parsed.data.narrative !== false && hasChatProvider();
    const summary = await summarizeContract(parsed.data.sourceCode, {
      withAi,
      compile: { entryFile: parsed.data.entryFile, files: parsed.data.sources },
    });
    return NextResponse.json(summary, { headers });
  } catch (err) {
    console.error("[api/summary] failed:", err);
    const { code, message } = classifyError(err);
    return apiError(code, message, headers);
  }
}
