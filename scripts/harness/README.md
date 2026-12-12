# Local live harness

These scripts run the project against a **real PostgreSQL + pgvector** database,
through PostgREST, using the real seeder, real retrieval code, and the real built
Next.js server. Only the embedding model is replaced.

## What is real and what is replaced

| Part | Real? |
|---|---|
| PostgreSQL 16 + pgvector 0.6 (via the `pgserver` PyPI package) | Yes |
| `supabase/schema.sql`, the `match_vulnerabilities` RPC, HNSW index | Yes |
| PostgREST 12.2.3 (Supabase REST layer) | Yes, behind a small path proxy |
| Seeder, retrieval, compiler-version filter, analysis pipeline, HTTP routes | Yes |
| **Embedding model** | **No.** `lexical-embedder.py` is a deterministic feature-hashing stand-in. It is not semantic. |
| **LLM** (Gemini, Groq, NVIDIA, OpenAI) | **Not called.** No keys are configured. The AI paths are checked for graceful failure only. |

Retrieval numbers from the stand-in are a *lexical baseline*. They do not measure
semantic retrieval quality. Run the same scripts with your real embedding key to
measure that.

## Running it

Prerequisites: Python 3.12 with `pip install pgserver --break-system-packages`,
a PostgREST binary (`POSTGREST_BIN`, default `/tmp/postgrest`), and the
`pgserver` data directory at `/tmp/pgdata` with `supabase/schema.sql` applied.

```bash
bash scripts/harness/run-live-check.sh   # validate, seed, retrieval, pipeline, labelled eval
bash scripts/harness/run-seed-tests.sh   # idempotency and dimension-guard checks
npm run build && bash scripts/harness/run-live-api.sh   # HTTP routes, rate limit
```

## Running against your real Supabase and embedding model

Set these in `.env` and skip the stand-in:

```
NEXT_PUBLIC_SUPABASE_URL=https://<your-project>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<service role key>
GEMINI_API_KEY=<key>          # gives embeddings (768 dims) and chat
```

Then run `npm run validate:kb`, `npm run seed:kb`, and
`RAG_EVAL_EMBEDDER="gemini text-embedding-004" npx tsx scripts/harness/retrieval-eval.ts`.
Re-tune the similarity threshold from the results: the 0.72 default was not calibrated
against a real model here.
