import { ProviderHttpError } from "./http";
import {
  activeEmbeddingProvider,
  configuredChatProviders,
  configuredEmbeddingProviders,
  describeProviders,
} from "./registry";
import { AllProvidersFailedError, type ChatMessageInput, type GenerateOptions } from "./types";

export { describeProviders, activeEmbeddingProvider, providerOrder } from "./registry";
export { AllProvidersFailedError } from "./types";
export type { ProviderInfo } from "./types";

/** Which provider actually served the most recent call, for meta.providersUsed. */
export interface ProviderResult {
  text: string;
  providerId: string;
  providerLabel: string;
  model: string;
  /** Providers tried and failed before this one succeeded. */
  fallbacksFrom: string[];
}

/**
 * Runs the chat waterfall: try each configured provider in order, moving on
 * when one fails, and return the first success.
 *
 * A non-retryable failure (400/401/404 — bad key, unknown model, malformed
 * request) still advances to the next provider rather than aborting: with
 * several keys configured, one mistyped key should degrade to the next
 * provider, not take the whole feature down. What it must NOT do is retry the
 * same provider, which is why ProviderHttpError carries `retryable`.
 */
export async function generateWithFallback(
  systemInstruction: string,
  messages: ChatMessageInput[],
  options: GenerateOptions = {}
): Promise<ProviderResult> {
  const providers = configuredChatProviders();
  const attempts: Array<{ provider: string; error: string }> = [];

  for (const provider of providers) {
    try {
      const text = await provider.generate(systemInstruction, messages, options);
      return {
        text,
        providerId: provider.id,
        providerLabel: provider.label,
        model: provider.chatModel,
        fallbacksFrom: attempts.map((a) => a.provider),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      attempts.push({ provider: provider.id, error: message });

      const status = err instanceof ProviderHttpError ? ` (HTTP ${err.status})` : "";
      console.error(`[ai] ${provider.id} failed${status}: ${message}`);
    }
  }

  throw new AllProvidersFailedError("chat completion", attempts);
}

/** Convenience wrapper for the single-turn JSON analysis call. */
export async function generateReasoning(
  prompt: string,
  systemInstruction: string,
  options: GenerateOptions = {}
): Promise<ProviderResult> {
  return generateWithFallback(systemInstruction, [{ role: "user", content: prompt }], {
    json: true,
    temperature: 0.2,
    maxTokens: 8192,
    ...options,
  });
}

/** Multi-turn chat. Same waterfall, warmer temperature, no JSON coercion. */
export async function generateChatReply(
  messages: ChatMessageInput[],
  systemInstruction: string,
  options: GenerateOptions = {}
): Promise<ProviderResult> {
  return generateWithFallback(systemInstruction, messages, {
    temperature: 0.4,
    ...options,
  });
}

export interface EmbeddingResult {
  vector: number[];
  providerId: string;
  model: string;
  dimensions: number;
}

/**
 * Embeds text with the ACTIVE embedding provider only.
 *
 * Deliberately not a waterfall. Every provider embeds into its own vector
 * space with its own width, and a pgvector column is fixed-width — falling
 * back to a different provider would either fail the insert outright or, worse
 * on a same-width model, return numerically valid but semantically meaningless
 * neighbours. One provider owns the knowledge base; pin it with
 * EMBEDDING_PROVIDER.
 */
export async function embedText(text: string, timeoutMs?: number): Promise<EmbeddingResult> {
  const provider = activeEmbeddingProvider();

  if (!provider) {
    const withEmbeddings = configuredEmbeddingProviders();
    throw new AllProvidersFailedError(
      "embedding",
      withEmbeddings.map((p) => ({ provider: p.id, error: "not configured" }))
    );
  }

  return {
    vector: await provider.embed(text, timeoutMs),
    providerId: provider.id,
    model: provider.embeddingModel,
    dimensions: provider.embeddingDimensions,
  };
}

/** True when at least one provider can serve chat. */
export function hasChatProvider(): boolean {
  return configuredChatProviders().length > 0;
}

/** True when the knowledge base can be embedded and queried. */
export function hasEmbeddingProvider(): boolean {
  return activeEmbeddingProvider() !== null;
}

/** Ids of every configured chat provider, in waterfall order. */
export function configuredChatProviderIds(): string[] {
  return configuredChatProviders().map((p) => p.id);
}

export function providerSummary(): ReturnType<typeof describeProviders> {
  return describeProviders();
}
