import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { configuredChatProviders, configuredEmbeddingProviders, providerOrder, describeProviders } from "@/lib/ai/registry";

const KEYS = ["OPENROUTER_API_KEY", "OPENROUTER_MODEL", "OPENROUTER_BASE_URL", "AI_PROVIDER_ORDER", "GEMINI_API_KEY", "GROQ_API_KEY", "NVIDIA_API_KEY", "OPENAI_API_KEY", "CUSTOM_AI_API_KEY", "EMBEDDING_PROVIDER"];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("OpenRouter provider", () => {
  it("is not used until its key is set", () => {
    expect(configuredChatProviders().map((p) => p.id)).not.toContain("openrouter");
    process.env.OPENROUTER_API_KEY = "test-key";
    expect(configuredChatProviders().map((p) => p.id)).toContain("openrouter");
  });

  it("uses the model named in OPENROUTER_MODEL, with a sensible default", () => {
    process.env.OPENROUTER_API_KEY = "test-key";
    const p = configuredChatProviders().find((x) => x.id === "openrouter")!;
    expect(p.chatModel).toBe("meta-llama/llama-3.1-8b-instruct");
    process.env.OPENROUTER_MODEL = "anthropic/claude-3.5-sonnet";
    expect(configuredChatProviders().find((x) => x.id === "openrouter")!.chatModel).toBe("anthropic/claude-3.5-sonnet");
  });

  it("is never chosen for embeddings, so the vector space cannot change", () => {
    process.env.OPENROUTER_API_KEY = "test-key";
    process.env.EMBEDDING_PROVIDER = "openrouter";
    expect(configuredEmbeddingProviders().map((p) => p.id)).not.toContain("openrouter");
  });

  it("is placed first when AI_PROVIDER_ORDER asks for it, and the rest follow", () => {
    process.env.OPENROUTER_API_KEY = "test-key";
    process.env.GEMINI_API_KEY = "test-key";
    process.env.AI_PROVIDER_ORDER = "openrouter,gemini";
    expect(providerOrder().slice(0, 2)).toEqual(["openrouter", "gemini"]);
    expect(configuredChatProviders().map((p) => p.id).slice(0, 2)).toEqual(["openrouter", "gemini"]);
  });

  it("appears in the provider summary with its label", () => {
    const info = describeProviders().find((p) => p.id === "openrouter");
    expect(info?.label).toBe("OpenRouter");
  });
});
