import { NextRequest, NextResponse } from "next/server";
import { dashboardData, isSupabaseConfigured, listCorrectionHistory, listSavedVersions, vulnerabilityStats, vulnerabilityTrend } from "@/lib/supabase";
import { currentUser } from "@/lib/auth";
import { checkRateLimit, clientKey } from "@/lib/api/rate-limit";
import { apiError, classifyError, rateLimitHeaders } from "@/lib/api/respond";

export const runtime = "nodejs";
export const maxDuration = 30;

/**
 * The signed-in user's own figures from the database. Nothing is shared between
 * accounts, and nothing is returned to anonymous visitors.
 */
export async function GET(req: NextRequest) {
  const limit = await checkRateLimit(`dashboard:${clientKey(req)}`, 60, 60_000);
  const headers = rateLimitHeaders(limit);
  if (!limit.allowed) return apiError("rate_limited", "Rate limit exceeded.", headers);

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ configured: false }, { headers });
  }
  const user = await currentUser(req);
  if (!user) return apiError("unauthorized", "Sign in to see your dashboard.", headers);

  try {
    const [data, vulnerabilities, trend, corrections, versions] = await Promise.all([
      dashboardData(user.id),
      vulnerabilityStats(user.id, 500),
      vulnerabilityTrend(user.id, 14),
      listCorrectionHistory(user.id, 10),
      listSavedVersions(user.id),
    ]);
    return NextResponse.json(
      { configured: true, user: { email: user.email }, ...data, vulnerabilities, trend, corrections, versions },
      { headers }
    );
  } catch (err) {
    console.error("[api/dashboard] failed:", (err as Error).message);
    const { code, message } = classifyError(err);
    return apiError(code, message, headers);
  }
}
