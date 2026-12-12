import { NextResponse } from "next/server";
import {
  activeEmbeddingProvider,
  configuredChatProviderIds,
  hasChatProvider,
  providerSummary,
} from "@/lib/ai";
import { isSupabaseConfigured } from "@/lib/supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Configuration readiness probe.
 *
 * Reports only whether each provider is CONFIGURED — never key values, never
 * a key prefix. The deterministic layer (Solhint + solc-js + AST detectors)
 * has no external dependencies, so the service is "degraded", not "down",
 * when the AI or RAG providers are missing: analysis still returns real
 * findings.
 */
export async function GET() {
  const providers = providerSummary();
  const chatProviders = configuredChatProviderIds();
  const embedding = activeEmbeddingProvider();
  const aiReady = hasChatProvider();

  const supabaseConfigured = isSupabaseConfigured();

  return NextResponse.json(
    {
      status: aiReady ? "ok" : "degraded",

      capabilities: {
        staticAnalysis: true,
        astDetectors: true,
        aiReasoning: aiReady,
        ragRetrieval: supabaseConfigured && embedding !== null,
        fetchByAddress: Boolean(process.env.ETHERSCAN_API_KEY),
      },

      ai: {
        // Waterfall order: the first entry answers, later ones take over if it
        // fails. Override with AI_PROVIDER_ORDER.
        chatWaterfall: chatProviders,
        embeddingProvider: embedding
          ? {
              id: embedding.id,
              model: embedding.embeddingModel,
              dimensions: embedding.embeddingDimensions,
            }
          : null,
        providers: providers.map((p) => ({
          id: p.id,
          label: p.label,
          configured: p.configured,
          supportsChat: p.supportsChat,
          supportsEmbeddings: p.supportsEmbeddings,
          // Model ids are configuration, not secrets, and knowing which model
          // answered is essential when comparing analyses.
          chatModel: p.configured ? p.chatModel : undefined,
          embeddingModel: p.configured ? p.embeddingModel : undefined,
          embeddingDimensions: p.configured ? p.embeddingDimensions : undefined,
        })),
      },

      storage: { supabase: supabaseConfigured },

      note: aiReady
        ? undefined
        : "No AI provider configured. Analysis runs deterministic-only (Solhint + AST detectors). " +
          "Set any of GEMINI_API_KEY, OPENROUTER_API_KEY, GROQ_API_KEY, NVIDIA_API_KEY, OPENAI_API_KEY, or CUSTOM_AI_API_KEY.",

      timestamp: new Date().toISOString(),
    },
    { status: 200 }
  );
}
