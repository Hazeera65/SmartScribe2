import { NextRequest, NextResponse } from "next/server";
import { isSupabaseConfigured, listCorrectionHistory } from "@/lib/supabase";
import { checkRateLimit, clientKey } from "@/lib/api/rate-limit";
import { apiError, classifyError, rateLimitHeaders } from "@/lib/api/respond";

export const runtime = "nodejs";
export const maxDuration = 30;

/** Recent correction runs with the user's decision and each proposed modification. */
export async function GET(req: NextRequest) {
  const limit = await checkRateLimit(`corrections:${clientKey(req)}`, 60, 60_000);
  const headers = rateLimitHeaders(limit);
  if (!limit.allowed) return apiError("rate_limited", "Rate limit exceeded.", headers);
  if (!isSupabaseConfigured()) return NextResponse.json({ configured: false }, { headers });
  try {
    return NextResponse.json({ configured: true, runs: await listCorrectionHistory(20) }, { headers });
  } catch (err) {
    console.error("[api/corrections] failed:", (err as Error).message);
    const { code, message } = classifyError(err);
    return apiError(code, message, headers);
  }
}
