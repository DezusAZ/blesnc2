#!/usr/bin/env python3
"""Static server for the BLEShark Command Center (app/). Stdlib only.
Serves with correct ES-module MIME types and no-cache so edits show up live.
"""
import http.server
import socketserver
import os
import sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "app")
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8791
HOST = os.environ.get("BIND", "127.0.0.1")

MIME = {
    ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
    ".html": "text/html; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json",
}


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=ROOT, **k)

    def guess_type(self, path):
        ext = os.path.splitext(path)[1].lower()
        return MIME.get(ext, super().guess_type(path))

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        super().end_headers()

    def log_message(self, fmt, *args):
        pass  # quiet


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


if __name__ == "__main__":
    with Server((HOST, PORT), Handler) as httpd:
        print(f"BLEShark Command Center serving {ROOT} on http://{HOST}:{PORT}")
        httpd.serve_forever()
