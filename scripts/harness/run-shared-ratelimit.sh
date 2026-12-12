#!/usr/bin/env bash
# Proves the rate limit is shared across server processes: 5 requests to one
# server, restart it, then 6 more. The limit is 10 per minute, so the 11th
# request must be refused by the second process.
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
ps -eo pid,comm | awk '$2=="next-server"{print $1}' | xargs -r kill 2>/dev/null; sleep 1
python3 $H/ensure-postgres.py >/dev/null 2>&1 || { echo "PostgreSQL did not start"; exit 1; }
"$POSTGREST_BIN" $H/postgrest.conf > /tmp/postgrest.log 2>&1 & PGR=$!
python3 $H/supabase-proxy.py 3000 http://127.0.0.1:3001 & PRX=$!
python3 $H/lexical-embedder.py 8787 & EMB=$!
export NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:3000 SUPABASE_SERVICE_ROLE_KEY="$JWT"
export CUSTOM_AI_API_KEY=local-harness CUSTOM_AI_BASE_URL=http://127.0.0.1:8787/v1
export CUSTOM_AI_EMBEDDING_MODEL=lexical-hash-768 CUSTOM_AI_EMBEDDING_DIMENSIONS=768 EMBEDDING_PROVIDER=custom
sleep 3
# A fresh client identity per run, so earlier runs cannot affect this count.
IP="10.$((RANDOM % 200)).$((RANDOM % 200)).7"
B=http://127.0.0.1:3200
body='{"sourceCode":"contract A { uint256 public x; function set(uint256 v) external { x = v; } }"}'
run_batch() { for i in $(seq 1 $1); do curl -s -o /dev/null -w "%{http_code} " -X POST $B/api/analyze -H 'content-type: application/json' -H "x-forwarded-for: $IP" -d "$body"; done; echo; }

start_server() { npx next start -p 3200 > /tmp/shared-rl-$1.log 2>&1 & echo $!; }
S1=$(start_server 1); sleep 7; echo "process 1, 5 requests:"; run_batch 5
kill $S1 2>/dev/null; ps -eo pid,comm | awk '$2=="next-server"{print $1}' | xargs -r kill 2>/dev/null; sleep 2
S2=$(start_server 2); sleep 7; echo "process 2 (restarted), 6 requests (11th overall must be 429):"; run_batch 6
ps -eo pid,comm | awk '$2=="next-server"{print $1}' | xargs -r kill 2>/dev/null
kill $EMB $PGR $PRX 2>/dev/null; wait 2>/dev/null
