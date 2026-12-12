"""
Maps Supabase client paths (/rest/v1/...) onto a local PostgREST server.
Local development only. Forwards the Authorization and apikey headers unchanged.
"""
import sys, urllib.request, urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

UPSTREAM = sys.argv[2] if len(sys.argv) > 2 else "http://127.0.0.1:3001"
HOP = {"host", "connection", "content-length", "transfer-encoding"}

class Handler(BaseHTTPRequestHandler):
    def _proxy(self):
        path = self.path
        if path.startswith("/rest/v1"):
            path = path[len("/rest/v1"):] or "/"
        length = int(self.headers.get("content-length", 0))
        body = self.rfile.read(length) if length else None
        req = urllib.request.Request(UPSTREAM + path, data=body, method=self.command)
        for k, v in self.headers.items():
            if k.lower() not in HOP:
                req.add_header(k, v)
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                status, payload, headers = resp.status, resp.read(), resp.headers
        except urllib.error.HTTPError as e:
            status, payload, headers = e.code, e.read(), e.headers
        self.send_response(status)
        for k, v in headers.items():
            if k.lower() not in HOP | {"transfer-encoding"}:
                self.send_header(k, v)
        self.send_header("content-length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)
    do_GET = do_HEAD = do_POST = do_PATCH = do_DELETE = do_PUT = _proxy
    def log_message(self, *a):
        pass

if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
