import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { hashPassword, hashSessionToken, validatePassword } from "@/lib/auth";
import { consumeAuthToken, resetPasswordHash } from "@/lib/supabase";
import { readJsonBody } from "@/lib/api/http";
import { apiError } from "@/lib/api/respond";

export const runtime = "nodejs";

const bodySchema = z.object({ token: z.string().min(20).max(200), password: z.string().max(200) });

/** Sets a new password from a reset link. Every session for the account is ended. */
export async function POST(req: NextRequest) {
  const json = await readJsonBody(req);
  if (!json.ok) return apiError("invalid_request", json.error);
  const parsed = bodySchema.safeParse(json.body);
  if (!parsed.success) return apiError("invalid_request", "The reset request is not valid.");
  const problem = validatePassword(parsed.data.password);
  if (problem) return apiError("invalid_request", problem);

  const userId = await consumeAuthToken("reset_password", hashSessionToken(parsed.data.token));
  if (!userId) return apiError("invalid_request", "This reset link has expired or was already used. Request a new one.");
  await resetPasswordHash(userId, await hashPassword(parsed.data.password));
  return NextResponse.json({ reset: true });
}
