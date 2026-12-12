import { NextRequest, NextResponse } from "next/server";
import { currentUser, hashSessionToken, newSessionToken } from "@/lib/auth";
import { createAuthToken, getAccountSecurity, isSupabaseConfigured } from "@/lib/supabase";
import { sendMail, appUrl } from "@/lib/mail";
import { checkRateLimit } from "@/lib/api/rate-limit";
import { apiError, rateLimitHeaders } from "@/lib/api/respond";

export const runtime = "nodejs";

/** Sends a verification link to the signed-in user's address. The link is valid for 24 hours. */
export async function POST(req: NextRequest) {
  const user = await currentUser(req);
  if (!user) return apiError("unauthorized", "Sign in to verify your email.");
  const limit = await checkRateLimit(`verify-request:${user.id}`, 5, 60 * 60_000);
  const headers = rateLimitHeaders(limit);
  if (!limit.allowed) return apiError("rate_limited", "Too many requests. Try again later.", headers);
  if (!isSupabaseConfigured()) return apiError("provider_unconfigured", "Accounts need the database.", headers);

  if (!user.email) return apiError("invalid_request", "This account has no email address. Sign in with email to verify one.", headers);
  const account = await getAccountSecurity(user.id);
  if (account?.email_verified_at) return NextResponse.json({ sent: false, alreadyVerified: true }, { headers });

  const token = newSessionToken();
  await createAuthToken(user.id, "verify_email", hashSessionToken(token), new Date(Date.now() + 24 * 3600_000));
  try {
    await sendMail({
      to: user.email,
      subject: "Verify your SmartScribe email",
      text: `Open this link to verify your email address (valid for 24 hours):\n\n${appUrl()}/account/verify?token=${token}\n\nIf you did not ask for this, ignore this message.`,
    });
  } catch (err) {
    console.error("[verify] email not sent:", (err as Error).message);
    return apiError("provider_unconfigured", (err as Error).message, headers);
  }
  return NextResponse.json({ sent: true }, { headers });
}
