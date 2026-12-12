/**
 * Seeds the knowledge base into Supabase (pgvector).
 *
 *   npm run validate:kb   # must pass first
 *   npm run seed:kb
 *
 * Pipeline: load -> validate -> normalize -> de-duplicate -> chunk -> embed ->
 * upsert records and chunks -> remove stale chunks -> write a failure report.
 *
 * - Embedding runs with a bounded number of concurrent requests. Each chunk is
 *   one embedding call, because the provider adapters expose single-text embedding.
 * - Transient failures (rate limits, 5xx, timeouts) are retried with exponential backoff.
 * - A record is written only when ALL of its chunks embedded. A partly embedded
 *   record would retrieve with a different profile than its siblings, so it is
 *   reported as failed instead.
 * - Upserts are keyed by id and (record_id, chunk_index), so re-running is safe.
 * - The vector width must match supabase/schema.sql. Mismatches stop the run.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { embedText, activeEmbeddingProvider } from "../lib/ai";
import { getSupabaseAdmin } from "../lib/supabase";
import { chunkRecord, type KbChunk } from "../lib/kb/chunk";
import type { KnowledgeRecord } from "../lib/kb/schema";
import { loadDataset } from "./kb/load";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "../.env.local") });
dotenv.config({ path: path.join(__dirname, "../.env") });

const CONCURRENCY = Number(process.env.KB_EMBED_CONCURRENCY ?? 4);
const MAX_ATTEMPTS = 5;
const FAILURE_REPORT = path.join(__dirname, "output/kb-seed-failures.json");

/** Env var prefix per provider. Custom endpoints use CUSTOM_AI_*, not CUSTOM_*. */
function dimensionsEnvPrefix(providerId: string): string {
  return providerId === "custom" ? "CUSTOM_AI" : providerId.toUpperCase();
}

function isTransient(message: string): boolean {
  return /429|rate limit|quota|too many requests|timed? ?out|abort|5\d\d|ECONNRESET|fetch failed/i.test(message);
}

async function embedWithRetry(text: string): Promise<Awaited<ReturnType<typeof embedText>>> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await embedText(text);
    } catch (err) {
      lastError = err;
      const message = (err as Error).message;
      if (!isTransient(message) || attempt === MAX_ATTEMPTS) break;
      const delay = 1000 * 2 ** (attempt - 1);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastError;
}

/** Runs `task` over `items` with at most `limit` in flight. */
async function mapPool<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>): Promise<Array<PromiseSettledResult<R>>> {
  const results: Array<PromiseSettledResult<R>> = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      try {
        results[index] = { status: "fulfilled", value: await task(items[index]) };
      } catch (reason) {
        results[index] = { status: "rejected", reason };
      }
    }
  });
  await Promise.all(workers);
  return results;
}

function recordRow(r: KnowledgeRecord) {
  return {
    id: r.id,
    name: r.name,
    category: r.category,
    swc_id: r.swcId,
    cwe_id: r.cweId,
    severity: r.severity,
    detection: r.detection,
    metadata: {
      vulnerabilityType: r.category,
      swcId: r.swcId,
      cweId: r.cweId,
      severity: r.severity,
      detection: r.detection,
      compilerRange: r.compilerRange,
      fixedIn: r.fixedIn,
      sourceName: r.source.name,
      sourceUrl: r.source.url,
      verificationStatus: r.verification.status,
    },
    data: r,
    updated_at: new Date().toISOString(),
  };
}

async function main() {
  const provider = activeEmbeddingProvider();
  if (!provider) {
    console.error(
      "No embedding provider is configured.\n" +
        "Set one of GEMINI_API_KEY, NVIDIA_API_KEY, OPENAI_API_KEY, or CUSTOM_AI_API_KEY\n" +
        "(Groq does not serve an embeddings API), then re-run."
    );
    process.exit(1);
  }
  console.log(`Embedding provider: ${provider.id} (${provider.embeddingModel}, ${provider.embeddingDimensions} dims)`);
  console.log(`Ensure supabase/schema.sql declares vector(${provider.embeddingDimensions}).\n`);

  const data = loadDataset();
  if (data.problems.length > 0) {
    console.error(`Refusing to seed: ${data.problems.length} validation problem(s). Run "npm run validate:kb".`);
    process.exit(1);
  }
  console.log(`Loaded ${data.records.length} valid records (${data.duplicates.length} duplicate(s) dropped).`);

  const chunksByRecord = new Map<string, KbChunk[]>();
  for (const r of data.records) chunksByRecord.set(r.id, chunkRecord(r));
  const allChunks = [...chunksByRecord.values()].flat();
  console.log(`Embedding ${allChunks.length} chunk(s) with concurrency ${CONCURRENCY}...`);

  const embedded = await mapPool(allChunks, CONCURRENCY, async (chunk) => {
    const e = await embedWithRetry(chunk.content);
    if (e.vector.length !== provider.embeddingDimensions) {
      throw new Error(
        `expected ${provider.embeddingDimensions} dimensions, got ${e.vector.length}. Set ${dimensionsEnvPrefix(provider.id)}_EMBEDDING_DIMENSIONS to the real width.`
      );
    }
    return { chunk, embedding: e };
  });

  const failedRecords = new Map<string, string[]>();
  const vectors = new Map<string, Array<{ chunk: KbChunk; vector: number[] }>>();
  embedded.forEach((result, i) => {
    const chunk = allChunks[i];
    if (result.status === "rejected") {
      const msg = (result.reason as Error).message;
      failedRecords.set(chunk.recordId, [...(failedRecords.get(chunk.recordId) ?? []), `${chunk.kind}: ${msg}`]);
      if (/expected \d+ dimensions/i.test(msg)) {
        console.error(`\n${msg}\nEdit supabase/schema.sql to match, re-run it, then re-seed (this DROPS existing rows).`);
        process.exit(1);
      }
      return;
    }
    const list = vectors.get(chunk.recordId) ?? [];
    list.push({ chunk, vector: result.value.embedding.vector });
    vectors.set(chunk.recordId, list);
  });

  const supabase = getSupabaseAdmin();
  let written = 0;

  for (const r of data.records) {
    if (failedRecords.has(r.id)) continue;
    const recordChunks = (vectors.get(r.id) ?? []).sort((a, b) => a.chunk.index - b.chunk.index);
    const { error: recErr } = await supabase.from("kb_records").upsert(recordRow(r), { onConflict: "id" });
    if (recErr) {
      failedRecords.set(r.id, [`upsert record: ${recErr.message}`]);
      continue;
    }
    const chunkRows = recordChunks.map(({ chunk, vector }) => ({
      record_id: r.id,
      chunk_index: chunk.index,
      chunk_kind: chunk.kind,
      content: chunk.content,
      embedding: vector,
      metadata: {
        ...recordRow(r).metadata,
        chunkKind: chunk.kind,
        embeddingProvider: provider.id,
        embeddingModel: provider.embeddingModel,
        embeddingDimensions: provider.embeddingDimensions,
      },
    }));
    const { error: chunkErr } = await supabase
      .from("kb_chunks")
      .upsert(chunkRows, { onConflict: "record_id,chunk_index" });
    if (chunkErr) {
      failedRecords.set(r.id, [`upsert chunks: ${chunkErr.message}`]);
      continue;
    }
    // Remove chunks left over from an earlier, longer version of this record.
    await supabase.from("kb_chunks").delete().eq("record_id", r.id).gte("chunk_index", recordChunks.length);
    written++;
  }

  fs.mkdirSync(path.dirname(FAILURE_REPORT), { recursive: true });
  const failures = [...failedRecords.entries()].map(([recordId, errors]) => ({ recordId, errors }));
  fs.writeFileSync(FAILURE_REPORT, JSON.stringify({ generatedAt: new Date().toISOString(), failures }, null, 2));

  console.log(`\nDone. ${written} record(s) written, ${failures.length} failed.`);
  if (failures.length > 0) console.log(`Failure details: ${path.relative(process.cwd(), FAILURE_REPORT)}`);
  if (written > 0) console.log("Run `ANALYZE kb_chunks;` in Supabase to refresh index statistics.");
  process.exit(failures.length > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
