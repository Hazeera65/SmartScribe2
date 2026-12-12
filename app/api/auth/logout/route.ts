import { NextRequest, NextResponse } from "next/server";
import { clearSessionCookie, hashSessionToken, readSessionToken } from "@/lib/auth";
import { deleteSessionRow, isSupabaseConfigured } from "@/lib/supabase";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const token = readSessionToken(req);
  if (token && isSupabaseConfigured()) {
    await deleteSessionRow(hashSessionToken(token)).catch((err) => console.error("[api/auth/logout]", (err as Error).message));
  }
  const res = NextResponse.json({ ok: true });
  res.headers.set("Set-Cookie", clearSessionCookie());
  return res;
}
