import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  configuredChatProviderIds,
  describeProviders,
  generateWithFallback,
  embedText,
  hasChatProvider,
  hasEmbeddingProvider,
  providerOrder,
  activeEmbeddingProvider,
  AllProvidersFailedError,
} from "@/lib/ai";

const AI_ENV_KEYS = [
  "GEMINI_API_KEY",
  "OPENROUTER_API_KEY",
  "OPENROUTER_MODEL",
  "GROQ_API_KEY",
  "NVIDIA_API_KEY",
  "OPENAI_API_KEY",
  "CUSTOM_AI_API_KEY",
  "CUSTOM_AI_BASE_URL",
  "CUSTOM_AI_MODEL",
  "AI_PROVIDER_ORDER",
  "EMBEDDING_PROVIDER",
  "GEMINI_MODEL",
  "GROQ_MODEL",
];

function clearAiEnv() {
  for (const key of AI_ENV_KEYS) delete process.env[key];
}

/** OpenAI-compatible success body. */
function openAiResponse(content: string) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content } }] }),
    text: async () => "",
  };
}

/** Gemini REST success body. */
function geminiResponse(text: string) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }),
    text: async () => "",
  };
}

function errorResponse(status: number, body = "upstream error") {
  return { ok: false, status, json: async () => ({}), text: async () => body };
}

describe("provider registry", () => {
  beforeEach(() => {
    clearAiEnv();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    clearAiEnv();
    vi.restoreAllMocks();
  });

  it("reports nothing configured when no keys are set", () => {
    expect(hasChatProvider()).toBe(false);
    expect(hasEmbeddingProvider()).toBe(false);
    expect(configuredChatProviderIds()).toEqual([]);
  });

  it("detects each provider independently", () => {
    process.env.GROQ_API_KEY = "k";
    expect(configuredChatProviderIds()).toEqual(["groq"]);

    process.env.NVIDIA_API_KEY = "k";
    expect(configuredChatProviderIds()).toEqual(["groq", "nvidia"]);
  });

  it("orders the waterfall gemini -> openrouter -> groq -> nvidia -> openai by default", () => {
    process.env.OPENAI_API_KEY = "k";
    process.env.NVIDIA_API_KEY = "k";
    process.env.GEMINI_API_KEY = "k";
    process.env.OPENROUTER_API_KEY = "k";
    process.env.GROQ_API_KEY = "k";

    expect(configuredChatProviderIds()).toEqual([
      "gemini",
      "openrouter",
      "groq",
      "nvidia",
      "openai",
    ]);
  });

  it("respects AI_PROVIDER_ORDER", () => {
    process.env.GEMINI_API_KEY = "k";
    process.env.GROQ_API_KEY = "k";
    process.env.AI_PROVIDER_ORDER = "groq,gemini";

    expect(configuredChatProviderIds()).toEqual(["groq", "gemini"]);
  });

  it("never silently drops a configured provider left out of the order override", () => {
    process.env.GEMINI_API_KEY = "k";
    process.env.GROQ_API_KEY = "k";
    process.env.NVIDIA_API_KEY = "k";
    process.env.AI_PROVIDER_ORDER = "nvidia";

    // nvidia first, but the others still participate as fallbacks.
    expect(configuredChatProviderIds()).toEqual(["nvidia", "gemini", "groq"]);
  });

  it("ignores unknown ids in the order override", () => {
    process.env.GEMINI_API_KEY = "k";
    process.env.AI_PROVIDER_ORDER = "not-a-provider,gemini";
    expect(providerOrder()[0]).toBe("gemini");
  });

  it("treats Groq as chat-only (it has no embeddings API)", () => {
    process.env.GROQ_API_KEY = "k";
    const groq = describeProviders().find((p) => p.id === "groq")!;

    expect(groq.supportsChat).toBe(true);
    expect(groq.supportsEmbeddings).toBe(false);
    expect(hasEmbeddingProvider()).toBe(false);
  });

  it("honours per-provider model overrides", () => {
    process.env.GEMINI_API_KEY = "k";
    process.env.GEMINI_MODEL = "gemini-1.5-pro";
    expect(describeProviders().find((p) => p.id === "gemini")!.chatModel).toBe("gemini-1.5-pro");
  });

  it("uses a current Gemini model by default", () => {
    process.env.GEMINI_API_KEY = "k";
    expect(describeProviders().find((p) => p.id === "gemini")!.chatModel).toBe(
      "gemini-flash-latest"
    );
  });

  it("exposes a custom OpenAI-compatible endpoint without code changes", () => {
    process.env.CUSTOM_AI_API_KEY = "k";
    process.env.CUSTOM_AI_BASE_URL = "https://openrouter.ai/api/v1";
    process.env.CUSTOM_AI_MODEL = "some/model";

    expect(configuredChatProviderIds()).toContain("custom");
  });

  it("configures OpenRouter with its model override and API endpoint", async () => {
    process.env.OPENROUTER_API_KEY = "k";
    process.env.OPENROUTER_MODEL = "some/model";
    const fetchMock = vi.fn().mockResolvedValue(openAiResponse("from OpenRouter"));
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await generateWithFallback("sys", [{ role: "user", content: "hi" }]);

    expect(result.providerId).toBe("openrouter");
    expect(result.model).toBe("some/model");
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://openrouter.ai/api/v1/chat/completions"
    );
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).model).toBe("some/model");
  });
});

describe("embedding provider selection", () => {
  beforeEach(() => {
    clearAiEnv();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    clearAiEnv();
    vi.restoreAllMocks();
  });

  it("reports the dimensions each provider embeds into", () => {
    process.env.GEMINI_API_KEY = "k";
    expect(activeEmbeddingProvider()!.embeddingDimensions).toBe(768);

    clearAiEnv();
    process.env.OPENAI_API_KEY = "k";
    expect(activeEmbeddingProvider()!.embeddingDimensions).toBe(1536);

    clearAiEnv();
    process.env.NVIDIA_API_KEY = "k";
    expect(activeEmbeddingProvider()!.embeddingDimensions).toBe(1024);
  });

  it("pins the vector space with EMBEDDING_PROVIDER", () => {
    process.env.GEMINI_API_KEY = "k";
    process.env.OPENAI_API_KEY = "k";
    process.env.EMBEDDING_PROVIDER = "openai";

    expect(activeEmbeddingProvider()!.id).toBe("openai");
  });

  it("skips a chat-only provider when picking the embedding provider", () => {
    process.env.GROQ_API_KEY = "k";
    process.env.OPENAI_API_KEY = "k";
    // Groq is first in the waterfall but cannot embed.
    expect(activeEmbeddingProvider()!.id).toBe("openai");
  });
});

describe("generateWithFallback", () => {
  beforeEach(() => {
    clearAiEnv();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    clearAiEnv();
    vi.restoreAllMocks();
  });

  it("throws an actionable error when nothing is configured", async () => {
    await expect(generateWithFallback("sys", [{ role: "user", content: "hi" }])).rejects.toThrow(
      /No AI provider is configured/
    );
  });

  it("returns the first provider's answer without calling the rest", async () => {
    process.env.GEMINI_API_KEY = "k";
    process.env.GROQ_API_KEY = "k";

    const fetchMock = vi.fn().mockResolvedValue(geminiResponse("from gemini"));
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await generateWithFallback("sys", [{ role: "user", content: "hi" }]);

    expect(result.text).toBe("from gemini");
    expect(result.providerId).toBe("gemini");
    expect(result.fallbacksFrom).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls through to the next provider when the first fails", async () => {
    process.env.GEMINI_API_KEY = "k";
    process.env.GROQ_API_KEY = "k";

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(errorResponse(503, "gemini down"))
      .mockResolvedValueOnce(openAiResponse("from groq"));
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await generateWithFallback("sys", [{ role: "user", content: "hi" }]);

    expect(result.text).toBe("from groq");
    expect(result.providerId).toBe("groq");
    expect(result.fallbacksFrom).toEqual(["gemini"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("falls through on a bad key too, rather than taking the feature down", async () => {
    // One mistyped key among several should degrade, not break.
    process.env.GEMINI_API_KEY = "wrong";
    process.env.GROQ_API_KEY = "k";

    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(errorResponse(401, "invalid api key"))
      .mockResolvedValueOnce(openAiResponse("from groq")) as unknown as typeof fetch;

    const result = await generateWithFallback("sys", [{ role: "user", content: "hi" }]);
    expect(result.providerId).toBe("groq");
  });

  it("walks the entire waterfall before giving up, and reports every cause", async () => {
    process.env.GEMINI_API_KEY = "k";
    process.env.GROQ_API_KEY = "k";
    process.env.NVIDIA_API_KEY = "k";

    global.fetch = vi.fn().mockResolvedValue(errorResponse(500, "boom")) as unknown as typeof fetch;

    await expect(
      generateWithFallback("sys", [{ role: "user", content: "hi" }])
    ).rejects.toThrow(AllProvidersFailedError);

    try {
      await generateWithFallback("sys", [{ role: "user", content: "hi" }]);
    } catch (err) {
      const attempts = (err as AllProvidersFailedError).attempts;
      expect(attempts.map((a) => a.provider)).toEqual(["gemini", "groq", "nvidia"]);
    }
  });

  it("treats an empty completion as a failure and moves on", async () => {
    process.env.GEMINI_API_KEY = "k";
    process.env.GROQ_API_KEY = "k";

    global.fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ candidates: [{ content: { parts: [] } }] }),
        text: async () => "",
      })
      .mockResolvedValueOnce(openAiResponse("from groq")) as unknown as typeof fetch;

    const result = await generateWithFallback("sys", [{ role: "user", content: "hi" }]);
    expect(result.providerId).toBe("groq");
  });

  it("surfaces a Gemini safety block distinctly instead of as an empty response", async () => {
    process.env.GEMINI_API_KEY = "k";

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ candidates: [{ finishReason: "SAFETY" }] }),
      text: async () => "",
    }) as unknown as typeof fetch;

    await expect(generateWithFallback("sys", [{ role: "user", content: "hi" }])).rejects.toThrow(
      /safety/i
    );
  });

  it("only sends response_format to providers that support JSON mode", async () => {
    process.env.NVIDIA_API_KEY = "k";
    const fetchMock = vi.fn().mockResolvedValue(openAiResponse("{}"));
    global.fetch = fetchMock as unknown as typeof fetch;

    await generateWithFallback("sys", [{ role: "user", content: "hi" }], { json: true });

    // NVIDIA is declared without JSON-mode support; sending the field would
    // 400 the request and drop a working provider out of the waterfall.
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.response_format).toBeUndefined();
  });

  it("does send response_format to Groq, which supports it", async () => {
    process.env.GROQ_API_KEY = "k";
    const fetchMock = vi.fn().mockResolvedValue(openAiResponse("{}"));
    global.fetch = fetchMock as unknown as typeof fetch;

    await generateWithFallback("sys", [{ role: "user", content: "hi" }], { json: true });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.response_format).toEqual({ type: "json_object" });
  });

  it("maps assistant turns to each provider's role vocabulary", async () => {
    process.env.GEMINI_API_KEY = "k";
    const fetchMock = vi.fn().mockResolvedValue(geminiResponse("ok"));
    global.fetch = fetchMock as unknown as typeof fetch;

    await generateWithFallback("sys", [
      { role: "user", content: "a" },
      { role: "assistant", content: "b" },
      { role: "user", content: "c" },
    ]);

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    // Gemini calls the assistant "model".
    expect(body.contents.map((c: any) => c.role)).toEqual(["user", "model", "user"]);
    expect(body.system_instruction.parts[0].text).toBe("sys");
  });
});

describe("embedText", () => {
  beforeEach(() => {
    clearAiEnv();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    clearAiEnv();
    vi.restoreAllMocks();
  });

  it("throws when no embedding provider is configured", async () => {
    process.env.GROQ_API_KEY = "k"; // chat-only
    await expect(embedText("x")).rejects.toThrow(/No AI provider is configured for embedding/);
  });

  it("returns the vector plus the provider identity that produced it", async () => {
    process.env.GEMINI_API_KEY = "k";
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ embedding: { values: [0.1, 0.2, 0.3] } }),
      text: async () => "",
    }) as unknown as typeof fetch;

    const result = await embedText("contract A {}");

    expect(result.vector).toEqual([0.1, 0.2, 0.3]);
    expect(result.providerId).toBe("gemini");
    expect(result.dimensions).toBe(768);
  });

  it("does NOT fall back to another provider", async () => {
    // Falling back would query a different vector space than the one that
    // seeded the knowledge base and return meaningless neighbours.
    process.env.GEMINI_API_KEY = "k";
    process.env.OPENAI_API_KEY = "k";

    const fetchMock = vi.fn().mockResolvedValue(errorResponse(500, "down"));
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(embedText("x")).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("sends NVIDIA's required input_type field", async () => {
    process.env.NVIDIA_API_KEY = "k";
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: [{ embedding: [0.1] }] }),
      text: async () => "",
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    await embedText("x");

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.input_type).toBe("query");
  });
});
