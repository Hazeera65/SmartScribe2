#!/usr/bin/env bash
# Starts the local stack, the BUILT Next.js server, and exercises the HTTP API.
# LLM calls are not configured here, so AI-dependent paths are checked for
# graceful degradation, not for model output.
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
python3 $H/lexical-embedder.py 8787 & EMB=$!
"$POSTGREST_BIN" $H/postgrest.conf > /tmp/postgrest.log 2>&1 & PGR=$!
python3 $H/supabase-proxy.py 3000 http://127.0.0.1:3001 & PRX=$!
export NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:3000 SUPABASE_SERVICE_ROLE_KEY="$JWT"
export CUSTOM_AI_API_KEY=local-harness CUSTOM_AI_BASE_URL=http://127.0.0.1:8787/v1
export CUSTOM_AI_EMBEDDING_MODEL=lexical-hash-768 CUSTOM_AI_EMBEDDING_DIMENSIONS=768 EMBEDDING_PROVIDER=custom
sleep 3
npx next start -p 3100 > /tmp/next.log 2>&1 & NXT=$!
sleep 8

B=http://127.0.0.1:3100
REENT=$(python3 -c "import json;print(json.dumps(open('eval/contracts/reentrancy.sol').read()))")
echo "== GET /api/health"; curl -s $B/api/health | head -c 600; echo
echo "== POST /api/analyze (reentrancy.sol)"
curl -s -X POST $B/api/analyze -H 'content-type: application/json' -d "{\"sourceCode\": $REENT}" -o /tmp/analyze.json -w "status=%{http_code}\n"
python3 -c "
import json; d=json.load(open('/tmp/analyze.json'))
print('findings:', [(f['swcId'], f['line']) for f in d.get('findings',[])])
print('retrieved:', [r['id'] for r in d.get('retrievedContext',[])])
print('returns sourceCode:', 'sourceCode' in d, '| engine:', d.get('meta',{}).get('engine'))"
echo "== POST /api/summary (reentrancy.sol, no AI)"
curl -s -X POST $B/api/summary -H 'content-type: application/json' -d "{\"sourceCode\": $REENT, \"narrative\": false}" -o /tmp/summary.json -w "status=%{http_code}\n"
python3 -c "
import json; d=json.load(open('/tmp/summary.json'))
print('contract:', d.get('contractName'), '| narrative:', d.get('narrative',{}).get('source'))
print('matrix roles:', d.get('permissionMatrix',{}).get('roles'))"
echo "== POST /api/correct (no LLM configured: expect a graceful error)"
curl -s -X POST $B/api/correct -H 'content-type: application/json' -d "{\"sourceCode\": $REENT}" -w "\nstatus=%{http_code}\n" | tail -c 400; echo
echo "== POST /api/summary with a bad body (expect 400)"
curl -s -X POST $B/api/summary -H 'content-type: application/json' -d '{"sourceCode": ""}' -w "\nstatus=%{http_code}\n" | tail -c 300; echo

echo "== GET /api/dashboard before a new analysis"; curl -s $B/api/dashboard -o /tmp/dash0.json -w "status=%{http_code}\n"; python3 -c "import json;d=json.load(open('/tmp/dash0.json'));print('configured:',d.get('configured'),'analyses:',d.get('totals',{}).get('analyses'))"
echo "== POST /api/analyze persists a row; dashboard after"; curl -s -X POST $B/api/analyze -H 'content-type: application/json' -d "{\"sourceCode\": $REENT}" -o /dev/null -w "status=%{http_code}\n"; sleep 3
curl -s $B/api/dashboard -o /tmp/dash1.json; python3 -c "
import json;d=json.load(open('/tmp/dash1.json'))
print('analyses now:',d['totals']['analyses'],'| risk:',d['riskDistribution'])
print('recent:',[(r['contract_name'],r['finding_count']) for r in d['recent'][:2]])"
echo "== POST /api/chat with summary and correction context (expect 503, not 400)"
curl -s -X POST $B/api/chat -H 'content-type: application/json' -d "{\"messages\":[{\"role\":\"user\",\"content\":\"What is the risk?\"}],\"contractContext\":{\"sourceCode\":$REENT,\"summary\":{\"contractName\":\"X\"},\"correction\":{\"counts\":{\"resolved\":1}}}}" -o /tmp/chat.json -w "status=%{http_code}\n"; head -c 140 /tmp/chat.json; echo
echo "== rate limit: 12 rapid /api/analyze calls (limit 10/min)"
for i in $(seq 1 12); do curl -s -o /dev/null -w "%{http_code} " -X POST $B/api/analyze -H 'content-type: application/json' -d '{"sourceCode":"contract A {}"}'; done; echo
ps -eo pid,comm | awk '$2=="next-server"{print $1}' | xargs -r kill 2>/dev/null; sleep 1
kill $NXT $EMB $PGR $PRX 2>/dev/null; wait 2>/dev/null
