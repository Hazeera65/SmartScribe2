import { NextRequest, NextResponse } from "next/server";
import { fetchVerifiedContract } from "@/lib/etherscan";
import { fetchContractRequestSchema, formatZodError } from "@/lib/api/validation";
import { checkRateLimit, clientKey } from "@/lib/api/rate-limit";
import { apiError, classifyError, rateLimitHeaders } from "@/lib/api/respond";

export const runtime = "nodejs";
export const maxDuration = 30;

const RATE_LIMIT = 20;
const RATE_WINDOW_MS = 60_000;

export async function POST(req: NextRequest) {
  const limit = await checkRateLimit(`fetch-contract:${clientKey(req)}`, RATE_LIMIT, RATE_WINDOW_MS);
  const headers = rateLimitHeaders(limit);

  if (!limit.allowed) {
    return apiError(
      "rate_limited",
      `Rate limit exceeded. Retry in ${limit.retryAfterSeconds}s.`,
      headers
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("invalid_request", "Request body must be valid JSON.", headers);
  }

  const parsed = fetchContractRequestSchema.safeParse(body);
  if (!parsed.success) {
    return apiError("invalid_request", formatZodError(parsed.error), headers);
  }

  try {
    const contract = await fetchVerifiedContract(parsed.data.address, parsed.data.chainId ?? 1);
    return NextResponse.json(contract, { headers });
  } catch (err) {
    const { code, message } = classifyError(err);
    return apiError(code, message, headers);
  }
}
