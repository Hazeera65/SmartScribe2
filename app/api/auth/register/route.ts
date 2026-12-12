import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { hashPassword, newSessionToken, hashSessionToken, sessionCookie, SESSION_DAYS, validateEmail, validatePassword } from "@/lib/auth";
import { createAccount, createSessionRow, isSupabaseConfigured } from "@/lib/supabase";
import { checkRateLimit } from "@/lib/api/rate-limit";
import { readJsonBody, clientAddress } from "@/lib/api/http";
import { apiError, rateLimitHeaders } from "@/lib/api/respond";

export const runtime = "nodejs";

const bodySchema = z.object({ email: z.string().trim().max(254), password: z.string().max(200) });

export async function POST(req: NextRequest) {
  const limit = await checkRateLimit(`register:${clientAddress(req)}`, 5, 60 * 60_000);
  const headers = rateLimitHeaders(limit);
  if (!limit.allowed) return apiError("rate_limited", "Too many sign-up attempts. Try again later.", headers);
  if (!isSupabaseConfigured()) {
    return apiError("provider_unconfigured", "Accounts need the database. Configure Supabase to enable sign-up.", headers);
  }

  const json = await readJsonBody(req);
  if (!json.ok) return apiError("invalid_request", json.error, headers);
  const parsed = bodySchema.safeParse(json.body);
  if (!parsed.success) return apiError("invalid_request", "Email and password are required.", headers);

  const emailProblem = validateEmail(parsed.data.email);
  if (emailProblem) return apiError("invalid_request", emailProblem, headers);
  const passwordProblem = validatePassword(parsed.data.password);
  if (passwordProblem) return apiError("invalid_request", passwordProblem, headers);

  try {
    const account = await createAccount(parsed.data.email, await hashPassword(parsed.data.password));
    if (account === "exists") {
      return apiError("invalid_request", "An account with this email may already exist. Try signing in.", headers);
    }
    const token = newSessionToken();
    await createSessionRow(account.id, hashSessionToken(token), new Date(Date.now() + SESSION_DAYS * 86400_000));
    const res = NextResponse.json({ user: { id: account.id, email: account.email } }, { headers });
    res.headers.set("Set-Cookie", sessionCookie(token));
    return res;
  } catch (err) {
    console.error("[api/auth/register] failed:", (err as Error).message);
    return apiError("provider_failed", "Could not create the account.", headers);
  }
}
