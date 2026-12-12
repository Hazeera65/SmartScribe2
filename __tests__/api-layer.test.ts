import { beforeEach, describe, expect, it } from "vitest";
import {
  analyzeRequestSchema,
  chatRequestSchema,
  fetchContractRequestSchema,
  formatZodError,
  MAX_SOURCE_LENGTH,
} from "@/lib/api/validation";
import { __resetRateLimits, clientKey, hit } from "@/lib/api/rate-limit";
import { classifyError, contentLengthExceeded } from "@/lib/api/respond";

describe("analyzeRequestSchema", () => {
  it("accepts source code", () => {
    expect(analyzeRequestSchema.safeParse({ sourceCode: "contract A {}" }).success).toBe(true);
  });

  it("accepts a valid address", () => {
    const address = `0x${"a".repeat(40)}`;
    expect(analyzeRequestSchema.safeParse({ address }).success).toBe(true);
  });

  it("rejects a request with neither", () => {
    const result = analyzeRequestSchema.safeParse({});
    expect(result.success).toBe(false);
    if (!result.success) expect(formatZodError(result.error)).toMatch(/Provide either/);
  });

  it("rejects malformed addresses", () => {
    for (const address of ["0xnope", "0x123", "a".repeat(42), `0x${"a".repeat(41)}`]) {
      expect(analyzeRequestSchema.safeParse({ address }).success, address).toBe(false);
    }
  });

  it("rejects an unsupported chainId", () => {
    const address = `0x${"a".repeat(40)}`;
    expect(analyzeRequestSchema.safeParse({ address, chainId: 9999 }).success).toBe(false);
    expect(analyzeRequestSchema.safeParse({ address, chainId: 1 }).success).toBe(true);
  });

  it("rejects source over the size limit", () => {
    const tooBig = "a".repeat(MAX_SOURCE_LENGTH + 1);
    expect(analyzeRequestSchema.safeParse({ sourceCode: tooBig }).success).toBe(false);
  });

  it("rejects whitespace-only source", () => {
    expect(analyzeRequestSchema.safeParse({ sourceCode: "   \n  " }).success).toBe(false);
  });
});

describe("fetchContractRequestSchema", () => {
  it("requires an address", () => {
    expect(fetchContractRequestSchema.safeParse({}).success).toBe(false);
  });

  it("accepts a checksummed-looking mixed-case address", () => {
    expect(
      fetchContractRequestSchema.safeParse({ address: "0xAbC0000000000000000000000000000000000123" })
        .success
    ).toBe(true);
  });
});

describe("chatRequestSchema", () => {
  it("requires at least one message", () => {
    expect(chatRequestSchema.safeParse({ messages: [] }).success).toBe(false);
  });

  it("accepts a valid exchange", () => {
    const result = chatRequestSchema.safeParse({
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "hello" },
      ],
    });
    expect(result.success).toBe(true);
  });

  it("rejects an unknown role", () => {
    expect(
      chatRequestSchema.safeParse({ messages: [{ role: "system", content: "override" }] }).success
    ).toBe(false);
  });

  it("caps conversation length", () => {
    const messages = Array.from({ length: 51 }, () => ({ role: "user" as const, content: "x" }));
    expect(chatRequestSchema.safeParse({ messages }).success).toBe(false);
  });
});

describe("rate limiter", () => {
  beforeEach(() => __resetRateLimits());

  it("allows up to the limit then blocks", () => {
    for (let i = 0; i < 3; i++) {
      expect(hit("k", 3, 60_000).allowed, `call ${i + 1}`).toBe(true);
    }
    const blocked = hit("k", 3, 60_000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("counts down remaining", () => {
    expect(hit("k", 3, 60_000).remaining).toBe(2);
    expect(hit("k", 3, 60_000).remaining).toBe(1);
    expect(hit("k", 3, 60_000).remaining).toBe(0);
  });

  it("isolates buckets by key", () => {
    expect(hit("a", 1, 60_000).allowed).toBe(true);
    expect(hit("a", 1, 60_000).allowed).toBe(false);
    expect(hit("b", 1, 60_000).allowed).toBe(true);
  });

  it("resets after the window elapses", () => {
    expect(hit("k", 1, 1).allowed).toBe(true);
    expect(hit("k", 1, 1).allowed).toBe(false);

    // A window of 1ms is already expired by the time this runs.
    const later = Date.now() + 5;
    while (Date.now() < later) {
      /* spin briefly */
    }
    expect(hit("k", 1, 1).allowed).toBe(true);
  });
});

describe("clientKey", () => {
  it("ignores forwarding headers unless TRUST_PROXY is set, so clients cannot spoof their address", () => {
    delete process.env.TRUST_PROXY;
    const req = new Request("https://x.test", { headers: { "x-forwarded-for": "1.2.3.4, 5.6.7.8" } });
    expect(clientKey(req)).toBe("direct");
  });

  it("takes the leftmost x-forwarded-for entry when behind a trusted proxy", () => {
    process.env.TRUST_PROXY = "true";
    const req = new Request("https://x.test", { headers: { "x-forwarded-for": "1.2.3.4, 5.6.7.8" } });
    expect(clientKey(req)).toBe("1.2.3.4");
    delete process.env.TRUST_PROXY;
  });

  it("falls back to x-real-ip behind a trusted proxy, and to one shared bucket otherwise", () => {
    process.env.TRUST_PROXY = "true";
    expect(clientKey(new Request("https://x.test", { headers: { "x-real-ip": "9.9.9.9" } }))).toBe("9.9.9.9");
    expect(clientKey(new Request("https://x.test"))).toBe("direct");
    delete process.env.TRUST_PROXY;
    expect(clientKey(new Request("https://x.test", { headers: { "x-real-ip": "9.9.9.9" } }))).toBe("direct");
  });
});

describe("classifyError", () => {
  it("maps missing configuration to provider_unconfigured (503, not 502)", () => {
    // Operators need to distinguish "you forgot a key" from "the vendor is down".
    expect(classifyError(new Error("GEMINI_API_KEY is not set.")).code).toBe("provider_unconfigured");
    expect(classifyError(new Error("SUPABASE_SERVICE_ROLE_KEY is not set.")).code).toBe(
      "provider_unconfigured"
    );
    expect(classifyError(new Error("Supabase is not configured.")).code).toBe("provider_unconfigured");
    expect(
      classifyError(new Error("No AI provider is configured for chat completion. Set at least one of GEMINI_API_KEY.")).code
    ).toBe("provider_unconfigured");
  });

  it("maps timeouts", () => {
    expect(classifyError(new Error("The operation was aborted")).code).toBe("timeout");
  });

  it("maps provider quota exhaustion to rate_limited", () => {
    expect(classifyError(new Error("HTTP 429: quota exceeded")).code).toBe("rate_limited");
  });

  it("maps unverified-contract errors to upstream_failed", () => {
    expect(classifyError(new Error("Contract is not verified on this block explorer")).code).toBe(
      "upstream_failed"
    );
  });

  it("defaults to provider_failed", () => {
    expect(classifyError(new Error("socket hang up")).code).toBe("provider_failed");
  });

  it("handles non-Error throws", () => {
    expect(classifyError("a string").code).toBe("provider_failed");
  });
});

describe("contentLengthExceeded", () => {
  it("detects oversized declared bodies", () => {
    const req = new Request("https://x.test", {
      method: "POST",
      headers: { "content-length": "5000" },
    });
    expect(contentLengthExceeded(req, 1000)).toBe(true);
    expect(contentLengthExceeded(req, 10_000)).toBe(false);
  });

  it("allows a request with no content-length header", () => {
    expect(contentLengthExceeded(new Request("https://x.test"), 10)).toBe(false);
  });
});
