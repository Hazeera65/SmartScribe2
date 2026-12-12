import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  generateCorrectionReport,
  NothingToFixError,
} from "@/lib/correction";
import { CorrectionFormatError } from "@/lib/correction/generate";
import { MAX_SOURCE_LENGTH, formatZodError } from "@/lib/api/validation";
import { checkRateLimit, clientKey } from "@/lib/api/rate-limit";
import { apiError, classifyError, contentLengthExceeded, rateLimitHeaders } from "@/lib/api/respond";
import { isSupabaseConfigured, saveCorrectionReport, saveSourceVersions } from "@/lib/supabase";
import { currentUser } from "@/lib/auth";

export const runtime = "nodejs";
// Two full analyses plus one LLM call: needs more headroom than /api/analyze.
export const maxDuration = 120;

// Correction is the most expensive path (two analyses + generation), so it is rate-limited hardest.
const RATE_LIMIT = 3;
const RATE_WINDOW_MS = 60_000;

const correctRequestSchema = z.object({
  sourceCode: z.string().trim().min(1).max(MAX_SOURCE_LENGTH),
});

/**
 * Generates a corrected Solidity file, reanalyzes it through the same pipeline
 * and returns the comparison. Nothing is written to storage and nothing is
 * deployed: the client decides whether to accept the proposal.
 */
export async function POST(req: NextRequest) {
  const limit = await checkRateLimit(`correct:${clientKey(req)}`, RATE_LIMIT, RATE_WINDOW_MS);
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
  const parsed = correctRequestSchema.safeParse(body);
  if (!parsed.success) return apiError("invalid_request", formatZodError(parsed.error), headers);

  try {
    const report = await generateCorrectionReport(parsed.data.sourceCode);

    // Persist before responding so the client gets the database id it needs to
    // record the user's decision later. A failed save is logged and reported as
    // persisted: false; the fix itself is still returned.
    let id = report.id;
    let persisted = false;
    const user = await currentUser(req);
    if (user && isSupabaseConfigured()) {
      try {
        id = await saveCorrectionReport(report, user.id);
        persisted = true;
        if (process.env.SAVE_SOURCE_VERSIONS === "true") {
          await saveSourceVersions(id, [
            { kind: "original", sourceCode: parsed.data.sourceCode },
            { kind: "corrected", sourceCode: report.correctedSource },
          ]);
        }
      } catch (err) {
        console.error("[api/correct] persistence failed:", (err as Error).message);
      }
    }
    return NextResponse.json({ ...report, id, persisted }, { headers });
  } catch (err) {
    if (err instanceof NothingToFixError) {
      return apiError("invalid_request", err.message, headers);
    }
    if (err instanceof CorrectionFormatError) {
      return apiError("provider_failed", `No usable fix was produced. ${err.message}`, headers);
    }
    console.error("[api/correct] failed:", err);
    const { code, message } = classifyError(err);
    return apiError(code, message, headers);
  }
}
