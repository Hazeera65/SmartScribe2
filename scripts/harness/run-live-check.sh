#!/usr/bin/env bash
# Local end-to-end check: real PostgreSQL + pgvector (via PostgREST) + the real
# seeder and retrieval code. Embeddings come from the OFFLINE lexical stand-in,
# so this verifies wiring, not semantic retrieval quality.
#
# Requires: a PostgreSQL with pgvector and the schema applied, POSTGREST binary
# at $POSTGREST_BIN (default /tmp/postgrest), and PGDATA socket at /tmp/pgdata.
set -u
cd "$(dirname "$0")/../.."
H=scripts/harness
POSTGREST_BIN=${POSTGREST_BIN:-/tmp/postgrest}

JWT=$(python3 - <<'PY'
import hmac, hashlib, base64, json
def b64(b): return base64.urlsafe_b64encode(b).rstrip(b"=").decode()
secret = b"local-harness-secret-at-least-32-characters-long"
h = b64(json.dumps({"alg":"HS256","typ":"JWT"}).encode())
p = b64(json.dumps({"role":"postgres"}).encode())
s = b64(hmac.new(secret, f"{h}.{p}".encode(), hashlib.sha256).digest())
print(f"{h}.{p}.{s}")
PY
)

python3 $H/ensure-postgres.py >/dev/null 2>&1 || { echo "PostgreSQL did not start"; exit 1; }
python3 $H/lexical-embedder.py 8787 & EMB=$!
"$POSTGREST_BIN" $H/postgrest.conf > /tmp/postgrest.log 2>&1 & PGR=$!
python3 $H/supabase-proxy.py 3000 http://127.0.0.1:3001 & PRX=$!
sleep 4

export NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:3000
export SUPABASE_SERVICE_ROLE_KEY="$JWT"
export CUSTOM_AI_API_KEY=local-harness
export CUSTOM_AI_BASE_URL=http://127.0.0.1:8787/v1
export CUSTOM_AI_EMBEDDING_MODEL=lexical-hash-768
export CUSTOM_AI_EMBEDDING_DIMENSIONS=768
export EMBEDDING_PROVIDER=custom

echo "== validate:kb"; npx tsx scripts/validate-kb.ts; echo "exit=$?"
echo "== seed:kb"; npx tsx scripts/seed-knowledge-base.ts; echo "exit=$?"
echo "== retrieval + pipeline"; npx tsx $H/retrieve-check.ts; echo "exit=$?"
RAG_EVAL_EMBEDDER="lexical-hash-768 (offline stand-in, not semantic)" RAG_EVAL_OUT=eval/results/rag-lexical-prod-threshold.md npx tsx $H/retrieval-eval.ts >/dev/null; echo "eval prod threshold exit=$?"
RAG_EVAL_THRESHOLD=0 RAG_EVAL_EMBEDDER="lexical-hash-768 (offline stand-in, not semantic)" RAG_EVAL_OUT=eval/results/rag-lexical-ranking-only.md npx tsx $H/retrieval-eval.ts >/dev/null; echo "eval ranking-only exit=$?"

kill $EMB $PGR $PRX 2>/dev/null
wait 2>/dev/null
