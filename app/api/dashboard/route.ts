import { NextRequest, NextResponse } from "next/server";
import { dashboardData, isSupabaseConfigured, listCorrectionHistory, vulnerabilityStats } from "@/lib/supabase";
import { checkRateLimit, clientKey } from "@/lib/api/rate-limit";
import { apiError, classifyError, rateLimitHeaders } from "@/lib/api/respond";

export const runtime = "nodejs";
export const maxDuration = 30;

const RATE_LIMIT = 60;
const RATE_WINDOW_MS = 60_000;

/**
 * Real figures from the database. When Supabase is not configured, the response
 * says so instead of returning zeros that would look like data.
 */
export async function GET(req: NextRequest) {
  const limit = await checkRateLimit(`dashboard:${clientKey(req)}`, RATE_LIMIT, RATE_WINDOW_MS);
  const headers = rateLimitHeaders(limit);
  if (!limit.allowed) return apiError("rate_limited", "Rate limit exceeded.", headers);

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ configured: false }, { headers });
  }
  try {
    const [data, vulnerabilities, corrections] = await Promise.all([
      dashboardData(),
      vulnerabilityStats(500),
      listCorrectionHistory(10),
    ]);
    return NextResponse.json({ configured: true, ...data, vulnerabilities, corrections }, { headers });
  } catch (err) {
    console.error("[api/dashboard] failed:", err);
    const { code, message } = classifyError(err);
    return apiError(code, message, headers);
  }
}
