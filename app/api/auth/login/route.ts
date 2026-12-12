import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyPassword, hashPassword, newSessionToken, hashSessionToken, sessionCookie, SESSION_DAYS } from "@/lib/auth";
import { createSessionRow, findAccountByEmail, isSupabaseConfigured } from "@/lib/supabase";
import { checkRateLimit } from "@/lib/api/rate-limit";
import { readJsonBody, clientAddress } from "@/lib/api/http";
import { apiError, rateLimitHeaders } from "@/lib/api/respond";

export const runtime = "nodejs";

const bodySchema = z.object({ email: z.string().trim().max(254), password: z.string().max(200) });
const WRONG = "Email or password is incorrect.";

export async function POST(req: NextRequest) {
  if (!isSupabaseConfigured()) {
    return apiError("provider_unconfigured", "Accounts need the database. Configure Supabase to enable sign-in.");
  }
  const json = await readJsonBody(req);
  if (!json.ok) return apiError("invalid_request", json.error);
  const parsed = bodySchema.safeParse(json.body);
  if (!parsed.success) return apiError("invalid_request", "Email and password are required.");

  // Limit per client and per account, so guessing one password from many addresses is also slowed.
  const byIp = await checkRateLimit(`login:ip:${clientAddress(req)}`, 20, 15 * 60_000);
  const byEmail = await checkRateLimit(`login:email:${parsed.data.email.toLowerCase()}`, 10, 15 * 60_000);
  const headers = rateLimitHeaders(byEmail.allowed ? byIp : byEmail);
  if (!byIp.allowed || !byEmail.allowed) {
    return apiError("rate_limited", "Too many sign-in attempts. Try again in a few minutes.", headers);
  }

  try {
    const account = await findAccountByEmail(parsed.data.email);
    // Verify even when the account does not exist, so response time does not reveal which emails are registered.
    const ok = account
      ? await verifyPassword(parsed.data.password, account.password_hash)
      : await verifyPassword(parsed.data.password, await hashPassword("dummy-password-for-timing"));
    if (!account || !ok) return apiError("unauthorized", WRONG, headers);


    const token = newSessionToken();
    await createSessionRow(account.id, hashSessionToken(token), new Date(Date.now() + SESSION_DAYS * 86400_000));
    const res = NextResponse.json({ user: { id: account.id, email: account.email } }, { headers });
    res.headers.set("Set-Cookie", sessionCookie(token));
    return res;
  } catch (err) {
    console.error("[api/auth/login] failed:", (err as Error).message);
    return apiError("provider_failed", "Could not sign in right now.", headers);
  }
}
