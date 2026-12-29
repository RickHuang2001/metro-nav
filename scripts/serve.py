#!/usr/bin/env python3
"""Tiny static server for the app (LAN-friendly).

  python3 scripts/serve.py [port]        # default 8765
Then open http://<this-machine-ip>:<port>/ on the phone (same Wi-Fi).
"""
import http.server
import os
import socket
import socketserver
import sys
import time

ROOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "app")
LOG_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "logs")


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()

    def log_message(self, fmt, *args):  # quieter, but keep a file so that a
        # phone that cannot load the page can be told apart from one that never
        # reached this machine
        line = "%s %s\n" % (self.address_string(), fmt % args)
        if sys.stderr is not None:      # pythonw.exe has no stderr
            sys.stderr.write(line)
        try:
            os.makedirs(LOG_DIR, exist_ok=True)
            with open(os.path.join(LOG_DIR, "serve.log"), "a", encoding="utf-8") as f:
                f.write(time.strftime("%Y-%m-%d %H:%M:%S ") + line)
        except OSError:
            pass


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))
        return s.getsockname()[0]
    except Exception:
        return "127.0.0.1"
    finally:
        s.close()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    try:
        httpd = Server(("0.0.0.0", port), Handler)
    except OSError:                      # already running (e.g. started twice at logon)
        sys.exit(0)
    with httpd:
        print(f"serving {ROOT}\n  local : http://localhost:{port}/\n  LAN   : http://{lan_ip()}:{port}/", flush=True)
        httpd.serve_forever()
