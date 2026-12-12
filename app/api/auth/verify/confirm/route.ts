import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { hashSessionToken } from "@/lib/auth";
import { consumeAuthToken, markEmailVerified } from "@/lib/supabase";
import { readJsonBody } from "@/lib/api/http";
import { apiError } from "@/lib/api/respond";

export const runtime = "nodejs";

const bodySchema = z.object({ token: z.string().min(20).max(200) });

export async function POST(req: NextRequest) {
  const json = await readJsonBody(req);
  if (!json.ok) return apiError("invalid_request", json.error);
  const parsed = bodySchema.safeParse(json.body);
  if (!parsed.success) return apiError("invalid_request", "The link is not valid.");
  const userId = await consumeAuthToken("verify_email", hashSessionToken(parsed.data.token));
  if (!userId) return apiError("invalid_request", "This link has expired or was already used.");
  await markEmailVerified(userId);
  return NextResponse.json({ verified: true });
}
