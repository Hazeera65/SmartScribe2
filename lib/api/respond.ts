import { NextResponse } from "next/server";
import type { RateLimitResult } from "./rate-limit";

export type ApiErrorCode =
  | "invalid_request"
  | "rate_limited"
  | "unauthorized"
  | "provider_unconfigured"
  | "provider_failed"
  | "upstream_failed"
  | "payload_too_large"
  | "timeout"
  | "internal";

const STATUS_BY_CODE: Record<ApiErrorCode, number> = {
  invalid_request: 400,
  rate_limited: 429,
  unauthorized: 401,
  provider_unconfigured: 503,
  provider_failed: 502,
  upstream_failed: 502,
  payload_too_large: 413,
  timeout: 504,
  internal: 500,
};

/**
 * Every error response has the same shape `{ error, code }` so the client can
 * branch on a stable code instead of pattern-matching prose.
 */
export function apiError(code: ApiErrorCode, message: string, extraHeaders?: HeadersInit) {
  return NextResponse.json({ error: message, code }, { status: STATUS_BY_CODE[code], headers: extraHeaders });
}

export function rateLimitHeaders(result: RateLimitResult): Record<string, string> {
  const headers: Record<string, string> = {
    "RateLimit-Limit": String(result.limit),
    "RateLimit-Remaining": String(result.remaining),
    "RateLimit-Reset": String(Math.ceil(result.resetAt / 1000)),
  };
  if (!result.allowed) headers["Retry-After"] = String(result.retryAfterSeconds);
  return headers;
}

/**
 * Maps a thrown error onto a response code.
 *
 * Provider errors are matched on the "X is not set" text that lib/gemini.ts,
 * lib/supabase.ts and lib/etherscan.ts throw for missing configuration, so an
 * unconfigured deployment reports 503 (fix your env) rather than 502 (the
 * upstream is broken) — those need different operator responses.
 */
export function classifyError(err: unknown): { code: ApiErrorCode; message: string } {
  const message = err instanceof Error ? err.message : String(err);

  // Matches the phrasing every config throw in lib/ uses: "X is not set." /
  // "Supabase is not configured.". Deliberately NOT keyed on \bAPI_KEY\b —
  // there is no word boundary inside GEMINI_API_KEY (underscore is a word
  // character), so that pattern silently never matched and missing keys were
  // reported as 502 provider_failed instead of 503.
  if (/is not (set|configured)|no ai provider is configured/i.test(message)) {
    return { code: "provider_unconfigured", message };
  }
  if (/quota exceeded|rate limit|too many requests/i.test(message)) {
    return {
      code: "rate_limited",
      message:
        "The configured AI provider is out of quota or rate-limited. Check its quota, billing, or API key and try again.",
    };
  }
  if (/abort|timed? ?out/i.test(message)) {
    return { code: "timeout", message: "The analysis timed out. Try a smaller contract." };
  }
  if (/not verified|invalid address|Etherscan/i.test(message)) {
    return { code: "upstream_failed", message };
  }
  return { code: "provider_failed", message };
}

/** Rejects a request whose body exceeds `maxBytes` before it is parsed. */
export function contentLengthExceeded(req: Request, maxBytes: number): boolean {
  const raw = req.headers.get("content-length");
  if (!raw) return false;
  const length = Number.parseInt(raw, 10);
  return Number.isFinite(length) && length > maxBytes;
}
