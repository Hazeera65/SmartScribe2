#!/usr/bin/env bash
# Starts the local database stack and runs the database feature checks.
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
"$POSTGREST_BIN" $H/postgrest.conf > /tmp/postgrest.log 2>&1 & PGR=$!
python3 $H/supabase-proxy.py 3000 http://127.0.0.1:3001 & PRX=$!
sleep 4
export NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:3000 SUPABASE_SERVICE_ROLE_KEY="$JWT"
npx tsx $H/db-history-check.ts; RC=$?
kill $PGR $PRX 2>/dev/null; wait 2>/dev/null
exit $RC
