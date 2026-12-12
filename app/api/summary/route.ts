import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { summarizeContract } from "@/lib/summary";
import { hasChatProvider } from "@/lib/ai";
import { MAX_SOURCE_LENGTH, formatZodError } from "@/lib/api/validation";
import { checkRateLimit, clientKey } from "@/lib/api/rate-limit";
import { apiError, classifyError, contentLengthExceeded, rateLimitHeaders } from "@/lib/api/respond";

export const runtime = "nodejs";
export const maxDuration = 60;

const RATE_LIMIT = 10;
const RATE_WINDOW_MS = 60_000;

const summaryRequestSchema = z.object({
  sourceCode: z.string().trim().min(1).max(MAX_SOURCE_LENGTH),
  /** Set false to skip the AI narrative and get only the deterministic summary. */
  narrative: z.boolean().optional(),
});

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

  try {
    const withAi = parsed.data.narrative !== false && hasChatProvider();
    const summary = await summarizeContract(parsed.data.sourceCode, { withAi });
    return NextResponse.json(summary, { headers });
  } catch (err) {
    console.error("[api/summary] failed:", err);
    const { code, message } = classifyError(err);
    return apiError(code, message, headers);
  }
}
