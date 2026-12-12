import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifySiweMessage } from "@/lib/siwe";
import { consumeWalletNonce, linkWalletToAccount } from "@/lib/supabase";
import { currentUser } from "@/lib/auth";
import { readJsonBody } from "@/lib/api/http";
import { apiError } from "@/lib/api/respond";

export const runtime = "nodejs";

const bodySchema = z.object({ message: z.string().min(1).max(4000), signature: z.string().regex(/^0x[0-9a-fA-F]+$/).max(400) });

/** Links a wallet to the signed-in account. Proves control of the wallet with the same signed message. */
export async function POST(req: NextRequest) {
  const user = await currentUser(req);
  if (!user) return apiError("unauthorized", "Sign in before linking a wallet.");
  const json = await readJsonBody(req);
  if (!json.ok) return apiError("invalid_request", json.error);
  const parsed = bodySchema.safeParse(json.body);
  if (!parsed.success) return apiError("invalid_request", "Send the signed message and signature.");

  const checked = await verifySiweMessage(parsed.data.message, parsed.data.signature);
  if (!checked.ok) return apiError("unauthorized", checked.reason);
  if (!(await consumeWalletNonce(checked.nonce, checked.address))) {
    return apiError("unauthorized", "This request has expired or was already used. Start again.");
  }
  const result = await linkWalletToAccount(user.id, checked.address);
  if (result === "in-use") return apiError("invalid_request", "This wallet is already linked to another account.");
  return NextResponse.json({ linked: true, wallet: checked.address });
}
