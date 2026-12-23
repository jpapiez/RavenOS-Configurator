#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
"""Install progress for Raven 3D Tech Tools (step 7), while r3dtech-install.sh runs on first start.

GET  /r3dtech/status  → {"state": "running|failed|done", "pieces": [...], "log": [...], "now": <s since boot>,
                         "current": {"id": ..., "lines": [...]}}   (the running/failed piece's own lines, Q365)
GET  /r3dtech/log?piece=<id> → {"id": ..., "lines": [...]}         (one piece's lines, for a finished piece)
POST /r3dtech/retry   → restarts r3dtech-install.service (pieces already done are skipped)

Local network only, removed by the install script 15 minutes after the last piece.
"""
import json
import os
import re
import socket
import subprocess
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

VAR = "/var/lib/r3dtech"
LOG = "/var/log/r3dtech-install.log"
CURRENT_LINES = 300   # the live terminal under the running piece (max 500 px high, its own scrollbar)
PIECE_LINES = 3000    # a finished piece opened again
HEADER = re.compile(r"^\[\d\d:\d\d:\d\d\] == (.*)$")


def read_log():
    try:
        with open(LOG, errors="replace") as f:
            return f.read().splitlines()
    except OSError:
        return []


def section(lines, label, labels):
    """One piece's lines: from its last "== <label>" header (a Retry starts a new one) to the next piece's header.
    The "== <label>: done in …" / "failed, trying again" lines belong to it."""
    start = None
    for i, line in enumerate(lines):
        m = HEADER.match(line)
        if m and m.group(1) == label:
            start = i
    if start is None:
        return []
    out = [lines[start]]
    for line in lines[start + 1:]:
        m = HEADER.match(line)
        if m and m.group(1) in labels and m.group(1) != label:
            break
        out.append(line)
    return out


def read_rows():
    try:
        with open(os.path.join(VAR, "pieces")) as f:
            return [line.rstrip("\n").split("|", 1) for line in f if "|" in line]
    except OSError:
        return []


def install_running():
    r = subprocess.run(["systemctl", "is-active", "r3dtech-install"], capture_output=True, text=True, check=False)
    return r.stdout.strip() in ("active", "activating", "reloading")


def status():
    pieces = []
    rows = read_rows()
    for pid, label in rows:
        st, start, end = "wait", None, None
        try:
            with open(os.path.join(VAR, "state", pid)) as f:
                parts = f.read().split()
            st = parts[0] if parts else "wait"
            start = int(parts[1]) if len(parts) > 1 else None
            end = int(parts[2]) if len(parts) > 2 else None
        except (OSError, ValueError):
            pass
        pieces.append({"id": pid, "label": label, "state": st, "start": start, "end": end})
    # A piece left on "run" while the install service isn't running was cut off (power loss, killed): report it
    # as failed so the app offers "Try again" instead of waiting for ever.
    if any(p["state"] == "run" for p in pieces) and not install_running():
        for p in pieces:
            if p["state"] == "run":
                p["state"] = "fail"
    if any(p["state"] == "fail" for p in pieces):
        overall = "failed"
    elif pieces and all(p["state"] == "done" for p in pieces):
        overall = "done"
    else:
        overall = "running"
    lines = read_log()
    log = lines[-40:]
    cur = next((p for p in pieces if p["state"] in ("run", "fail")), None)
    current = None
    if cur:
        current = {"id": cur["id"], "lines": section(lines, cur["label"], {p["label"] for p in pieces})[-CURRENT_LINES:]}
    # hostname: step 7's network scan finds a Pi that is still installing (no Moonraker yet) by this name (Q189)
    out = {"state": overall, "pieces": pieces, "log": log, "hostname": socket.gethostname(),
           "current": current, "now": int(time.clock_gettime(time.CLOCK_BOOTTIME))}
    waiting = read_waiting() if overall == "running" and install_running() else None
    if waiting:
        out["waiting"] = waiting
    return out


def read_waiting():
    """A2: the install script is still waiting for the clock and the internet (before the first piece)."""
    try:
        with open(os.path.join(VAR, "waiting")) as f:
            kv = dict(p.split("=", 1) for p in f.read().split() if "=" in p)
        return {"clock": kv.get("clock") == "yes", "internet": kv.get("internet") == "yes", "since": int(kv["since"])}
    except (OSError, ValueError, KeyError):
        return None


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/r3dtech/status":
            self._send(200, status())
        elif self.path.startswith("/r3dtech/log?piece="):
            pid = self.path.split("=", 1)[1]
            rows = dict(read_rows())
            if pid not in rows:
                self._send(404, {"error": "no such piece"})
                return
            self._send(200, {"id": pid, "lines": section(read_log(), rows[pid], set(rows.values()))[-PIECE_LINES:]})
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        if self.path == "/r3dtech/retry":
            if status()["state"] != "failed":
                self._send(409, {"error": "nothing to retry"})
                return
            subprocess.run(["systemctl", "reset-failed", "r3dtech-install"], check=False)
            subprocess.run(["systemctl", "start", "--no-block", "r3dtech-install"], check=False)
            self._send(200, {"ok": True})
        else:
            self._send(404, {"error": "not found"})

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 7130
    ThreadingHTTPServer(("", port), Handler).serve_forever()
