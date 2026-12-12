export interface ChatMessageInput {
  role: "user" | "assistant";
  content: string;
}

export interface GenerateOptions {
  /** Ask the provider for strict JSON where it supports it. */
  json?: boolean;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface ProviderInfo {
  id: string;
  label: string;
  /** Chat/reasoning model this provider will use. */
  chatModel?: string;
  /** Embedding model, when the provider offers embeddings at all. */
  embeddingModel?: string;
  /** Fixed output width of `embeddingModel`; pgvector columns depend on it. */
  embeddingDimensions?: number;
  configured: boolean;
  supportsChat: boolean;
  supportsEmbeddings: boolean;
}

export interface ChatCapableProvider {
  readonly id: string;
  readonly label: string;
  readonly chatModel: string;
  isConfigured(): boolean;
  generate(
    systemInstruction: string,
    messages: ChatMessageInput[],
    options?: GenerateOptions
  ): Promise<string>;
}

export interface EmbeddingCapableProvider {
  readonly id: string;
  readonly label: string;
  readonly embeddingModel: string;
  readonly embeddingDimensions: number;
  isConfigured(): boolean;
  embed(text: string, timeoutMs?: number): Promise<number[]>;
}

export type AnyProvider = Partial<ChatCapableProvider> &
  Partial<EmbeddingCapableProvider> & {
    readonly id: string;
    readonly label: string;
    isConfigured(): boolean;
  };

/** Thrown when every configured provider failed; carries the per-provider causes. */
export class AllProvidersFailedError extends Error {
  readonly attempts: Array<{ provider: string; error: string }>;

  constructor(operation: string, attempts: Array<{ provider: string; error: string }>) {
    const detail = attempts.map((a) => `${a.provider}: ${a.error}`).join(" | ");
    super(
      attempts.length === 0
        ? `No AI provider is configured for ${operation}. Set at least one of GEMINI_API_KEY, OPENROUTER_API_KEY, GROQ_API_KEY, NVIDIA_API_KEY, OPENAI_API_KEY, or CUSTOM_AI_API_KEY.`
        : `All AI providers failed for ${operation}. ${detail}`
    );
    this.name = "AllProvidersFailedError";
    this.attempts = attempts;
  }
}
