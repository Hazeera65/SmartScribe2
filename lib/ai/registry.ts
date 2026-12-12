import { GeminiProvider } from "./gemini";
import { OpenAICompatibleProvider } from "./openai-compatible";
import type {
  AnyProvider,
  ChatCapableProvider,
  EmbeddingCapableProvider,
  ProviderInfo,
} from "./types";

/**
 * Provider catalogue.
 *
 * Adding a provider that speaks the OpenAI API is a matter of adding an entry
 * here — no new client code. `custom` exists so a user can point SmartScribe
 * at anything (OpenRouter, Together, Fireworks, DeepSeek, a local vLLM or
 * Ollama server) without a code change at all.
 */
function buildProviders(): AnyProvider[] {
  return [
    new GeminiProvider(),

    new OpenAICompatibleProvider({
      id: "groq",
      label: "Groq",
      baseUrl: process.env.GROQ_BASE_URL?.trim() || "https://api.groq.com/openai/v1",
      apiKeyEnv: "GROQ_API_KEY",
      chatModel: process.env.GROQ_MODEL?.trim() || "llama-3.3-70b-versatile",
      supportsJsonMode: true,
      // Groq serves no embeddings endpoint, so it is chat-only by omission.
    }),

    new OpenAICompatibleProvider({
      id: "nvidia",
      label: "NVIDIA NIM",
      baseUrl: process.env.NVIDIA_BASE_URL?.trim() || "https://integrate.api.nvidia.com/v1",
      apiKeyEnv: "NVIDIA_API_KEY",
      chatModel: process.env.NVIDIA_MODEL?.trim() || "meta/llama-3.3-70b-instruct",
      embeddingModel: process.env.NVIDIA_EMBEDDING_MODEL?.trim() || "nvidia/nv-embedqa-e5-v5",
      embeddingDimensions: intEnv("NVIDIA_EMBEDDING_DIMENSIONS", 1024),
      supportsJsonMode: false,
    }),

    new OpenAICompatibleProvider({
      id: "openai",
      label: "OpenAI",
      baseUrl: process.env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1",
      apiKeyEnv: "OPENAI_API_KEY",
      chatModel: process.env.OPENAI_MODEL?.trim() || "gpt-4o-mini",
      embeddingModel: process.env.OPENAI_EMBEDDING_MODEL?.trim() || "text-embedding-3-small",
      embeddingDimensions: intEnv("OPENAI_EMBEDDING_DIMENSIONS", 1536),
      supportsJsonMode: true,
    }),

    new OpenAICompatibleProvider({
      id: "openrouter",
      label: "OpenRouter",
      baseUrl: process.env.OPENROUTER_BASE_URL?.trim() || "https://openrouter.ai/api/v1",
      apiKeyEnv: "OPENROUTER_API_KEY",
      chatModel: process.env.OPENROUTER_MODEL?.trim() || "meta-llama/llama-3.1-8b-instruct",
      // Chat only. The knowledge base's vector width is fixed to one embedding model,
      // so OpenRouter is never chosen for embeddings.
      supportsJsonMode: false,
      extraHeaders: process.env.OPENROUTER_SITE_URL?.trim()
        ? { "HTTP-Referer": process.env.OPENROUTER_SITE_URL.trim(), "X-Title": "SmartScribe" }
        : undefined,
    }),

    new OpenAICompatibleProvider({
      id: "custom",
      label: process.env.CUSTOM_AI_LABEL?.trim() || "Custom (OpenAI-compatible)",
      baseUrl: process.env.CUSTOM_AI_BASE_URL?.trim() || "",
      apiKeyEnv: "CUSTOM_AI_API_KEY",
      chatModel: process.env.CUSTOM_AI_MODEL?.trim() || "",
      embeddingModel: process.env.CUSTOM_AI_EMBEDDING_MODEL?.trim() || undefined,
      embeddingDimensions: intEnv("CUSTOM_AI_EMBEDDING_DIMENSIONS", 0),
      supportsJsonMode: process.env.CUSTOM_AI_JSON_MODE === "true",
    }),
  ];
}

function intEnv(name: string, fallback: number): number {
  const parsed = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Providers are rebuilt per call rather than cached in a module singleton:
 * config lives in env vars that tests mutate, and a cached registry would
 * serve a stale view of what's configured.
 */
export function allProviders(): AnyProvider[] {
  return buildProviders();
}

function isChatCapable(p: AnyProvider): p is AnyProvider & ChatCapableProvider {
  return typeof p.generate === "function" && Boolean(p.chatModel);
}

function isEmbeddingCapable(p: AnyProvider): p is AnyProvider & EmbeddingCapableProvider {
  return (
    typeof p.embed === "function" &&
    Boolean(p.embeddingModel) &&
    (p.embeddingDimensions ?? 0) > 0
  );
}

/**
 * Waterfall order. `AI_PROVIDER_ORDER` (comma-separated ids) overrides it, so
 * a user with several keys can decide which model answers first — the usual
 * reason being cost or latency, e.g. "groq,gemini" to prefer Groq's speed.
 * Unknown ids are ignored; configured providers not named in the override are
 * appended, so setting it can never silently disable a key.
 */
export function providerOrder(): string[] {
  const declared = ["gemini", "groq", "nvidia", "openai", "openrouter", "custom"];
  const raw = process.env.AI_PROVIDER_ORDER?.trim();
  if (!raw) return declared;

  const requested = raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((id) => declared.includes(id));

  return [...requested, ...declared.filter((id) => !requested.includes(id))];
}

function orderProviders(providers: AnyProvider[]): AnyProvider[] {
  const order = providerOrder();
  return [...providers].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}

export function configuredChatProviders(): Array<AnyProvider & ChatCapableProvider> {
  return orderProviders(allProviders()).filter(
    (p): p is AnyProvider & ChatCapableProvider => isChatCapable(p) && p.isConfigured()
  );
}

export function configuredEmbeddingProviders(): Array<AnyProvider & EmbeddingCapableProvider> {
  const ordered = orderProviders(allProviders()).filter(
    (p): p is AnyProvider & EmbeddingCapableProvider => isEmbeddingCapable(p) && p.isConfigured()
  );

  // EMBEDDING_PROVIDER pins which provider owns the vector space. This is not
  // a preference — pgvector columns are fixed-width, so the knowledge base can
  // only ever be queried with the same model that seeded it.
  const pinned = process.env.EMBEDDING_PROVIDER?.trim().toLowerCase();
  if (!pinned) return ordered;

  const match = ordered.find((p) => p.id === pinned);
  return match ? [match] : ordered;
}

/** The provider that owns the vector space, or null if none is configured. */
export function activeEmbeddingProvider(): (AnyProvider & EmbeddingCapableProvider) | null {
  return configuredEmbeddingProviders()[0] ?? null;
}

export function describeProviders(): ProviderInfo[] {
  return orderProviders(allProviders()).map((p) => ({
    id: p.id,
    label: p.label,
    chatModel: isChatCapable(p) ? p.chatModel : undefined,
    embeddingModel: isEmbeddingCapable(p) ? p.embeddingModel : undefined,
    embeddingDimensions: isEmbeddingCapable(p) ? p.embeddingDimensions : undefined,
    configured: p.isConfigured(),
    supportsChat: isChatCapable(p),
    supportsEmbeddings: isEmbeddingCapable(p),
  }));
}
