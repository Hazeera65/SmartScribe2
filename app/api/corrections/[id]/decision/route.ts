import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isSupabaseConfigured, recordCorrectionDecision } from "@/lib/supabase";
import { currentUser } from "@/lib/auth";
import { checkRateLimit, clientKey } from "@/lib/api/rate-limit";
import { apiError, classifyError, rateLimitHeaders } from "@/lib/api/respond";
import { formatZodError } from "@/lib/api/validation";

export const runtime = "nodejs";
export const maxDuration = 30;

const decisionSchema = z.object({ decision: z.enum(["accepted", "rejected"]) });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Records whether the user accepted or rejected a proposed correction. */
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const limit = await checkRateLimit(`decision:${clientKey(req)}`, 60, 60_000);
  const headers = rateLimitHeaders(limit);
  if (!limit.allowed) return apiError("rate_limited", "Rate limit exceeded.", headers);

  const { id } = await context.params;
  if (!UUID.test(id)) return apiError("invalid_request", "The correction id is not valid.", headers);
  if (!isSupabaseConfigured()) return apiError("provider_unconfigured", "Persistence is not configured.", headers);
  const user = await currentUser(req);
  if (!user) return apiError("unauthorized", "Sign in to record a decision.", headers);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("invalid_request", "Request body must be valid JSON.", headers);
  }
  const parsed = decisionSchema.safeParse(body);
  if (!parsed.success) return apiError("invalid_request", formatZodError(parsed.error), headers);

  try {
    await recordCorrectionDecision(id, parsed.data.decision, user.id);
    return NextResponse.json({ ok: true, decision: parsed.data.decision }, { headers });
  } catch (err) {
    console.error("[api/corrections/decision] failed:", (err as Error).message);
    const { code, message } = classifyError(err);
    return apiError(code === "provider_failed" ? "invalid_request" : code, message, headers);
  }
}
