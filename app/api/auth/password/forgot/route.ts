import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { hashSessionToken, newSessionToken, validateEmail } from "@/lib/auth";
import { createAuthToken, findAccountByEmailAddress, isSupabaseConfigured } from "@/lib/supabase";
import { sendMail, appUrl } from "@/lib/mail";
import { checkRateLimit } from "@/lib/api/rate-limit";
import { readJsonBody, clientAddress } from "@/lib/api/http";
import { apiError, rateLimitHeaders } from "@/lib/api/respond";

export const runtime = "nodejs";

const bodySchema = z.object({ email: z.string().trim().max(254) });
const SAME_RESPONSE = "If an account exists for that address, a reset link has been sent.";

/**
 * Always answers the same way, so the response does not reveal which addresses have
 * accounts. The link is valid for one hour and can be used once.
 */
export async function POST(req: NextRequest) {
  const byIp = await checkRateLimit(`forgot:ip:${clientAddress(req)}`, 10, 60 * 60_000);
  const headers = rateLimitHeaders(byIp);
  if (!byIp.allowed) return apiError("rate_limited", "Too many requests. Try again later.", headers);
  if (!isSupabaseConfigured()) return apiError("provider_unconfigured", "Accounts need the database.", headers);

  const json = await readJsonBody(req);
  if (!json.ok) return apiError("invalid_request", json.error, headers);
  const parsed = bodySchema.safeParse(json.body);
  if (!parsed.success || validateEmail(parsed.data.email)) return NextResponse.json({ message: SAME_RESPONSE }, { headers });

  const byEmail = await checkRateLimit(`forgot:email:${parsed.data.email.toLowerCase()}`, 5, 60 * 60_000);
  if (!byEmail.allowed) return NextResponse.json({ message: SAME_RESPONSE }, { headers });

  const account = await findAccountByEmailAddress(parsed.data.email);
  if (account) {
    const token = newSessionToken();
    await createAuthToken(account.id, "reset_password", hashSessionToken(token), new Date(Date.now() + 3600_000));
    try {
      await sendMail({
        to: account.email,
        subject: "Reset your SmartScribe password",
        text: `Open this link to choose a new password (valid for one hour, one use):\n\n${appUrl()}/account/reset?token=${token}\n\nIf you did not ask for this, ignore this message. Your password stays the same.`,
      });
    } catch (err) {
      console.error("[forgot] email not sent:", (err as Error).message);
    }
  }
  return NextResponse.json({ message: SAME_RESPONSE }, { headers });
}
