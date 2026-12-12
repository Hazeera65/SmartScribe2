import { getSupabaseAdmin } from "./supabase";
import { embedText } from "./ai";
import { recordAppliesToPragma } from "./kb/versions";
import type { RetrievedVulnerability } from "@/types/analysis";

const DEFAULT_MATCH_COUNT = 5;
const DEFAULT_SIMILARITY_THRESHOLD = 0.72;
/** Over-fetch so compiler-version filtering can drop records without starving the result. */
const OVERFETCH_FACTOR = 2;

export interface RetrievalOutcome {
  results: RetrievedVulnerability[];
  /** Why retrieval returned nothing, when it did. Surfaced by /api/health. */
  skippedReason?: string;
  providerId?: string;
  /** Records dropped because their affected compiler range excludes this contract's pragma. */
  excludedByCompiler?: number;
}

function pragmaOf(sourceCode: string): string | null {
  const match = sourceCode.match(/pragma\s+solidity\s+([^;]+);/);
  return match ? match[1].trim() : null;
}

/**
 * Embeds the contract and asks Supabase (pgvector) for similar known
 * vulnerabilities via the `match_vulnerabilities` RPC in supabase/schema.sql.
 *
 * Never throws. RAG context is one input to the reasoning stage, not a hard
 * dependency: an unseeded knowledge base, a missing key, or a Supabase outage
 * must degrade to "no precedents" so the detectors and the model still answer.
 */
export async function retrieveWithDiagnostics(
  sourceCode: string,
  matchCount = DEFAULT_MATCH_COUNT,
  threshold = DEFAULT_SIMILARITY_THRESHOLD
): Promise<RetrievalOutcome> {
  let embedding: Awaited<ReturnType<typeof embedText>>;

  try {
    embedding = await embedText(sourceCode);
  } catch (err) {
    return { results: [], skippedReason: `embedding unavailable: ${(err as Error).message}` };
  }

  try {
    const supabase = getSupabaseAdmin();

    const { data, error } = await supabase.rpc("match_vulnerabilities", {
      query_embedding: embedding.vector,
      match_threshold: threshold,
      match_count: matchCount * OVERFETCH_FACTOR,
    });

    if (error) {
      // A dimension mismatch is the one failure worth naming precisely: it
      // means the knowledge base was seeded by a different embedding model
      // than the one now configured, and no amount of retrying fixes it.
      // pgvector reports it as "expected N dimensions, not M".
      const isDimensionMismatch = /expected \d+ dimensions/i.test(error.message);
      const reason = isDimensionMismatch
        ? `embedding dimension mismatch: the knowledge base was seeded with a different model than ` +
          `${embedding.providerId}/${embedding.model} (${embedding.dimensions} dims). ` +
          `Re-seed with 'npm run seed:kb' after setting EMBEDDING_PROVIDER, or restore the original provider. ` +
          `(${error.message})`
        : `supabase rpc failed: ${error.message}`;

      console.error(`[rag] ${reason}`);
      return { results: [], skippedReason: reason, providerId: embedding.providerId };
    }

    // A record whose affected compiler range excludes this contract's pragma is
    // not a precedent for it (e.g. a pre-0.8 overflow record for a ^0.8.20 contract).
    // Records with no range, or an unreadable pragma, are kept.
    const pragma = pragmaOf(sourceCode);
    const rows: RetrievedVulnerability[] = (data ?? []).map((row: any) => ({
      id: String(row.id),
      content: row.content,
      metadata: row.metadata ?? {},
      similarity: row.similarity,
    }));
    const applicable = rows.filter((r: RetrievedVulnerability) =>
      recordAppliesToPragma(r.metadata.compilerRange ?? null, pragma)
    );

    return {
      results: applicable.slice(0, matchCount),
      providerId: embedding.providerId,
      excludedByCompiler: rows.length - applicable.length,
    };
  } catch (err) {
    const reason = `retrieval skipped: ${(err as Error).message}`;
    console.error(`[rag] ${reason}`);
    return { results: [], skippedReason: reason };
  }
}

/** Back-compat wrapper for callers that only need the rows. */
export async function retrieveSimilarVulnerabilities(
  sourceCode: string,
  matchCount = DEFAULT_MATCH_COUNT
): Promise<RetrievedVulnerability[]> {
  return (await retrieveWithDiagnostics(sourceCode, matchCount)).results;
}
