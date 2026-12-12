"""
Offline stand-in for an embeddings API (OpenAI-compatible /v1/embeddings).

It is a deterministic feature-hashing bag-of-words model (768 dims, L2 normalised).
It is NOT a semantic model. It exists so the real seeder and retrieval code can run
end to end without network access to Gemini/OpenAI. Retrieval results obtained with
it are a LEXICAL BASELINE only and must not be reported as semantic retrieval quality.
"""
import hashlib, json, math, re, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DIMS = 768
TOKEN = re.compile(r"[a-z][a-z0-9_]+")

def embed(text: str):
    v = [0.0] * DIMS
    for tok in TOKEN.findall(text.lower()):
        h = hashlib.sha256(tok.encode()).digest()
        idx = int.from_bytes(h[:4], "little") % DIMS
        sign = 1.0 if h[4] & 1 else -1.0
        v[idx] += sign
    norm = math.sqrt(sum(x * x for x in v)) or 1.0
    return [x / norm for x in v]

class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get("content-length", 0))
        body = json.loads(self.rfile.read(length) or b"{}")
        if not self.path.endswith("/embeddings"):
            self.send_response(404); self.end_headers(); return
        inputs = body.get("input", [])
        if isinstance(inputs, str):
            inputs = [inputs]
        data = [{"object": "embedding", "index": i, "embedding": embed(t)} for i, t in enumerate(inputs)]
        out = json.dumps({"object": "list", "data": data, "model": body.get("model")}).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)
    def log_message(self, *a):
        pass

if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8787
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
