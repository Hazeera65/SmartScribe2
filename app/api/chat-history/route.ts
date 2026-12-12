import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { currentUser } from "@/lib/auth";
import { clearChatConversation, getChatConversation, saveChatConversation, CHAT_CAP } from "@/lib/supabase";
import { readJsonBody } from "@/lib/api/http";
import { apiError } from "@/lib/api/respond";

export const runtime = "nodejs";

const CONTRACT_HASH = /^[0-9a-f]{8}-[0-9a-z]{1,12}$/;
const messageSchema = z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(20_000) });
const putSchema = z.object({
  contractHash: z.string().regex(CONTRACT_HASH),
  messages: z.array(messageSchema).max(CHAT_CAP * 2),
});

function hashParam(req: NextRequest): string | null {
  const h = req.nextUrl.searchParams.get("contractHash") ?? "";
  return CONTRACT_HASH.test(h) ? h : null;
}

/** The signed-in user's conversation for one contract. */
export async function GET(req: NextRequest) {
  const user = await currentUser(req);
  if (!user) return apiError("unauthorized", "Sign in to use synced chat history.");
  const hash = hashParam(req);
  if (!hash) return apiError("invalid_request", "contractHash is missing or malformed.");
  return NextResponse.json({ messages: await getChatConversation(user.id, hash) });
}

/** Replaces the stored conversation for one contract. */
export async function PUT(req: NextRequest) {
  const user = await currentUser(req);
  if (!user) return apiError("unauthorized", "Sign in to use synced chat history.");
  const json = await readJsonBody(req);
  if (!json.ok) return apiError("invalid_request", json.error);
  const parsed = putSchema.safeParse(json.body);
  if (!parsed.success) return apiError("invalid_request", "The conversation is malformed or too long.");
  await saveChatConversation(user.id, parsed.data.contractHash, parsed.data.messages);
  return NextResponse.json({ ok: true, stored: Math.min(parsed.data.messages.length, CHAT_CAP) });
}

export async function DELETE(req: NextRequest) {
  const user = await currentUser(req);
  if (!user) return apiError("unauthorized", "Sign in to use synced chat history.");
  const hash = hashParam(req);
  if (!hash) return apiError("invalid_request", "contractHash is missing or malformed.");
  await clearChatConversation(user.id, hash);
  return NextResponse.json({ ok: true });
}
