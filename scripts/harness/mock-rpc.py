"""
Local JSON-RPC stand-in for an Ethereum node. Answers eth_call with an ABI-encoded
address, so owner() can be read end to end without a live chain. It serves a fixed
owner (MOCK_OWNER) and is for testing only.
"""
import json, os, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

OWNER = os.environ.get("MOCK_OWNER", "0x" + "0" * 40)

class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers.get("content-length", 0))) or b"{}")
        if req.get("method") == "eth_call":
            result = "0x" + "0" * 24 + OWNER[2:].lower()
        else:
            result = "0x1"
        out = json.dumps({"jsonrpc": "2.0", "id": req.get("id"), "result": result}).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)
    def log_message(self, *a):
        pass

ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
