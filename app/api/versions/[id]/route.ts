import { NextRequest, NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { deleteSavedVersion, getSavedVersion } from "@/lib/supabase";
import { apiError } from "@/lib/api/respond";

export const runtime = "nodejs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One saved version, including its source, for download. Owners only. */
export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const user = await currentUser(req);
  if (!user) return apiError("unauthorized", "Sign in to open saved versions.");
  const { id } = await context.params;
  if (!UUID.test(id)) return apiError("invalid_request", "The version id is not valid.");
  const version = await getSavedVersion(user.id, id);
  if (!version) return apiError("invalid_request", "No saved version with that id.");
  return NextResponse.json(version);
}

export async function DELETE(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const user = await currentUser(req);
  if (!user) return apiError("unauthorized", "Sign in to delete saved versions.");
  const { id } = await context.params;
  if (!UUID.test(id)) return apiError("invalid_request", "The version id is not valid.");
  const removed = await deleteSavedVersion(user.id, id);
  return NextResponse.json({ ok: removed });
}
