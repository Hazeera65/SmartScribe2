import { postJSON, DEFAULT_TIMEOUT_MS } from "./http";
import type {
  ChatCapableProvider,
  ChatMessageInput,
  EmbeddingCapableProvider,
  GenerateOptions,
} from "./types";

/**
 * One adapter for every OpenAI-compatible endpoint.
 *
 * Groq, NVIDIA NIM, OpenAI, OpenRouter, Together, DeepSeek, Fireworks, vLLM
 * and Ollama all speak the same `/chat/completions` and `/embeddings` shapes,
 * so supporting "any other API key" is a matter of pointing a base URL at it
 * rather than writing another client.
 */
export interface OpenAICompatibleConfig {
  id: string;
  label: string;
  baseUrl: string;
  apiKeyEnv: string;
  chatModel: string;
  /** Omit for providers that don't serve embeddings (e.g. Groq). */
  embeddingModel?: string;
  embeddingDimensions?: number;
  /** Whether `response_format: {type: "json_object"}` is understood. */
  supportsJsonMode?: boolean;
  extraHeaders?: Record<string, string>;
}

export class OpenAICompatibleProvider
  implements ChatCapableProvider, Partial<EmbeddingCapableProvider>
{
  readonly id: string;
  readonly label: string;
  readonly chatModel: string;
  readonly embeddingModel: string;
  readonly embeddingDimensions: number;

  private readonly config: OpenAICompatibleConfig;

  constructor(config: OpenAICompatibleConfig) {
    this.config = config;
    this.id = config.id;
    this.label = config.label;
    this.chatModel = config.chatModel;
    this.embeddingModel = config.embeddingModel ?? "";
    this.embeddingDimensions = config.embeddingDimensions ?? 0;
  }

  private apiKey(): string | undefined {
    return process.env[this.config.apiKeyEnv]?.trim() || undefined;
  }

  isConfigured(): boolean {
    return Boolean(this.apiKey());
  }

  get supportsEmbeddings(): boolean {
    return Boolean(this.config.embeddingModel);
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.apiKey()}`,
      ...(this.config.extraHeaders ?? {}),
    };
  }

  async generate(
    systemInstruction: string,
    messages: ChatMessageInput[],
    options: GenerateOptions = {}
  ): Promise<string> {
    if (!this.isConfigured()) {
      throw new Error(`${this.config.apiKeyEnv} is not set.`);
    }

    const body: Record<string, unknown> = {
      model: this.chatModel,
      messages: [
        { role: "system", content: systemInstruction },
        ...messages.map((m) => ({
          role: m.role === "assistant" ? "assistant" : "user",
          content: m.content,
        })),
      ],
      temperature: options.temperature ?? 0.2,
    };

    if (options.maxTokens) body.max_tokens = options.maxTokens;

    // Only sent where the provider advertises support: an endpoint that
    // doesn't know the field rejects the whole request with a 400, which
    // would knock a working provider out of the waterfall for no reason.
    // extractJSON() is the backstop everywhere else.
    if (options.json && this.config.supportsJsonMode) {
      body.response_format = { type: "json_object" };
    }

    const data = await postJSON<any>(
      `${this.config.baseUrl}/chat/completions`,
      body,
      this.headers(),
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    );

    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || content.length === 0) {
      throw new Error("Provider returned an empty completion.");
    }
    return content;
  }

  async embed(text: string, timeoutMs: number = DEFAULT_TIMEOUT_MS): Promise<number[]> {
    if (!this.config.embeddingModel) {
      throw new Error(`${this.label} does not provide an embeddings endpoint.`);
    }
    if (!this.isConfigured()) {
      throw new Error(`${this.config.apiKeyEnv} is not set.`);
    }

    const body: Record<string, unknown> = {
      model: this.config.embeddingModel,
      input: text,
    };

    // NVIDIA's retrieval embedding models require input_type to distinguish a
    // stored passage from a search query; they 400 without it.
    if (this.config.id === "nvidia") {
      body.input_type = "query";
      body.encoding_format = "float";
    }

    const data = await postJSON<any>(
      `${this.config.baseUrl}/embeddings`,
      body,
      this.headers(),
      timeoutMs
    );

    const vector = data?.data?.[0]?.embedding;
    if (!Array.isArray(vector)) {
      throw new Error("Provider returned no embedding vector.");
    }
    return vector as number[];
  }
}
