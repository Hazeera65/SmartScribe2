import type { NextRequest } from "next/server";

/**
 * Reads a JSON body. Requires the application/json content type: browsers do not
 * send that cross-site without a preflight, which is one layer of CSRF protection
 * (the session cookie is also SameSite=Strict).
 */
export async function readJsonBody(req: NextRequest): Promise<{ ok: true; body: unknown } | { ok: false; error: string }> {
  const type = req.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) {
    return { ok: false, error: "Send the request as application/json." };
  }
  try {
    return { ok: true, body: await req.json() };
  } catch {
    return { ok: false, error: "Request body must be valid JSON." };
  }
}

export { clientKey as clientAddress } from "./rate-limit";
