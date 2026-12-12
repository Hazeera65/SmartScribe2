import { beforeEach, describe, expect, it, vi } from "vitest";
import { __resetRateLimits } from "@/lib/api/rate-limit";

describe("checkRateLimit", () => {
  beforeEach(() => {
    __resetRateLimits();
    vi.resetModules();
  });

  it("uses the per-process limit when Supabase is not configured", async () => {
    vi.doMock("@/lib/supabase", () => ({
      isSupabaseConfigured: () => false,
      sharedRateLimitHit: vi.fn(() => {
        throw new Error("shared store must not be called");
      }),
    }));
    const { checkRateLimit: check } = await import("@/lib/api/rate-limit");
    const first = await check("k", 2, 60_000);
    const second = await check("k", 2, 60_000);
    const third = await check("k", 2, 60_000);
    expect([first.allowed, second.allowed, third.allowed]).toEqual([true, true, false]);
  });

  it("uses the shared store when configured", async () => {
    const shared = vi.fn().mockResolvedValue({ allowed: false, limit: 2, remaining: 0, resetAt: Date.now() + 5000, retryAfterSeconds: 5 });
    vi.doMock("@/lib/supabase", () => ({ isSupabaseConfigured: () => true, sharedRateLimitHit: shared }));
    const { checkRateLimit: check } = await import("@/lib/api/rate-limit");
    const result = await check("shared-key", 2, 60_000);
    expect(shared).toHaveBeenCalledWith("shared-key", 2, 60_000);
    expect(result.allowed).toBe(false);
  });

  it("falls back to the per-process limit when the shared store fails, instead of allowing everything", async () => {
    vi.doMock("@/lib/supabase", () => ({
      isSupabaseConfigured: () => true,
      sharedRateLimitHit: vi.fn().mockRejectedValue(new Error("db down")),
    }));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { checkRateLimit: check } = await import("@/lib/api/rate-limit");
    expect((await check("f", 1, 60_000)).allowed).toBe(true);
    expect((await check("f", 1, 60_000)).allowed).toBe(false);
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });
});
