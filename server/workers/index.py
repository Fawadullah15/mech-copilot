"""HTTP entrypoint for the Vercel Python CAD geometry worker service."""
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from cad_geometry_worker import analyze_geometry


class handler(BaseHTTPRequestHandler):
    def _send_json(self, status_code: int, payload: dict) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        self._send_json(200, {"ok": True, "service": "workers"})

    def do_POST(self) -> None:
        try:
            content_length = int(self.headers.get("Content-Length") or 0)
            raw_body = self.rfile.read(content_length) if content_length > 0 else b"{}"
            req = json.loads(raw_body.decode("utf-8") or "{}")
        except Exception as exc:
            self._send_json(400, {"available": True, "ok": False, "error": f"Invalid JSON request: {exc}"})
            return

        result = analyze_geometry(req)
        self._send_json(200, result)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "80"))
    server = ThreadingHTTPServer(("0.0.0.0", port), handler)
    print(f"CAD geometry worker listening on 0.0.0.0:{port}", flush=True)
    server.serve_forever()
