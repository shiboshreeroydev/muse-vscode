#!/usr/bin/env python3
"""
Muse VS Code Bridge v1.2 — let Muse in the browser read/write the project
that is open in VS Code on your PC, for real-world use.

Why this exists:
  The Muse chat in your browser cannot reach your PC's files directly.
  The VS Code extension also failed because `muse` would not start on
  Windows. This bridge fixes that a different way: it is a tiny local
  web server, Python stdlib only, no pip install, no VS Code extension,
  no Muse CLI needed. It only serves the ONE project folder you point
  it at, only on 127.0.0.1, and only to someone who has the one-time
  token printed when it starts.

How you use it (Windows, in D:\\gita or any project folder):
  1. Double-click run-bridge.bat  (it starts this server + a tunnel)
     — or run:  python muse-bridge.py --root D:\\gita --port 8899
  2. Copy the token it prints, and the https://....trycloudflare.com
     tunnel link, and send BOTH to Muse in this chat.
  3. Muse then opens that link, lists / reads / edits files in your
     project, and tells you what it changed.
  4. Close both windows when you are done. The token and the link
     stop working immediately. Never share the token in public.

Security — read this:
  - The server binds 127.0.0.1 only. It is NOT on the public internet
    by itself; only the Cloudflare tunnel you start exposes it, and
    only while that window is open.
  - Every request needs the token, as ?token=... or X-Muse-Token header.
  - It NEVER serves .env, .env.*, .git, storage/app, node_modules,
    vendor, or any file outside the project root. Path traversal
    (../) is rejected. Reads are capped at 200 KB, writes at 500 KB.
  - It only reads/writes text files. It never runs shell commands.
  - If you do not want Muse to edit, just tell Muse "read only" —
    the bridge itself cannot enforce that, the token holder can write.

Endpoints (all need ?token=YOUR_TOKEN):
  GET  /                        — browser file view for this project
  GET  /api/status              — {"ok": true, "root": "..."}
  GET  /api/files?path=         — list a folder (relative path, "" = root)
  GET  /api/read?path=file.php  — file text
  POST /api/write               — JSON {"path": "a/b.php", "content": "..."}
  GET  /api/search?q=login      — grep text files, max 50 hits
"""
import argparse
import html
import json
import os
import secrets
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

MAX_READ = 200 * 1024
MAX_WRITE = 500 * 1024
BLOCKED_NAMES = {".env", ".git"}
BLOCKED_DIRS = {".git", "node_modules", "vendor", ".vscode", "__pycache__"}
BLOCKED_PREFIXES = ("storage/app/", "storage/framework/")
BLOCKED_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".ico", ".pdf", ".zip", ".exe", ".dll", ".so", ".lock", ".sqlite", ".db"}
TEXT_EXTS = {".php", ".js", ".ts", ".tsx", ".jsx", ".json", ".md", ".txt", ".css", ".html", ".htm", ".xml", ".yml", ".yaml", ".toml", ".ini", ".sql", ".blade.php"}

ROOT = os.path.abspath(os.getcwd())
TOKEN = ""
PORT = 8899


def safe_path(rel):
    """Resolve rel inside ROOT, or return None if it escapes / is blocked."""
    if rel is None:
        return None
    rel = rel.replace("\\", "/").strip("/")
    if rel in ("", "."):
        return ROOT
    parts = rel.split("/")
    if any(p in ("..", ".", "") for p in parts):
        return None
    if parts[0] in BLOCKED_NAMES or parts[0] in BLOCKED_DIRS:
        return None
    if any(p in BLOCKED_DIRS for p in parts):
        return None
    if rel.startswith(BLOCKED_PREFIXES):
        return None
    if parts[-1] in BLOCKED_NAMES or parts[-1].startswith(".env"):
        return None
    full = os.path.abspath(os.path.join(ROOT, *parts))
    if full != ROOT and not full.startswith(ROOT + os.sep):
        return None
    return full


def is_text_file(full):
    name = os.path.basename(full).lower()
    if name in BLOCKED_NAMES or name.startswith(".env"):
        return False
    if name.endswith(".blade.php"):
        return True
    _, ext = os.path.splitext(name)
    return ext in TEXT_EXTS


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        sys.stderr.write("[bridge] " + fmt % args + "\n")

    def handle_error(self, request, client_address):
        # A client that closes the connection mid-response (e.g. a fetcher
        # timing out on a slow /api/search) used to print a full traceback
        # and look like a crash. It is not a crash — the bridge keeps
        # running. Swallow BrokenPipe / ConnectionReset silently.
        exc = sys.exc_info()[1]
        if isinstance(exc, (BrokenPipeError, ConnectionResetError)):
            sys.stderr.write("[bridge] client closed connection early, ignoring\n")
            return
        super().handle_error(request, client_address)

    def _token_ok(self, query):
        token = query.get("token", [None])[0] or self.headers.get("X-Muse-Token")
        return token is not None and secrets.compare_digest(token, TOKEN)

    def _send_json(self, code, obj):
        body = json.dumps(obj, indent=2).encode("utf-8")
        try:
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            # Client went away mid-response. Not a crash — ignore it.
            pass

    def _send_text(self, code, text, ctype="text/html; charset=utf-8"):
        body = text.encode("utf-8")
        try:
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _require_token(self, query):
        if not self._token_ok(query):
            self._send_json(401, {"ok": False, "error": "token required — add ?token=YOUR_TOKEN"})
            return False
        return True

    def do_GET(self):
        parsed = urlparse(self.path)
        query = parse_qs(parsed.query)
        route = parsed.path

        if route == "/api/status":
            if not self._require_token(query):
                return
            self._send_json(200, {"ok": True, "root": ROOT, "project": os.path.basename(ROOT)})
            return

        if route == "/api/files":
            if not self._require_token(query):
                return
            rel = query.get("path", [""])[0] or ""
            full = safe_path(rel)
            if full is None or not os.path.isdir(full):
                self._send_json(400, {"ok": False, "error": f"bad path: {rel}"})
                return
            items = []
            try:
                for name in sorted(os.listdir(full)):
                    if name in BLOCKED_DIRS or name in BLOCKED_NAMES or name.startswith(".env"):
                        continue
                    p = os.path.join(full, name)
                    items.append({
                        "name": name,
                        "path": (rel + "/" + name).strip("/") if rel else name,
                        "type": "dir" if os.path.isdir(p) else "file",
                        "size": os.path.getsize(p) if os.path.isfile(p) else 0,
                    })
            except OSError as e:
                self._send_json(500, {"ok": False, "error": str(e)})
                return
            self._send_json(200, {"ok": True, "path": rel, "items": items})
            return

        if route == "/api/read":
            if not self._require_token(query):
                return
            rel = query.get("path", [""])[0]
            full = safe_path(rel)
            if full is None or not os.path.isfile(full):
                self._send_json(400, {"ok": False, "error": f"bad path: {rel}"})
                return
            if not is_text_file(full):
                self._send_json(400, {"ok": False, "error": f"not a readable text file: {rel} (.env, images and binaries are blocked)"})
                return
            if os.path.getsize(full) > MAX_READ:
                self._send_json(400, {"ok": False, "error": f"file too large (>200 KB): {rel}"})
                return
            try:
                with open(full, "r", encoding="utf-8", errors="replace") as f:
                    content = f.read()
            except OSError as e:
                self._send_json(500, {"ok": False, "error": str(e)})
                return
            self._send_json(200, {"ok": True, "path": rel, "content": content})
            return

        if route == "/api/search":
            if not self._require_token(query):
                return
            q = query.get("q", [""])[0]
            if not q:
                self._send_json(400, {"ok": False, "error": "missing ?q="})
                return
            # v1.1: the old search walked EVERYTHING, including build/,
            # public/, storage/ and huge lockfiles, so a search over a
            # real Laravel project took so long the client timed out and
            # closed the connection — that is the BrokenPipe traceback
            # you saw. Now: skip those dirs, skip big/lock files, scan
            # at most 300 files, and stop at 50 hits.
            hits = []
            scanned = 0
            skip_dirs = BLOCKED_DIRS | {"build", "public", "storage"}
            skip_files = {"composer.lock", "package-lock.json", ".phpunit.result.cache"}
            for dirpath, dirnames, filenames in os.walk(ROOT):
                dirnames[:] = [d for d in dirnames if d not in skip_dirs]
                for name in filenames:
                    if name in skip_files:
                        continue
                    full = os.path.join(dirpath, name)
                    if not is_text_file(full):
                        continue
                    try:
                        if os.path.getsize(full) > 100 * 1024:
                            continue
                    except OSError:
                        continue
                    rel = os.path.relpath(full, ROOT).replace(os.sep, "/")
                    if rel.startswith(BLOCKED_PREFIXES):
                        continue
                    scanned += 1
                    if scanned > 300:
                        break
                    try:
                        with open(full, "r", encoding="utf-8", errors="ignore") as f:
                            for i, line in enumerate(f, 1):
                                if q.lower() in line.lower():
                                    hits.append({"path": rel, "line": i, "text": line.strip()[:300]})
                                    if len(hits) >= 50:
                                        break
                    except OSError:
                        continue
                    if len(hits) >= 50:
                        break
                if len(hits) >= 50 or scanned > 300:
                    break
            self._send_json(200, {"ok": True, "q": q, "hits": hits, "scanned": scanned})
            return

        if route == "/":
            if not self._require_token(query):
                self._send_text(401, "<h1>Muse Bridge — token required</h1><p>Add ?token=YOUR_TOKEN to the URL. The token is printed in the bridge window on your PC.</p>")
                return
            token = query.get("token", [""])[0]
            rows = []
            try:
                for name in sorted(os.listdir(ROOT)):
                    if name in BLOCKED_DIRS or name.startswith(".env"):
                        continue
                    rows.append(f"<li>{html.escape(name)}</li>")
            except OSError as e:
                rows.append(f"<li>error: {html.escape(str(e))}</li>")
            page = f"""<!DOCTYPE html><html><head><meta charset="utf-8"><title>Muse Bridge — {html.escape(os.path.basename(ROOT))}</title></head>
<body style="font-family: sans-serif; max-width: 700px; margin: 40px auto; padding: 0 16px;">
<h1>Muse Bridge — {html.escape(os.path.basename(ROOT))}</h1>
<p>Project: <code>{html.escape(ROOT)}</code></p>
<p>This page is the project Muse can see in your browser. Use <code>/api/files?token=…</code>, <code>/api/read?path=…&amp;token=…</code> to read files.</p>
<ul>{''.join(rows)}</ul>
<p><a href="/api/files?token={html.escape(token)}">List files (JSON)</a> &nbsp; <a href="/api/status?token={html.escape(token)}">Status (JSON)</a></p>
<p>Close the bridge window on your PC when you are done — this link stops working then.</p>
</body></html>"""
            self._send_text(200, page)
            return

        self._send_json(404, {"ok": False, "error": f"unknown route: {route}"})

    def do_POST(self):
        parsed = urlparse(self.path)
        query = parse_qs(parsed.query)
        if parsed.path != "/api/write":
            self._send_json(404, {"ok": False, "error": "unknown route"})
            return
        if not self._require_token(query):
            return
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_WRITE:
            self._send_json(400, {"ok": False, "error": "body too large (>500 KB)"})
            return
        try:
            data = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception as e:
            self._send_json(400, {"ok": False, "error": f"bad JSON: {e}"})
            return
        rel = data.get("path", "")
        content = data.get("content", "")
        if not isinstance(rel, str) or not isinstance(content, str):
            self._send_json(400, {"ok": False, "error": "path and content must be strings"})
            return
        full = safe_path(rel)
        if full is None:
            self._send_json(400, {"ok": False, "error": f"bad path: {rel}"})
            return
        if not is_text_file(full):
            self._send_json(400, {"ok": False, "error": f"not a writable text file: {rel}"})
            return
        try:
            os.makedirs(os.path.dirname(full), exist_ok=True)
            with open(full, "w", encoding="utf-8") as f:
                f.write(content)
        except OSError as e:
            self._send_json(500, {"ok": False, "error": str(e)})
            return
        self._send_json(200, {"ok": True, "path": rel, "bytes": len(content.encode("utf-8"))})

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "X-Muse-Token, Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.end_headers()


def main():
    global ROOT, TOKEN, PORT
    ap = argparse.ArgumentParser(description="Muse VS Code Bridge — serve a project folder to Muse in the browser.")
    ap.add_argument("--root", default=None, help="Project folder to share (default: D:\\gita if it exists, else current folder)")
    ap.add_argument("--port", type=int, default=8899)
    ap.add_argument("--token", default=None, help="Token to require (default: random, printed on startup)")
    args = ap.parse_args()

    if args.root:
        ROOT = os.path.abspath(args.root)
    elif os.path.isdir(r"D:\gita"):
        ROOT = r"D:\gita"
    else:
        ROOT = os.path.abspath(os.getcwd())
    if not os.path.isdir(ROOT):
        print(f"[bridge] ERROR: project folder not found: {ROOT}", file=sys.stderr)
        sys.exit(1)

    TOKEN = args.token or secrets.token_urlsafe(24)
    PORT = args.port

    print("=" * 60)
    print(" Muse VS Code Bridge — running")
    print("=" * 60)
    print(f" Project folder: {ROOT}")
    print(f" Local address:  http://127.0.0.1:{PORT}/?token={TOKEN}")
    print(f" Token (send this to Muse, privately): {TOKEN}")
    print()
    print(" Next: start the tunnel (run-bridge.bat does this for you),")
    print(" then send Muse the tunnel link + this token.")
    print(" Close this window when done — the token stops working.")
    print("=" * 60, flush=True)

    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[bridge] stopped.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
