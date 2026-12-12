#!/usr/bin/env bash
# HTTP checks for accounts, per-user data and multi-file bundles, using a cookie jar
# the way a browser keeps the session cookie. Runs against the built server.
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
export MAIL_OUTBOX_DIR="/tmp/harness-outbox-$$" APP_URL="http://127.0.0.1:3400" TRUST_PROXY=true COOKIE_SECURE=false
npx next start -p 3400 > /tmp/auth-api.log 2>&1 &
sleep 8
B=http://127.0.0.1:3400

mail_token() { python3 - "$MAIL_OUTBOX_DIR" "$1" <<'PY'
import glob, json, os, sys
files = sorted(glob.glob(os.path.join(sys.argv[1], "*.json")), key=os.path.getmtime)
if not files:
    sys.exit(1)
m = json.load(open(files[-1]))
if sys.argv[2] not in m["subject"] and sys.argv[2] not in m["text"]:
    sys.exit(1)
print(next(w.split("token=")[1] for w in m["text"].split() if "token=" in w))
PY
}
TAG=$(date +%s)
A_EMAIL="harness-$TAG@example.test"; PW="long-enough-password-1"
JAR=$(mktemp); ANON=$(mktemp)
J='content-type: application/json'
check() { echo "$1: $2"; }

code=$(curl -s -o /tmp/r.json -w "%{http_code}" -c $JAR -X POST $B/api/auth/register -H "$J" -d "{\"email\":\"$A_EMAIL\",\"password\":\"$PW\"}")
check "register" "status=$code $(head -c 120 /tmp/r.json)"
code=$(curl -s -o /dev/null -w "%{http_code}" -X POST $B/api/auth/register -H "$J" -H "x-forwarded-for: 10.0.$TAG.1" -d '{"email":"x","password":"short"}')
check "register rejects a bad email and short password" "status=$code"
code=$(curl -s -o /tmp/m.json -w "%{http_code}" -b $JAR $B/api/auth/me); check "me while signed in" "status=$code $(cat /tmp/m.json | head -c 90)"
code=$(curl -s -o /tmp/d.json -w "%{http_code}" -b $ANON $B/api/dashboard); check "dashboard without a session" "status=$code $(head -c 80 /tmp/d.json)"
code=$(curl -s -o /dev/null -w "%{http_code}" -X POST $B/api/auth/login -H "$J" -d "{\"email\":\"$A_EMAIL\",\"password\":\"wrong-password-here\"}"); check "login with a wrong password" "status=$code"
code=$(curl -s -o /dev/null -w "%{http_code}" -X POST $B/api/auth/login -H 'content-type: text/plain' -d "{\"email\":\"$A_EMAIL\",\"password\":\"$PW\"}"); check "login refuses a non-JSON content type" "status=$code"

# Anonymous analysis is not saved; signed-in analysis is.
ENTRY_JSON=$(python3 -c 'import json;print(json.dumps({"sourceCode":"contract Vault { mapping(address=>uint256) public b; function w(uint256 a) external { (bool ok,)=msg.sender.call{value:a}(\"\"); require(ok); b[msg.sender]-=a; } }"}))')
code=$(curl -s -o /dev/null -w "%{http_code}" -X POST $B/api/analyze -H "$J" -d "$ENTRY_JSON"); check "analyze anonymously" "status=$code"
sleep 2
code=$(curl -s -o /tmp/d0.json -w "%{http_code}" -b $JAR $B/api/dashboard); before=$(python3 -c "import json;print(json.load(open('/tmp/d0.json')).get('totals',{}).get('analyses'))")
code=$(curl -s -o /dev/null -w "%{http_code}" -b $JAR -X POST $B/api/analyze -H "$J" -d "$ENTRY_JSON"); check "analyze while signed in" "status=$code"
sleep 3
code=$(curl -s -o /tmp/d1.json -w "%{http_code}" -b $JAR $B/api/dashboard); after=$(python3 -c "import json;print(json.load(open('/tmp/d1.json')).get('totals',{}).get('analyses'))")
check "saved analyses for this account (before -> after)" "$before -> $after (expect +1 only for the signed-in run)"
python3 -c "import json;d=json.load(open('/tmp/d1.json'));print('vulnerability groups:',[v['swc_id'] for v in d['vulnerabilities']],'| trend rows:',len(d['trend']))"

# Multi-file bundle over HTTP: the entry imports a sibling file and a solmate package.
BUNDLE_JSON=$(python3 - <<'PY'
import json
base = "abstract contract Base { address public owner; constructor(){owner=msg.sender;} modifier onlyOwner(){ require(msg.sender==owner, \"no\"); _; } }"
vault = 'import "./Base.sol";\nimport "solmate/utils/SafeTransferLib.sol";\ncontract Vault is Base { uint256 public total; function setTotal(uint256 v) external onlyOwner { total = v; } }'
print(json.dumps({"sourceCode": vault, "entryFile": "contracts/Vault.sol",
                  "sources": {"contracts/Base.sol": base, "contracts/Vault.sol": vault}, "narrative": False}))
PY
)
code=$(curl -s -o /tmp/s.json -w "%{http_code}" -X POST $B/api/summary -H "$J" -d "$BUNDLE_JSON")
python3 -c "import json;d=json.load(open('/tmp/s.json'));print('multi-file summary: status=$code compileError=',d.get('compileError'),'roles=',d.get('roles'))" 2>/dev/null || echo "multi-file summary: status=$code $(head -c 200 /tmp/s.json)"
code=$(curl -s -o /tmp/t.json -w "%{http_code}" -X POST $B/api/summary -H "$J" -d '{"sourceCode":"contract X {}","sources":{"../../etc/passwd.sol":"x"}}'); check "bundle with a traversal name is refused" "status=$code $(head -c 100 /tmp/t.json)"

# Chat history on the server (signed in) and version save.
HASH="abcd1234-xyz"
code=$(curl -s -o /dev/null -w "%{http_code}" -b $JAR -X PUT $B/api/chat-history -H "$J" -d "{\"contractHash\":\"$HASH\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"},{\"role\":\"assistant\",\"content\":\"hello\"}]}"); check "chat history saved" "status=$code"
code=$(curl -s -o /tmp/ch.json -w "%{http_code}" -b $JAR "$B/api/chat-history?contractHash=$HASH"); check "chat history read back" "status=$code $(head -c 90 /tmp/ch.json)"
code=$(curl -s -o /tmp/ca.json -w "%{http_code}" -b $ANON "$B/api/chat-history?contractHash=$HASH"); check "chat history for anonymous visitor" "status=$code"
code=$(curl -s -o /tmp/v.json -w "%{http_code}" -b $JAR -X POST $B/api/versions -H "$J" -d '{"name":"Harness fix","sourceCode":"contract Fixed {}"}'); check "save a version" "status=$code $(head -c 60 /tmp/v.json)"
VID=$(python3 -c "import json;print(json.load(open('/tmp/v.json'))['id'])" 2>/dev/null)
code=$(curl -s -o /dev/null -w "%{http_code}" -b $ANON "$B/api/versions/$VID"); check "saved version for another visitor" "status=$code"
code=$(curl -s -o /dev/null -w "%{http_code}" -b $JAR -X DELETE "$B/api/versions/$VID"); check "delete own version" "status=$code"


# Email verification: request a link, follow it once, then the same link is refused.
code=$(curl -s -o /tmp/vr.json -w "%{http_code}" -b $JAR -X POST $B/api/auth/verify/request); check "verification email requested" "status=$code"
VTOK=$(mail_token "Verify your SmartScribe"); check "verification link is in the outbox" "$([ -n "$VTOK" ] && echo yes || echo no)"
code=$(curl -s -o /dev/null -w "%{http_code}" -X POST $B/api/auth/verify/confirm -H "$J" -d "{\"token\":\"$VTOK\"}"); check "verification link verifies the address" "status=$code"
code=$(curl -s -o /dev/null -w "%{http_code}" -X POST $B/api/auth/verify/confirm -H "$J" -d "{\"token\":\"$VTOK\"}"); check "verification link does not work twice" "status=$code"

# Password reset: a request for an unknown address gets the same answer; a real one sends a link,
# which sets the new password once, ends existing sessions, and retires the old password.
code=$(curl -s -o /tmp/fg.json -w "%{http_code}" -X POST $B/api/auth/password/forgot -H "$J" -d "{\"email\":\"$A_EMAIL\"}"); check "reset requested" "status=$code"
RTOK=$(mail_token "Reset your SmartScribe"); check "reset link is in the outbox" "$([ -n "$RTOK" ] && echo yes || echo no)"
code=$(curl -s -o /dev/null -w "%{http_code}" -X POST $B/api/auth/password/reset -H "$J" -d "{\"token\":\"$RTOK\",\"password\":\"reset-password-two\"}"); check "reset link sets the new password" "status=$code"
code=$(curl -s -o /dev/null -w "%{http_code}" -X POST $B/api/auth/password/reset -H "$J" -d "{\"token\":\"$RTOK\",\"password\":\"reset-password-three\"}"); check "reset link does not work twice" "status=$code"
code=$(curl -s -o /dev/null -w "%{http_code}" -X POST $B/api/auth/login -H "$J" -d "{\"email\":\"$A_EMAIL\",\"password\":\"$PW\"}"); check "old password is refused after reset" "status=$code"
code=$(curl -s -o /dev/null -w "%{http_code}" -c $JAR -X POST $B/api/auth/login -H "$J" -d "{\"email\":\"$A_EMAIL\",\"password\":\"reset-password-two\"}"); check "new password signs in" "status=$code"

# Sign out, then the session is dead.
code=$(curl -s -o /dev/null -w "%{http_code}" -b $JAR -c $JAR -X POST $B/api/auth/logout); check "logout" "status=$code"
code=$(curl -s -o /dev/null -w "%{http_code}" -b $JAR $B/api/dashboard); check "dashboard after logout" "status=$code"

# Account deletion requires the password, then removes the account.
code=$(curl -s -o /dev/null -w "%{http_code}" -b $JAR -X POST $B/api/auth/login -H "$J" -H "x-forwarded-for: 10.8.$TAG.8" -d "{\"email\":\"$A_EMAIL\",\"password\":\"reset-password-two\"}" -c $JAR); check "sign in again" "status=$code"
code=$(curl -s -o /dev/null -w "%{http_code}" -b $JAR -X DELETE $B/api/auth/account -H "$J" -d '{"password":"wrong-password-here"}'); check "delete account with the wrong password" "status=$code"
code=$(curl -s -o /dev/null -w "%{http_code}" -b $JAR -X DELETE $B/api/auth/account -H "$J" -d "{\"password\":\"reset-password-two\"}"); check "delete account with the password" "status=$code"

# Sign-in rate limit: 10 attempts per account in 15 minutes.
codes=""; for i in $(seq 1 12); do c=$(curl -s -o /dev/null -w "%{http_code} " -X POST $B/api/auth/login -H "$J" -H "x-forwarded-for: 10.9.$TAG.9" -d "{\"email\":\"$A_EMAIL\",\"password\":\"wrong-password-here\"}"); codes="$codes$c"; done
check "12 wrong sign-ins" "$codes"

ps -eo pid,comm | awk '$2=="next-server"{print $1}' | xargs -r kill 2>/dev/null
kill $PGR $PRX $EMB 2>/dev/null; wait 2>/dev/null
