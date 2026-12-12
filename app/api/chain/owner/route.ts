import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { currentUser } from "@/lib/auth";
import { getAccountById } from "@/lib/supabase";
import { allowedChainIds } from "@/lib/siwe";
import { parseAddress, readOwner, rpcUrlFor } from "@/lib/chain";
import { checkRateLimit } from "@/lib/api/rate-limit";
import { readJsonBody, clientAddress } from "@/lib/api/http";
import { apiError, rateLimitHeaders } from "@/lib/api/respond";

export const runtime = "nodejs";
export const maxDuration = 30;

const bodySchema = z.object({ contract: z.string().max(64), chainId: z.number().int().positive() });

/**
 * Reads owner() from a deployed contract (read-only). If the caller is signed in
 * with a linked wallet, also says whether that wallet is the owner.
 */
export async function POST(req: NextRequest) {
  const limit = await checkRateLimit(`chain-owner:${clientAddress(req)}`, 30, 10 * 60_000);
  const headers = rateLimitHeaders(limit);
  if (!limit.allowed) return apiError("rate_limited", "Too many requests. Try again shortly.", headers);

  const json = await readJsonBody(req);
  if (!json.ok) return apiError("invalid_request", json.error, headers);
  const parsed = bodySchema.safeParse(json.body);
  if (!parsed.success) return apiError("invalid_request", "Send a contract address and chain id.", headers);
  const contract = parseAddress(parsed.data.contract);
  if (!contract) return apiError("invalid_request", "The contract address is not valid.", headers);
  if (!allowedChainIds().includes(parsed.data.chainId)) {
    return apiError("invalid_request", `Chain ${parsed.data.chainId} is not allowed on this site.`, headers);
  }
  const rpc = rpcUrlFor(parsed.data.chainId);
  if (!rpc) {
    return apiError("provider_unconfigured", `No RPC endpoint is configured for chain ${parsed.data.chainId}. Set RPC_URL_${parsed.data.chainId}.`, headers);
  }

  const result = await readOwner(contract, parsed.data.chainId, rpc);
  let signedInWalletIsOwner: boolean | null = null;
  const user = await currentUser(req);
  if (user && result.owner) {
    const account = await getAccountById(user.id);
    if (account?.wallet_address) signedInWalletIsOwner = account.wallet_address.toLowerCase() === result.owner.toLowerCase();
  }
  return NextResponse.json({ chainId: parsed.data.chainId, contract, owner: result.owner, reason: result.reason ?? null, signedInWalletIsOwner }, { headers });
}
