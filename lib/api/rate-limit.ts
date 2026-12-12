/**
 * Fixed-window in-memory rate limiter.
 *
 * Scope and honesty about it: this is per-process state. On a single instance
 * (a container, `next start`, a VM) it is a real limit. On horizontally scaled
 * serverless it is per-instance, so the effective global limit is roughly
 * `limit x instances` — it raises the cost of hammering the AI endpoints but is
 * not a security boundary. Swap `hit()` for a Redis/Upstash INCR+EXPIRE when
 * deploying behind more than one instance; every caller goes through this one
 * function, so that swap is local to this file.
 */

interface Window {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Window>();

/** Entries are only cleaned when the map grows; there's no timer to leak. */
const MAX_TRACKED_KEYS = 10_000;

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
}

export function hit(key: string, limit: number, windowMs: number): RateLimitResult {
  const now = Date.now();
  const existing = buckets.get(key);

  if (!existing || existing.resetAt <= now) {
    if (buckets.size >= MAX_TRACKED_KEYS) pruneExpired(now);
    const window: Window = { count: 1, resetAt: now + windowMs };
    buckets.set(key, window);
    return {
      allowed: true,
      limit,
      remaining: limit - 1,
      resetAt: window.resetAt,
      retryAfterSeconds: 0,
    };
  }

  existing.count += 1;
  const allowed = existing.count <= limit;

  return {
    allowed,
    limit,
    remaining: Math.max(0, limit - existing.count),
    resetAt: existing.resetAt,
    retryAfterSeconds: allowed ? 0 : Math.ceil((existing.resetAt - now) / 1000),
  };
}

function pruneExpired(now: number): void {
  for (const [key, window] of buckets) {
    if (window.resetAt <= now) buckets.delete(key);
  }
  // Still full of live windows: drop the oldest to bound memory.
  if (buckets.size >= MAX_TRACKED_KEYS) {
    const oldest = [...buckets.entries()].sort((a, b) => a[1].resetAt - b[1].resetAt);
    for (const [key] of oldest.slice(0, Math.floor(MAX_TRACKED_KEYS / 2))) buckets.delete(key);
  }
}

/** Test seam — never call from request handling. */
export function __resetRateLimits(): void {
  buckets.clear();
}

/**
 * Best-effort client identity. `x-forwarded-for` is spoofable in general, but
 * on a platform that terminates TLS and rewrites the header (Vercel, most
 * managed hosts) the leftmost entry is the real client. Everything unknown
 * shares one bucket, which is the conservative failure direction.
 */
export function clientKey(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]!.trim();
  return req.headers.get("x-real-ip") ?? "unknown";
}

/**
 * Rate limit used by every route. Uses the shared store when Supabase is
 * configured, so all instances share one count. If the shared store fails, the
 * request falls back to this process's limit rather than failing open to no limit.
 */
export async function checkRateLimit(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
  // Imported here so the in-memory path has no database dependency.
  const { isSupabaseConfigured, sharedRateLimitHit } = await import("@/lib/supabase");
  if (!isSupabaseConfigured()) return hit(key, limit, windowMs);
  try {
    return await sharedRateLimitHit(key, limit, windowMs);
  } catch (err) {
    console.error("[rate-limit] shared store unavailable, using per-process limit:", (err as Error).message);
    return hit(key, limit, windowMs);
  }
}
