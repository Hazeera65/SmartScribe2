import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifySiweMessage } from "@/lib/siwe";
import { consumeWalletNonce, createSessionRow, createWalletAccount, findAccountByWallet, isSupabaseConfigured } from "@/lib/supabase";
import { newSessionToken, hashSessionToken, sessionCookie, SESSION_DAYS } from "@/lib/auth";
import { checkRateLimit } from "@/lib/api/rate-limit";
import { readJsonBody, clientAddress } from "@/lib/api/http";
import { apiError, rateLimitHeaders } from "@/lib/api/respond";

export const runtime = "nodejs";

const bodySchema = z.object({ message: z.string().min(1).max(4000), signature: z.string().regex(/^0x[0-9a-fA-F]+$/).max(400) });

/**
 * Step 2 of Sign-In with Ethereum. Checks the signed message, consumes its nonce,
 * then signs the wallet in. A wallet with no account gets one (no email or password).
 */
export async function POST(req: NextRequest) {
  const limit = await checkRateLimit(`siwe-verify:${clientAddress(req)}`, 30, 10 * 60_000);
  const headers = rateLimitHeaders(limit);
  if (!limit.allowed) return apiError("rate_limited", "Too many attempts. Try again shortly.", headers);
  if (!isSupabaseConfigured()) return apiError("provider_unconfigured", "Wallet sign-in needs the database.", headers);

  const json = await readJsonBody(req);
  if (!json.ok) return apiError("invalid_request", json.error, headers);
  const parsed = bodySchema.safeParse(json.body);
  if (!parsed.success) return apiError("invalid_request", "Send the signed message and signature.", headers);

  const checked = await verifySiweMessage(parsed.data.message, parsed.data.signature);
  if (!checked.ok) return apiError("unauthorized", checked.reason, headers);
  if (!(await consumeWalletNonce(checked.nonce, checked.address))) {
    return apiError("unauthorized", "This sign-in request has expired or was already used. Start again.", headers);
  }

  try {
    let account = await findAccountByWallet(checked.address);
    if (!account) {
      const created = await createWalletAccount(checked.address);
      account = created === "exists" ? await findAccountByWallet(checked.address) : created;
    }
    if (!account) return apiError("provider_failed", "Could not open the account for this wallet.", headers);

    const token = newSessionToken();
    await createSessionRow(account.id, hashSessionToken(token), new Date(Date.now() + SESSION_DAYS * 86400_000));
    const res = NextResponse.json({ user: { id: account.id, email: account.email, wallet: checked.address } }, { headers });
    res.headers.set("Set-Cookie", sessionCookie(token));
    return res;
  } catch (err) {
    console.error("[api/auth/siwe/verify] failed:", (err as Error).message);
    return apiError("provider_failed", "Could not sign in with this wallet right now.", headers);
  }
}
