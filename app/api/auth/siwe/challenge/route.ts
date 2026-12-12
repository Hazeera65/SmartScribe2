import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { buildSiweMessage, allowedChainIds, newSiweNonce, NONCE_TTL_MS } from "@/lib/siwe";
import { createWalletNonce, isSupabaseConfigured } from "@/lib/supabase";
import { parseAddress } from "@/lib/chain";
import { checkRateLimit } from "@/lib/api/rate-limit";
import { readJsonBody, clientAddress } from "@/lib/api/http";
import { apiError, rateLimitHeaders } from "@/lib/api/respond";

export const runtime = "nodejs";

const bodySchema = z.object({ address: z.string().max(64), chainId: z.number().int().positive() });

/**
 * Step 1 of Sign-In with Ethereum. Returns the message the wallet must sign. The
 * nonce is stored for this address, expires in five minutes, and works once.
 */
export async function POST(req: NextRequest) {
  const limit = await checkRateLimit(`siwe-challenge:${clientAddress(req)}`, 30, 10 * 60_000);
  const headers = rateLimitHeaders(limit);
  if (!limit.allowed) return apiError("rate_limited", "Too many attempts. Try again shortly.", headers);
  if (!isSupabaseConfigured()) return apiError("provider_unconfigured", "Wallet sign-in needs the database.", headers);

  const json = await readJsonBody(req);
  if (!json.ok) return apiError("invalid_request", json.error, headers);
  const parsed = bodySchema.safeParse(json.body);
  if (!parsed.success) return apiError("invalid_request", "Send a wallet address and chain id.", headers);
  const address = parseAddress(parsed.data.address);
  if (!address) return apiError("invalid_request", "The wallet address is not valid.", headers);
  if (!allowedChainIds().includes(parsed.data.chainId)) {
    return apiError("invalid_request", `Chain ${parsed.data.chainId} is not allowed. Switch your wallet to an allowed network.`, headers);
  }

  const nonce = newSiweNonce();
  const now = Date.now();
  await createWalletNonce(nonce, address, new Date(now + NONCE_TTL_MS));
  return NextResponse.json({ message: buildSiweMessage(address, parsed.data.chainId, nonce, now) }, { headers });
}
