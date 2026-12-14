"""HTTP entrypoint for the Vercel Python CAD geometry worker service."""
import hmac
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from cad_geometry_worker import analyze_geometry, generate_shaft

MAX_BODY_BYTES = 25 * 1024 * 1024

_ocp_status_cache = None


def _body_too_large(content_length) -> bool:
    """Return True when the declared body size exceeds the 25 MB cap."""
    try:
        length = int(content_length)
    except (TypeError, ValueError):
        return False
    return length > MAX_BODY_BYTES


def _is_authorized(headers) -> bool:
    """Shared-secret check for POST requests.

    When CAD_WORKER_SECRET is unset or empty the worker accepts requests
    (local/subprocess deployments). When set, the caller must present the
    same value in the x-cad-worker-secret header.
    """
    secret = os.environ.get("CAD_WORKER_SECRET") or ""
    if not secret:
        return True
    provided = ""
    if headers is not None:
        try:
            provided = headers.get("x-cad-worker-secret") or ""
        except Exception:
            provided = ""
    return hmac.compare_digest(str(provided).encode("utf-8"), secret.encode("utf-8"))


def _ocp_status():
    """Lazily probe OCP availability once and cache (available, version)."""
    global _ocp_status_cache
    if _ocp_status_cache is None:
        try:
            import OCP

            version = getattr(OCP, "__version__", None)
            _ocp_status_cache = (True, str(version) if version is not None else None)
        except Exception:
            _ocp_status_cache = (False, None)
    return _ocp_status_cache


class handler(BaseHTTPRequestHandler):
    def _send_json(self, status_code: int, payload: dict) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        path = (self.path or "/").split("?", 1)[0]
        if path in ("/health", "/"):
            ocp_available, ocp_version = _ocp_status()
            self._send_json(
                200,
                {
                    "ok": True,
                    "service": "workers",
                    "ocpAvailable": ocp_available,
                    "ocpVersion": ocp_version,
                },
            )
            return
        self._send_json(404, {"available": True, "ok": False, "error": "Not found"})

    def do_POST(self) -> None:
        if not _is_authorized(self.headers):
            self._send_json(401, {"available": True, "ok": False, "error": "Unauthorized"})
            return

        content_length_header = self.headers.get("Content-Length")
        if _body_too_large(content_length_header):
            self._send_json(
                413,
                {"available": True, "ok": False, "error": "Request body exceeds 25 MB limit"},
            )
            return

        try:
            content_length = int(content_length_header or 0)
            raw_body = self.rfile.read(content_length) if content_length > 0 else b"{}"
            req = json.loads(raw_body.decode("utf-8") or "{}")
        except Exception as exc:
            self._send_json(400, {"available": True, "ok": False, "error": f"Invalid JSON request: {exc}"})
            return

        path = (self.path or "/").split("?", 1)[0]
        action = req.get("action") or ("generate_shaft" if path == "/generate" else "analyze")
        result = generate_shaft(req) if action == "generate_shaft" else analyze_geometry(req)
        self._send_json(200, result)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "80"))
    server = ThreadingHTTPServer(("0.0.0.0", port), handler)
    print(f"CAD geometry worker listening on 0.0.0.0:{port}", flush=True)
    server.serve_forever()
