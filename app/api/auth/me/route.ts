import { NextRequest, NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { getAccountById, isSupabaseConfigured } from "@/lib/supabase";

export const runtime = "nodejs";

/** Who is signed in, and the linked wallet if there is one. `accounts` says whether accounts are available at all. */
export async function GET(req: NextRequest) {
  const user = await currentUser(req);
  if (!user) return NextResponse.json({ accounts: isSupabaseConfigured(), user: null });
  const account = await getAccountById(user.id);
  return NextResponse.json({ accounts: true, user: { id: user.id, email: user.email, wallet: account?.wallet_address ?? null } });
}
