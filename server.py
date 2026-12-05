"""Serve the PDF Tool web app on localhost and open it in the browser.

Only the Python standard library is used. The server binds to 127.0.0.1, so the
app is reachable from this computer only; PDFs are processed in the browser and
never uploaded anywhere.

On Windows it also signs PDFs with the person's certificates, running
packaging/signing.cs (the code PDF Tool.exe uses) through Windows PowerShell.
"""
import argparse
import base64
import hmac
import http.server
import json
import os
import secrets
import subprocess
import sys
import threading
import urllib.request
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
APP_DIR = ROOT / "app"
SIGNING_SOURCE = ROOT / "packaging" / "signing.cs"
DEFAULT_PORT = 8737
PING_PATH = "/__pdftool_ping"
SIGN_PREFIX = "/__pdftool_sign/"
MAX_SIGN_REQUEST = 4 * 1024 * 1024  # a digest, or a .pfx file sent as base64
MAX_CONVERT_REQUEST = 160 * 1024 * 1024  # a Word document sent as base64
# A new secret each run (see packaging/launcher.cs): the window this server opens gets it
# in its address (#k=..., never sent over the network) and sends it back with every
# signing request, so other programs on this computer can't use the person's certificates.
HELPER_KEY = secrets.token_urlsafe(32)

SIGN_SCRIPT = r"""
$ErrorActionPreference = 'Stop'
Add-Type -Path $env:PDFTOOL_SIGNING_CS -ReferencedAssemblies System.Core, System.Windows.Forms, System.Drawing, System.Security
$json = $null
$status = [PdfToolSigning.SigningService]::Handle($env:PDFTOOL_SIGN_ACTION, [Console]::In.ReadToEnd(), [ref]$json)
[Console]::Out.Write("$status`n$json")
"""
sign_lock = threading.Lock()  # one PIN prompt at a time

# Windows can map extensions to odd MIME types through the registry, and browsers
# refuse to run ES modules unless they are served as JavaScript.
MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".wasm": "application/wasm",
    ".ttf": "font/ttf",
    ".pfb": "application/octet-stream",
    ".bcmap": "application/octet-stream",
}


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(APP_DIR), **kwargs)

    def do_GET(self):
        if self.path == PING_PATH:
            body = b"pdftool"
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    def do_POST(self):
        if self.path.startswith(SIGN_PREFIX):
            self.handle_signing(self.path[len(SIGN_PREFIX):])
        # Window check-ins (see app/js/lifeline.js). The desktop launcher uses them
        # to quit when the last window closes; this server keeps running until Ctrl+C.
        elif self.path.startswith("/__pdftool_"):
            self.send_response(204)
            self.end_headers()
        else:
            self.send_error(405)

    def handle_signing(self, action):
        # Only PDF Tool's own page may ask for signatures: requests must be addressed to
        # this computer (no DNS rebinding) and carry a header that other sites can't send
        # without a CORS preflight, which this server never approves. On Windows that
        # header must hold this run's secret (HELPER_KEY); elsewhere there is no helper
        # to protect, and the window is told that signing needs Windows.
        port = self.server.server_address[1]
        own = {f"127.0.0.1:{port}", f"localhost:{port}"}
        origin = self.headers.get("Origin")
        if (
            self.headers.get("Host") not in own
            or (origin is not None and origin not in {f"http://{h}" for h in own})
            or not self.headers.get("X-PDFTool")
        ):
            self.send_error(403)
            return
        if os.name == "nt" and not hmac.compare_digest(self.headers.get("X-PDFTool", "").encode(), HELPER_KEY.encode()):
            self.reply_json(403, json.dumps({"error": "This window doesn't have PDF Tool's key.", "code": "window"}))
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = -1
        if not 0 <= length <= (MAX_CONVERT_REQUEST if action == "convert" else MAX_SIGN_REQUEST):
            self.send_error(413)
            return
        body = self.rfile.read(length)
        with sign_lock:
            status, reply = run_signing(action, body)
        self.reply_json(status, reply)

    def reply_json(self, status, reply):
        data = reply.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def guess_type(self, path):
        return MIME_TYPES.get(os.path.splitext(path)[1].lower()) or super().guess_type(path)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def log_message(self, format, *args):
        pass


def run_signing(action, body):
    """Answer a signing request with packaging/signing.cs. Returns (status, JSON text)."""
    if os.name != "nt" or not SIGNING_SOURCE.exists():
        message = "Digital signatures need PDF Tool for Windows."
        return 501, json.dumps({"error": message, "code": "unsupported"})
    env = dict(os.environ, PDFTOOL_SIGNING_CS=str(SIGNING_SOURCE), PDFTOOL_SIGN_ACTION=action)
    script = base64.b64encode(SIGN_SCRIPT.encode("utf-16-le")).decode("ascii")
    command = ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", script]
    try:
        result = subprocess.run(
            command, input=body, capture_output=True, env=env, timeout=600,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
    except (OSError, subprocess.TimeoutExpired) as err:
        return 500, json.dumps({"error": f"The signing helper couldn't run: {err}", "code": "failed"})
    status, _, reply = result.stdout.decode("ascii", "replace").partition("\n")
    if not status.strip().isdigit():
        detail = result.stderr.decode("utf-8", "replace").strip()[:500]
        return 500, json.dumps({"error": f"The signing helper failed. {detail}", "code": "failed"})
    return int(status), reply


def already_running(port):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}{PING_PATH}", timeout=1) as r:
            return r.read() == b"pdftool"
    except OSError:
        return False


def main():
    parser = argparse.ArgumentParser(description="Run PDF Tool locally.")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--no-browser", action="store_true", help="don't open a browser tab")
    args = parser.parse_args()

    if already_running(args.port):
        url = f"http://127.0.0.1:{args.port}/"
        print(f"PDF Tool is already running at {url}")
        if not args.no_browser:
            webbrowser.open(url)
        return

    try:
        server = http.server.ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    except OSError:
        # The preferred port is taken by something else; let the OS pick one.
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)

    url = f"http://127.0.0.1:{server.server_address[1]}/#k={HELPER_KEY}"
    print(f"PDF Tool is running at {url}")
    print("Keep this window open while you use it. Press Ctrl+C to stop.")
    if not args.no_browser:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    sys.exit(main())
