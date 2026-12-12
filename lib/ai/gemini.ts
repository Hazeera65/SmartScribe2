import { postJSON, DEFAULT_TIMEOUT_MS } from "./http";
import type {
  ChatCapableProvider,
  ChatMessageInput,
  EmbeddingCapableProvider,
  GenerateOptions,
} from "./types";

const API_BASE = "https://generativelanguage.googleapis.com/v1beta";

/**
 * Gemini via its REST API rather than @google/generative-ai.
 *
 * Using fetch for every provider means one timeout mechanism, one error
 * shape, and one thing to mock in tests — the SDK would need its own handling
 * for all three, and its transport isn't abortable the way the waterfall needs.
 */
export class GeminiProvider implements ChatCapableProvider, EmbeddingCapableProvider {
  readonly id = "gemini";
  readonly label = "Google Gemini";

  get chatModel(): string {
    return process.env.GEMINI_MODEL?.trim() || "gemini-flash-latest";
  }

  get embeddingModel(): string {
    return process.env.GEMINI_EMBEDDING_MODEL?.trim() || "text-embedding-004";
  }

  /** text-embedding-004 is fixed at 768; keep in sync with supabase/schema.sql. */
  get embeddingDimensions(): number {
    const raw = process.env.GEMINI_EMBEDDING_DIMENSIONS;
    const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
    return Number.isFinite(parsed) ? parsed : 768;
  }

  private apiKey(): string | undefined {
    return process.env.GEMINI_API_KEY?.trim() || undefined;
  }

  isConfigured(): boolean {
    return Boolean(this.apiKey());
  }

  async generate(
    systemInstruction: string,
    messages: ChatMessageInput[],
    options: GenerateOptions = {}
  ): Promise<string> {
    if (!this.isConfigured()) throw new Error("GEMINI_API_KEY is not set.");

    const generationConfig: Record<string, unknown> = {
      temperature: options.temperature ?? 0.2,
    };
    if (options.json) {
      generationConfig.responseMimeType = "application/json";
      generationConfig.responseJsonSchema = {
        type: "object",
        properties: {
          contractName: { type: ["string", "null"] },
          overallRisk: { type: "string" },
          summary: { type: "string" },
          findings: { type: "array", items: { type: "object" } },
          gasOptimizations: { type: "array", items: { type: "object" } },
        },
        required: ["contractName", "overallRisk", "summary", "findings", "gasOptimizations"],
      };
    }
    if (options.maxTokens) generationConfig.maxOutputTokens = options.maxTokens;

    const data = await postJSON<any>(
      `${API_BASE}/models/${this.chatModel}:generateContent`,
      {
        system_instruction: { parts: [{ text: systemInstruction }] },
        contents: messages.map((m) => ({
          role: m.role === "assistant" ? "model" : "user",
          parts: [{ text: m.content }],
        })),
        generationConfig,
      },
      { "x-goog-api-key": this.apiKey()! },
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    );

    const candidate = data?.candidates?.[0];

    // A safety block returns a candidate with a finishReason and no parts;
    // reported explicitly so it isn't mistaken for an empty/broken response.
    if (candidate?.finishReason === "SAFETY") {
      throw new Error("Gemini blocked the response for safety reasons.");
    }

    const text = candidate?.content?.parts
      ?.map((p: any) => p?.text ?? "")
      .join("")
      .trim();

    if (!text) throw new Error("Gemini returned an empty completion.");
    return text;
  }

  async embed(text: string, timeoutMs: number = DEFAULT_TIMEOUT_MS): Promise<number[]> {
    if (!this.isConfigured()) throw new Error("GEMINI_API_KEY is not set.");

    const data = await postJSON<any>(
      `${API_BASE}/models/${this.embeddingModel}:embedContent`,
      {
        model: `models/${this.embeddingModel}`,
        content: { parts: [{ text }] },
      },
      { "x-goog-api-key": this.apiKey()! },
      timeoutMs
    );

    const vector = data?.embedding?.values;
    if (!Array.isArray(vector)) throw new Error("Gemini returned no embedding vector.");
    return vector as number[];
  }
}
