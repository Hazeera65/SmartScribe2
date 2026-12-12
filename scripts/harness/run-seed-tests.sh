#!/usr/bin/env bash
# Seeder behaviour against a real database:
#   1. seeding twice is idempotent (row counts unchanged)
#   2. a wrong embedding width stops the run before anything is written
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
export NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:3000 SUPABASE_SERVICE_ROLE_KEY="$JWT"
export CUSTOM_AI_API_KEY=local-harness CUSTOM_AI_BASE_URL=http://127.0.0.1:8787/v1
export CUSTOM_AI_EMBEDDING_MODEL=lexical-hash-768 CUSTOM_AI_EMBEDDING_DIMENSIONS=768 EMBEDDING_PROVIDER=custom

counts() {
  python3 - <<'PY'
import pgserver
db = pgserver.get_server("/tmp/pgdata", cleanup_mode=None)
r = db.psql("select (select count(*) from kb_records) || ' records, ' || (select count(*) from kb_chunks) || ' chunks, ' || (select count(*) from kb_chunks where record_id='kb-swc-107-reentrancy') || ' chunks for SWC-107';")
print(r.strip().splitlines()[2].strip())
PY
}

echo "== first seed"; npx tsx scripts/seed-knowledge-base.ts >/tmp/seed1.log 2>&1; echo "exit=$?"; tail -2 /tmp/seed1.log | head -1; echo "db: $(counts 2>/dev/null)"
echo "== second seed (idempotency)"; npx tsx scripts/seed-knowledge-base.ts >/tmp/seed2.log 2>&1; echo "exit=$?"; tail -2 /tmp/seed2.log | head -1; echo "db: $(counts 2>/dev/null)"
echo "== wrong dimension (declared 1024, embedder returns 768)"
CUSTOM_AI_EMBEDDING_DIMENSIONS=1024 npx tsx scripts/seed-knowledge-base.ts >/tmp/seed3.log 2>&1; echo "exit=$?"
grep -m1 "expected 1024" /tmp/seed3.log || grep -m1 -i "dimension" /tmp/seed3.log
echo "db after failed run: $(counts 2>/dev/null)"

kill $EMB $PGR $PRX 2>/dev/null; wait 2>/dev/null
