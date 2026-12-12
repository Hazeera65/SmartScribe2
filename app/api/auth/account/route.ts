import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { currentUser, verifyPassword } from "@/lib/auth";
import { deleteAccountRow, getAccountById } from "@/lib/supabase";
import { readJsonBody } from "@/lib/api/http";
import { apiError } from "@/lib/api/respond";

export const runtime = "nodejs";

const bodySchema = z.object({ password: z.string().max(200).optional(), confirm: z.string().max(20).optional() });

/**
 * Deletes the account and everything it owns: saved analyses, corrections,
 * chat conversations, saved versions and sessions. Requires the current password.
 */
export async function DELETE(req: NextRequest) {
  const user = await currentUser(req);
  if (!user) return apiError("unauthorized", "Sign in to delete your account.");
  const json = await readJsonBody(req);
  if (!json.ok) return apiError("invalid_request", json.error);
  const parsed = bodySchema.safeParse(json.body);
  if (!parsed.success) return apiError("invalid_request", "Confirm the deletion.");

  const account = await getAccountById(user.id);
  if (!account) return apiError("unauthorized", "The account no longer exists.");
  if (account.password_hash) {
    if (!parsed.data.password || !(await verifyPassword(parsed.data.password, account.password_hash))) {
      return apiError("unauthorized", "The password is incorrect.");
    }
  } else if (parsed.data.confirm !== "DELETE") {
    // A wallet-only account has no password. Typing DELETE confirms the request instead.
    return apiError("invalid_request", 'Type DELETE to confirm, because this account has no password.');
  }
  await deleteAccountRow(user.id);
  const res = NextResponse.json({ ok: true });
  res.headers.set("Set-Cookie", "sw_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0");
  return res;
}
