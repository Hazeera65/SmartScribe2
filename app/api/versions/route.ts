import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { currentUser } from "@/lib/auth";
import { createSavedVersion, listSavedVersions } from "@/lib/supabase";
import { MAX_SOURCE_LENGTH, formatZodError } from "@/lib/api/validation";
import { readJsonBody } from "@/lib/api/http";
import { apiError } from "@/lib/api/respond";

export const runtime = "nodejs";

const createSchema = z.object({
  name: z.string().trim().min(1).max(120),
  sourceCode: z.string().min(1).max(MAX_SOURCE_LENGTH),
  correctionId: z.string().uuid().nullable().optional(),
});

/** Versions the signed-in user chose to keep (for example, an accepted secure fix). */
export async function GET(req: NextRequest) {
  const user = await currentUser(req);
  if (!user) return apiError("unauthorized", "Sign in to see saved versions.");
  return NextResponse.json({ versions: await listSavedVersions(user.id) });
}

export async function POST(req: NextRequest) {
  const user = await currentUser(req);
  if (!user) return apiError("unauthorized", "Sign in to save a version.");
  const json = await readJsonBody(req);
  if (!json.ok) return apiError("invalid_request", json.error);
  const parsed = createSchema.safeParse(json.body);
  if (!parsed.success) return apiError("invalid_request", formatZodError(parsed.error));
  const id = await createSavedVersion(user.id, parsed.data.name, parsed.data.sourceCode, parsed.data.correctionId ?? null);
  return NextResponse.json({ id }, { status: 201 });
}
