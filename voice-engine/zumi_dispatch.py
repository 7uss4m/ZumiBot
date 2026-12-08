#!/usr/bin/env python3
"""Non-blocking ZumiBot dispatcher for J.A.R.V.I.S.

Fires a task to any ZumiBot agent (claude-coder, agy-coder, tester, etc.) and
returns IMMEDIATELY (~80 ms) so Jarvis can keep listening to Sam while one or
more ZumiBots work in parallel in the background.

When a dispatched ZumiBot finishes, `voice_link.py` detects the completion on
ZumiBot's WebSocket and queues an automatic executive brief back to Jarvis!

Usage:
    bin/zumi-dispatch send <agent> "<task>" [--cwd <repo-or-path>] [--reuse]
    bin/zumi-dispatch list
    bin/zumi-dispatch status
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import socket
import struct
import sys
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

BRIDGE_FILENAME = "zumibot-local-bridge.json"
TRACKER_PATH = Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local/state") / "jarvis" / "zumi_dispatches.json"


def discover_bridge() -> dict[str, Any] | None:
    env_origin = os.environ.get("ZUMIBOT_ORIGIN", "").strip()
    env_secret = os.environ.get("ZUMIBOT_SECRET", "").strip()
    if env_origin and env_secret:
        return {"origin": env_origin, "secret": env_secret, "pid": os.getppid()}

    candidates: list[Path] = [
        Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local/state") / "jarvis" / "zumibot-jarvis-bridge.json",
    ]
    xdg = os.environ.get("XDG_RUNTIME_DIR")
    if xdg:
        candidates.append(Path(xdg) / BRIDGE_FILENAME)
    candidates.append(Path(f"/run/user/{os.getuid()}") / BRIDGE_FILENAME)
    for d in (
        os.environ.get("ZUMIBOT_DATA_DIR"),
        str(Path.home() / ".local/share/zumibot-jarvis"),
        str(Path.home() / ".local/share/zumibot"),
    ):
        if d:
            candidates.append(Path(d) / BRIDGE_FILENAME)

    for p in candidates:
        if not p.exists():
            continue
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        origin = str(data.get("origin") or "").strip()
        secret = str(data.get("secret") or "").strip()
        pid = int(data.get("pid") or 0)
        if not origin or not secret:
            continue
        if pid > 0:
            try:
                os.kill(pid, 0)
            except OSError:
                continue
        return {"origin": origin, "secret": secret, "pid": pid}
    return None


def resolve_cwd(raw: str | None) -> str | None:
    if not raw:
        return None
    p = Path(raw).expanduser()
    if p.is_absolute() and p.is_dir():
        return str(p.resolve())
    for base in (Path.home() / "Projects", Path.home() / "Development/Projects", Path.home() / "Development", Path.home()):
        cand = base / raw
        if cand.is_dir():
            return str(cand.resolve())
        if base.is_dir():
            try:
                for entry in base.iterdir():
                    if entry.is_dir() and entry.name.lower() == raw.lower():
                        return str(entry.resolve())
            except OSError:
                pass
    return str(p)


class MiniWs:
    def __init__(self, origin: str, secret: str, timeout: float = 10.0) -> None:
        parsed = urlparse(origin.rstrip("/"))
        host = parsed.hostname or "127.0.0.1"
        port = parsed.port or 80
        self.sock = socket.create_connection((host, port), timeout=timeout)
        self.sock.settimeout(timeout)
        self._buf = bytearray()
        self._id = 0
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        req = (
            f"GET /ws HTTP/1.1\r\nHost: {host}:{port}\r\nOrigin: {origin.rstrip('/')}\r\n"
            f"Cookie: cb_local={secret}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
        )
        self.sock.sendall(req.encode("ascii"))
        while b"\r\n\r\n" not in self._buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise ConnectionError("WebSocket closed during handshake")
            self._buf.extend(chunk)
        head_end = self._buf.index(b"\r\n\r\n")
        head = bytes(self._buf[:head_end]).decode("iso-8859-1")
        del self._buf[: head_end + 4]
        if " 101 " not in (head.splitlines()[0] if head else ""):
            raise ConnectionError("WebSocket handshake rejected")
        expected = base64.b64encode(
            hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode("ascii")).digest()
        ).decode("ascii")
        if expected not in head:
            raise ConnectionError("WebSocket accept key mismatch")

    def _recv_exact(self, n: int) -> bytes:
        while len(self._buf) < n:
            chunk = self.sock.recv(max(4096, n - len(self._buf)))
            if not chunk:
                raise ConnectionError("WebSocket closed")
            self._buf.extend(chunk)
        out = bytes(self._buf[:n])
        del self._buf[:n]
        return out

    def _send(self, opcode: int, payload: bytes) -> None:
        mask = os.urandom(4)
        n = len(payload)
        hdr = bytearray([0x80 | (opcode & 0x0F)])
        if n < 126:
            hdr.append(0x80 | n)
        elif n < 65536:
            hdr.append(0x80 | 126)
            hdr.extend(struct.pack("!H", n))
        else:
            hdr.append(0x80 | 127)
            hdr.extend(struct.pack("!Q", n))
        hdr.extend(mask)
        masked = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
        self.sock.sendall(bytes(hdr) + masked)

    def _recv_json(self, timeout: float = 10.0) -> dict[str, Any]:
        self.sock.settimeout(timeout)
        while True:
            b1, b2 = self._recv_exact(2)
            op, masked, length = b1 & 0x0F, bool(b2 & 0x80), b2 & 0x7F
            if length == 126:
                length = struct.unpack("!H", self._recv_exact(2))[0]
            elif length == 127:
                length = struct.unpack("!Q", self._recv_exact(8))[0]
            mask = self._recv_exact(4) if masked else b""
            payload = self._recv_exact(length)
            if masked:
                payload = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
            if op == 0x9:
                self._send(0xA, payload)
                continue
            if op == 0xA:
                continue
            if op == 0x8:
                raise ConnectionError("WebSocket closed")
            if op == 0x1:
                return json.loads(payload.decode("utf-8"))

    def call(self, method: str, *args: Any, timeout: float = 10.0) -> Any:
        self._id += 1
        rid = self._id
        self._send(0x1, json.dumps({"id": rid, "method": method, "args": list(args)}).encode("utf-8"))
        deadline = time.monotonic() + timeout
        while True:
            msg = self._recv_json(timeout=max(0.2, deadline - time.monotonic()))
            if msg.get("id") == rid:
                if msg.get("ok"):
                    return msg.get("value")
                raise RuntimeError(str(msg.get("error") or f"RPC {method} failed"))

    def fire_and_confirm(self, method: str, *args: Any, confirm_sec: float = 0.4) -> None:
        """Fire `chats:send` without waiting for the agent's turn to finish."""
        self._id += 1
        rid = self._id
        self._send(0x1, json.dumps({"id": rid, "method": method, "args": list(args)}).encode("utf-8"))
        deadline = time.monotonic() + confirm_sec
        while True:
            rem = deadline - time.monotonic()
            if rem <= 0:
                return
            try:
                msg = self._recv_json(timeout=rem)
            except socket.timeout:
                return
            if msg.get("id") == rid:
                if not msg.get("ok"):
                    raise RuntimeError(str(msg.get("error") or f"RPC {method} failed"))
                return
            if str(msg.get("event") or "").startswith("chats:"):
                return

    def close(self) -> None:
        try:
            self._send(0x8, b"")
        except OSError:
            pass
        try:
            self.sock.close()
        except OSError:
            pass


def record_dispatch(entry: dict[str, Any]) -> None:
    TRACKER_PATH.parent.mkdir(parents=True, exist_ok=True)
    items: list[dict[str, Any]] = []
    if TRACKER_PATH.exists():
        try:
            items = json.loads(TRACKER_PATH.read_text(encoding="utf-8"))
            if not isinstance(items, list):
                items = []
        except (OSError, json.JSONDecodeError):
            items = []
    # Keep last 30 dispatches
    items = [x for x in items if x.get("chatId") != entry["chatId"]][-29:]
    items.append(entry)
    tmp = TRACKER_PATH.with_suffix(".tmp")
    tmp.write_text(json.dumps(items, indent=2) + "\n", encoding="utf-8")
    tmp.replace(TRACKER_PATH)


def main() -> None:
    p = argparse.ArgumentParser(description="Non-blocking ZumiBot dispatcher for Jarvis")
    sub = p.add_subparsers(dest="cmd", required=True)

    p_send = sub.add_parser("send", help="Dispatch a task to a ZumiBot agent in the background")
    p_send.add_argument("agent", help="Target ZumiBot agent name (e.g. claude-coder, agy-coder, tester)")
    p_send.add_argument("task", help="Clear, bounded task description")
    p_send.add_argument("--cwd", default=None, help="Repo name or folder path")
    p_send.add_argument("--reuse", action="store_true", help="Reuse the latest chat for this agent")

    sub.add_parser("list", help="List available ZumiBot agents")
    sub.add_parser("status", help="List recently dispatched background ZumiBot tasks")
    args = p.parse_args()

    if args.cmd == "status":
        items = json.loads(TRACKER_PATH.read_text(encoding="utf-8")) if TRACKER_PATH.exists() else []
        print(json.dumps({"dispatches": items}, indent=2))
        return

    bridge = discover_bridge()
    if not bridge:
        print(json.dumps({"ok": False, "error": "ZumiBot server is not running"}))
        sys.exit(1)

    ws = MiniWs(bridge["origin"], bridge["secret"])
    try:
        if args.cmd == "list":
            agents = ws.call("agents:list") or []
            clean = [
                {"name": a.get("name"), "provider": a.get("provider") or "claude", "description": a.get("description", "")}
                for a in agents
                if isinstance(a, dict) and not a.get("error") and a.get("name") not in ("jarvis", "jarvis-claude")
            ]
            print(json.dumps({"ok": True, "agents": clean}, indent=2))
            return

        if args.cmd == "send":
            cwd = resolve_cwd(args.cwd)
            chat_id = None
            if args.reuse:
                for c in ws.call("chats:list") or []:
                    if isinstance(c, dict) and c.get("agentName") == args.agent and not c.get("archived"):
                        chat_id = str(c["id"])
                        break
            if not chat_id:
                meta = ws.call("chats:create", args.agent, cwd)
                chat_id = str(meta["id"])

            # Snapshot existing assistant item IDs so voice_link only reports the NEW reply
            page = ws.call("chats:items", chat_id) or {}
            prev_ids = [
                str(it["id"])
                for it in (page.get("items") or [])
                if isinstance(it, dict) and it.get("type") == "assistant" and it.get("id")
            ]

            record_dispatch({
                "chatId": chat_id,
                "agent": args.agent,
                "task": args.task,
                "cwd": cwd,
                "status": "running",
                "dispatchedAt": time.time(),
                "prevAssistantIds": prev_ids,
            })

            ws.fire_and_confirm("chats:send", chat_id, f"[From Jarvis] {args.task}")
            print(json.dumps({
                "ok": True,
                "dispatched": True,
                "agent": args.agent,
                "chatId": chat_id,
                "note": "Running in background; Jarvis will automatically be notified when it finishes.",
            }))
    finally:
        ws.close()


if __name__ == "__main__":
    main()
