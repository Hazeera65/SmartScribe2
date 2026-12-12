#!/usr/bin/env bash
# Starts the local stack, a mock RPC that serves a known owner, and the built server
# (allowed chain 11155111, RPC_URL_11155111 set), then runs the wallet checks.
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
# The Anvil test key #0 is the owner the mock RPC reports (publicly known test key, no funds).
MOCK_OWNER=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 python3 $H/mock-rpc.py 8899 & RPC=$!
export NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:3000 SUPABASE_SERVICE_ROLE_KEY="$JWT"
export CUSTOM_AI_API_KEY=local-harness CUSTOM_AI_BASE_URL=http://127.0.0.1:8787/v1
export CUSTOM_AI_EMBEDDING_MODEL=lexical-hash-768 CUSTOM_AI_EMBEDDING_DIMENSIONS=768 EMBEDDING_PROVIDER=custom
export APP_URL=http://127.0.0.1:3500 TRUST_PROXY=true COOKIE_SECURE=false SIWE_CHAIN_IDS=11155111 RPC_URL_11155111=http://127.0.0.1:8899
npx next start -p 3500 > /tmp/siwe-http.log 2>&1 &
sleep 8
npx tsx $H/siwe-check.ts; RC=$?
ps -eo pid,comm | awk '$2=="next-server"{print $1}' | xargs -r kill 2>/dev/null
kill $PGR $PRX $EMB $RPC 2>/dev/null; wait 2>/dev/null
exit $RC
