#!/usr/bin/env python3
"""Native J.A.R.V.I.S. Local Voice Engine for ZumiBot.

Connects Jarvis's $0 local voice stack (Qwen3-ASR 0.6B + Smart Turn v3 +
PipeWire AEC + Kokoro bm_george streaming TTS + "Hey Jarvis" wake word)
directly to ZumiBot's local WebSocket RPC (`/ws`).

No separate HUD, no file bridge, no duplicate subagent runner — ZumiBot's UI
is the single screen of truth for chats, parallel dispatched ZumiBots, diffs,
and approvals.

Usage:
    # Talk to Jarvis (Antigravity agy ACP) in live open-mic mode:
    python voice-engine/voice_link.py --no-wake

    # Talk to Jarvis (Claude Code Sonnet) with "Hey Jarvis" wake word:
    python voice-engine/voice_link.py --agent jarvis-claude
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import logging
import os
import queue
import socket
import struct
import sys
import threading
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from engine import aec, audio, chunker, conversations, ears, recall, spotter, turn, voice  # noqa: E402
from engine.config import Config  # noqa: E402

log = logging.getLogger("zumibot.jarvis_voice")

BRIDGE_FILENAME = "zumibot-local-bridge.json"
DEFAULT_CWD = os.environ.get("ZUMIBOT_JARVIS_CWD") or str(Path.home())
DISPATCH_BIN = str(HERE / "zumi_dispatch.py")
DISPATCH_TRACKER = Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local/state") / "jarvis" / "zumi_dispatches.json"


def discover_bridge() -> dict[str, Any] | None:
    """Locate a live ZumiBot server via env vars (when spawned by ZumiBot) or bridge file."""
    env_origin = os.environ.get("ZUMIBOT_ORIGIN", "").strip()
    env_secret = os.environ.get("ZUMIBOT_SECRET", "").strip()
    if env_origin and env_secret:
        return {"origin": env_origin, "secret": env_secret, "pid": os.getppid(), "path": "env"}

    candidates: list[Path] = []
    xdg = os.environ.get("XDG_RUNTIME_DIR")
    if xdg:
        candidates.append(Path(xdg) / BRIDGE_FILENAME)
    candidates.append(Path(f"/run/user/{os.getuid()}") / BRIDGE_FILENAME)
    data_dir = os.environ.get("ZUMIBOT_DATA_DIR")
    if data_dir:
        candidates.append(Path(data_dir) / BRIDGE_FILENAME)
    candidates.append(Path.home() / ".local/share/zumibot" / BRIDGE_FILENAME)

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
        return {"origin": origin, "secret": secret, "pid": pid, "path": str(p)}
    return None


class ZumiRpcClient:
    """Thread-safe RFC 6455 WebSocket RPC client for ZumiBot `/ws`.

    Runs a dedicated background reader thread so streaming `chats:push` deltas
    and proactive `notify:show` events arrive immediately without blocking RPC calls.
    """

    def __init__(self, origin: str, secret: str, on_event: Any) -> None:
        self.origin = origin.rstrip("/")
        self.secret = secret
        self.on_event = on_event
        parsed = urlparse(self.origin)
        self.host = parsed.hostname or "127.0.0.1"
        self.port = parsed.port or 80

        self.sock = socket.create_connection((self.host, self.port), timeout=10.0)
        self.sock.settimeout(None)
        self._buf = bytearray()
        self._send_lock = threading.Lock()
        self._pending_lock = threading.Lock()
        self._pending: dict[int, tuple[threading.Event, dict[str, Any]]] = {}
        self._callbacks: dict[int, Any] = {}
        self._next_id = 0
        self._closed = threading.Event()

        self._handshake()
        self._reader = threading.Thread(target=self._read_loop, daemon=True, name="zumi-ws")
        self._reader.start()

    def _handshake(self) -> None:
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        req = (
            f"GET /ws HTTP/1.1\r\n"
            f"Host: {self.host}:{self.port}\r\n"
            f"Origin: {self.origin}\r\n"
            f"Cookie: cb_local={self.secret}\r\n"
            f"Upgrade: websocket\r\n"
            f"Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            f"Sec-WebSocket-Version: 13\r\n\r\n"
        )
        self.sock.sendall(req.encode("ascii"))
        while b"\r\n\r\n" not in self._buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise ConnectionError("ZumiBot closed socket during WebSocket handshake")
            self._buf.extend(chunk)
        head_end = self._buf.index(b"\r\n\r\n")
        head = bytes(self._buf[:head_end]).decode("iso-8859-1")
        del self._buf[: head_end + 4]
        status_line = head.splitlines()[0] if head else ""
        if " 101 " not in status_line:
            raise ConnectionError(f"ZumiBot WebSocket rejected: {status_line}")
        expected = base64.b64encode(
            hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode("ascii")).digest()
        ).decode("ascii")
        if expected not in head:
            raise ConnectionError("ZumiBot WebSocket accept key mismatch")

    def _recv_exact(self, n: int) -> bytes:
        while len(self._buf) < n:
            chunk = self.sock.recv(max(4096, n - len(self._buf)))
            if not chunk:
                raise ConnectionError("ZumiBot WebSocket closed")
            self._buf.extend(chunk)
        out = bytes(self._buf[:n])
        del self._buf[:n]
        return out

    def _send_frame(self, opcode: int, payload: bytes) -> None:
        mask = os.urandom(4)
        n = len(payload)
        header = bytearray([0x80 | (opcode & 0x0F)])
        if n < 126:
            header.append(0x80 | n)
        elif n < 65536:
            header.append(0x80 | 126)
            header.extend(struct.pack("!H", n))
        else:
            header.append(0x80 | 127)
            header.extend(struct.pack("!Q", n))
        header.extend(mask)
        masked = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
        with self._send_lock:
            self.sock.sendall(bytes(header) + masked)

    def _read_loop(self) -> None:
        try:
            while not self._closed.is_set():
                b1, b2 = self._recv_exact(2)
                opcode = b1 & 0x0F
                masked = bool(b2 & 0x80)
                length = b2 & 0x7F
                if length == 126:
                    length = struct.unpack("!H", self._recv_exact(2))[0]
                elif length == 127:
                    length = struct.unpack("!Q", self._recv_exact(8))[0]
                mask = self._recv_exact(4) if masked else b""
                payload = self._recv_exact(length)
                if masked:
                    payload = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
                if opcode == 0x9:
                    self._send_frame(0xA, payload)
                    continue
                if opcode == 0xA:
                    continue
                if opcode == 0x8:
                    break
                if opcode == 0x1:
                    msg = json.loads(payload.decode("utf-8"))
                    rid = msg.get("id")
                    if rid is not None:
                        with self._pending_lock:
                            slot = self._pending.pop(rid, None)
                            cb = self._callbacks.pop(rid, None)
                        if slot:
                            ev, box = slot
                            box["msg"] = msg
                            ev.set()
                        if cb:
                            try:
                                cb(msg)
                            except Exception:
                                log.exception("rpc callback error")
                    elif "event" in msg:
                        try:
                            self.on_event(msg["event"], msg.get("payload"))
                        except Exception:
                            log.exception("event handler error")
        except OSError:
            pass
        finally:
            self._closed.set()
            with self._pending_lock:
                for ev, box in self._pending.values():
                    box["error"] = "WebSocket closed"
                    ev.set()
                self._pending.clear()

    def call(self, method: str, *args: Any, timeout: float = 30.0) -> Any:
        with self._pending_lock:
            self._next_id += 1
            rid = self._next_id
            ev = threading.Event()
            box: dict[str, Any] = {}
            self._pending[rid] = (ev, box)
        self._send_frame(0x1, json.dumps({"id": rid, "method": method, "args": list(args)}).encode("utf-8"))
        if not ev.wait(timeout):
            with self._pending_lock:
                self._pending.pop(rid, None)
            raise TimeoutError(f"RPC {method} timed out after {timeout}s")
        if "error" in box:
            raise ConnectionError(box["error"])
        msg = box["msg"]
        if msg.get("ok"):
            return msg.get("value")
        raise RuntimeError(str(msg.get("error") or f"RPC {method} failed"))

    def fire(self, method: str, *args: Any, on_done: Any = None) -> int:
        """Send an RPC without blocking (for long-running `chats:send`)."""
        with self._pending_lock:
            self._next_id += 1
            rid = self._next_id
            if on_done is not None:
                self._callbacks[rid] = on_done
        self._send_frame(0x1, json.dumps({"id": rid, "method": method, "args": list(args)}).encode("utf-8"))
        return rid

    def close(self) -> None:
        self._closed.set()
        try:
            self._send_frame(0x8, b"")
        except OSError:
            pass
        try:
            self.sock.close()
        except OSError:
            pass


class JarvisZumiVoice:
    """Bridges local Qwen3-ASR + Kokoro TTS directly to a ZumiBot agent chat."""

    def __init__(self, agent_name: str, cwd: str, use_wake: bool, new_chat: bool, control_stdio: bool = False) -> None:
        self.cfg = Config.load()
        self.agent_name = agent_name
        self.cwd = cwd
        self.use_wake = use_wake
        self.new_chat = new_chat
        self.control_stdio = control_stdio
        self._muted = os.environ.get("ZUMIBOT_MIC_MUTED") == "1"
        self._voice_muted = os.environ.get("ZUMIBOT_VOICE_MUTED") == "1" or os.environ.get("ZUMIBOT_SPOKEN_REPLIES") == "0"
        self._smart_spotter = os.environ.get("ZUMIBOT_SMART_SPOTTER") == "1"
        self._wake_phrase = os.environ.get("ZUMIBOT_WAKE_PHRASE", "Hey Jarvis").strip() or "Hey Jarvis"
        convo_dir = os.environ.get("ZUMIBOT_VOICE_CONVERSATIONS_DIR", "").strip()
        self._convo_log = (
            conversations.ConversationLog(convo_dir or (Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local/state") / "zumibot-voice" / "conversations"))
            if os.environ.get("ZUMIBOT_CONVERSATION_LOG") == "1"
            else None
        )
        self._carryover_sent = False
        self._recall = recall.from_env()
        self._stop_req = threading.Event()
        self._last_heard = ""
        self._last_reply = ""
        self._last_delta_emit = 0.0
        self._last_emitted_phase = ""
        self._stdout_lock = threading.Lock()

        bridge = discover_bridge()
        if not bridge:
            raise SystemExit(
                "ZumiBot is not running (no zumibot-local-bridge.json found). "
                "Start ZumiBot first, then run voice_link.py."
            )
        if not self.control_stdio:
            print(f"\033[1;36m[ZumiBot]\033[0m Connecting to {bridge['origin']} (pid={bridge['pid']})...", flush=True)
        # The RPC client's reader thread delivers events (_on_ws_event) as soon as
        # it connects, long before the models below finish loading, so every
        # field that handler reads must exist first.
        self._init_event_state()
        self.rpc = ZumiRpcClient(bridge["origin"], bridge["secret"], on_event=self._on_ws_event)
        self._rpc_ready.set()
        self.chat_id = self._ensure_chat()
        if not self.control_stdio:
            print(f"\033[1;32m[Jarvis Chat]\033[0m agent={self.agent_name} chat_id={self.chat_id} cwd={self.cwd}", flush=True)
            print("Loading local STT (Qwen3-ASR), Smart Turn v3, and Kokoro TTS...", flush=True)
        self._emit_state("starting")

        self.stt = ears.Transcriber(
            self.cfg.stt_model, self.cfg.stt_language, self.cfg.stt_backend,
            self.cfg.stt_prompt, self.cfg.stt_threads,
        )
        # Fast screener (Canary 180M, ~0.12s) for instant barge-in verification without stalling the audio loop
        self.stt_fast = (
            ears.Transcriber(self.cfg.stt_check_model, self.cfg.stt_language, self.cfg.stt_backend, "", self.cfg.stt_threads)
            if self.cfg.stt_check_model and self.cfg.stt_check_model != self.cfg.stt_model
            else self.stt
        )
        self.turn_det = turn.TurnDetector(self.cfg.turn_model) if self.cfg.turn_model else None
        self.wake: ears.WakeWord | None = ears.WakeWord(self.cfg.wake_threshold) if self.use_wake else None
        self.tts = voice.Voice(self.cfg)
        self.tts.wait_ready()

        raw_mic = audio.pick_source(self.cfg.mic_prefer)
        self.aec = aec.EchoCanceller() if self.cfg.aec else None
        aec_ok = self.aec.start(mic=raw_mic) if self.aec else False
        mic_source = aec.SOURCE if aec_ok else raw_mic
        self.mic = audio.Mic(device=mic_source)
        self.mic.start()
        if self._muted:
            self.mic.pause()

        self.seg = audio.Segmenter(
            self.cfg.vad_aggressiveness, self.cfg.end_silence, max(60.0, self.cfg.max_command),
            self.cfg.barge_in, turn=self.turn_det,
            turn_silence=self.cfg.turn_silence, turn_wait=self.cfg.turn_wait,
        )

        self.tts.on_start = self._on_tts_start
        self.tts.on_idle = self._on_tts_idle
        # Seed already-stored assistant item IDs so we never re-speak history
        try:
            page = self.rpc.call("chats:items", self.chat_id) or {}
            for it in page.get("items") or []:
                if isinstance(it, dict) and it.get("type") == "assistant" and it.get("id"):
                    self._spoken_ids.add(str(it["id"]))
        except Exception:
            pass

    def _emit_state(self, phase: str, *, force: bool = False) -> None:
        if not self.control_stdio:
            return
        if not force and phase == self._last_emitted_phase:
            return
        self._last_emitted_phase = phase
        payload = {
            "type": "state",
            "phase": phase,
            "muted": self._muted,
            "voiceMuted": self._voice_muted,
            "mode": "wake" if self.use_wake else "live",
            "agent": self.agent_name,
            "chatId": getattr(self, "chat_id", None),
            "lastHeard": self._last_heard,
            "lastReply": self._last_reply,
            "lastError": None,
        }
        with self._stdout_lock:
            sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
            sys.stdout.flush()

    def _stdin_loop(self) -> None:
        for raw in sys.stdin:
            line = raw.strip()
            if not line:
                continue
            try:
                cmd = json.loads(line)
            except json.JSONDecodeError:
                continue
            action = cmd.get("cmd")
            if action == "stop":
                self._stop_req.set()
                break
            elif action == "mute":
                self._muted = bool(cmd.get("muted"))
                if self._muted:
                    self.mic.pause()
                    self.tts.stop()
                else:
                    self.mic.resume()
                self._emit_state("standby" if self.use_wake else "listening", force=True)
            elif action == "voice_mute":
                self._voice_muted = bool(cmd.get("muted"))
                if self._voice_muted:
                    self.tts.stop()
                self._emit_state("standby" if self.use_wake else "listening", force=True)
            elif action == "mode":
                want_wake = cmd.get("mode") == "wake"
                if want_wake and self.wake is None:
                    self.wake = ears.WakeWord(self.cfg.wake_threshold)
                self.use_wake = want_wake
                self._convo_until = 0.0 if want_wake else float("inf")
                self._emit_state("standby" if want_wake else "listening", force=True)
            elif action == "new_chat":
                self._reset_chat()

    def _say(self, piece: str) -> None:
        if not self._voice_muted and piece:
            self.tts.say(piece)

    def _reset_chat(self, *, skip_carryover: bool = False) -> None:
        self._interrupt(wait_stop=False)
        try:
            meta = self.rpc.call("chats:create", self.agent_name, self.cwd, timeout=10.0)
            cid = str(meta["id"])
            self._apply_model(cid)
            with self._lock:
                self.chat_id = cid
                self._spoken_ids.clear()
                self._reply_buf.clear()
                self._last_heard = ""
                self._last_reply = ""
                self._carryover_sent = skip_carryover
            if self._recall:
                self._recall.reset_session()
            self._emit_state("standby" if self.use_wake else "listening", force=True)
        except Exception:
            log.exception("new_chat failed")

    def _apply_model(self, chat_id: str) -> None:
        model = os.environ.get("JARVIS_CLAUDE_MODEL", "").strip()
        if self.agent_name == "jarvis-claude" and model:
            try:
                self.rpc.call("chats:setModel", chat_id, model, timeout=5.0)
            except Exception:
                log.warning("could not set claude model %r on chat %s", model, chat_id)

    def _ensure_chat(self) -> str:
        agents = self.rpc.call("agents:list") or []
        names = [a.get("name") for a in agents if isinstance(a, dict) and not a.get("error")]
        if self.agent_name not in names:
            raise SystemExit(
                f"Agent '{self.agent_name}' not found in ZumiBot. Available: {', '.join(names)}"
            )
        if not self.new_chat:
            chats = self.rpc.call("chats:list") or []
            for c in chats:
                if isinstance(c, dict) and c.get("agentName") == self.agent_name and not c.get("archived"):
                    cid = str(c["id"])
                    self._apply_model(cid)
                    return cid
        meta = self.rpc.call("chats:create", self.agent_name, self.cwd)
        cid = str(meta["id"])
        self._apply_model(cid)
        return cid

    def _on_tts_start(self) -> None:
        with self._lock:
            if self._turn_active and not self._first_audio_logged and self._speech_end_ts > 0:
                self._first_audio_logged = True
                now = time.monotonic()
                ttfa_ms = (now - self._speech_end_ts) * 1000
                self._first_audio_ms = ttfa_ms
                if self._first_text_ts > 0:
                    self._voice_ms = (now - self._first_text_ts) * 1000
                print(
                    f"\033[90m  [TTFA: {ttfa_ms:.0f} ms | STT: {self._stt_ms:.0f} ms | LLM TTFT: {self._ttft_ms:.0f} ms]\033[0m",
                    flush=True,
                )

    def _write_timing(self, t: dict[str, Any], note: str = "") -> None:
        if self._convo_log is None:
            return
        total_ms = (time.monotonic() - t["speech_end"]) * 1000
        self._convo_log.record_timing(
            t["first_ms"], total_ms, t["stt_ms"], t["text_ms"], note,
            turn_wait_ms=t.get("turn_wait_ms"), recall_ms=t.get("recall_ms"), voice_ms=t.get("voice_ms"),
        )
        if not self.control_stdio:
            print(f"\033[90m  [Turn total: {total_ms:.0f} ms]\033[0m", flush=True)

    def _on_tts_idle(self) -> None:
        with self._lock:
            t, self._timing_pending = self._timing_pending, None
        if t is not None:
            self._write_timing(t)

    def _flush_timing(self, note: str) -> None:
        """A reply cut off or overtaken before its speech ended: log it as of now."""
        with self._lock:
            t, self._timing_pending = self._timing_pending, None
        if t is not None:
            self._write_timing(t, note)

    def _init_event_state(self) -> None:
        """Set up the state _on_ws_event reads, before the RPC client starts."""
        self.chat_id = ""  # real id set by _ensure_chat(); "" matches no event
        # Turn streaming state
        self._lock = threading.Lock()
        self._chunker = chunker.Chunker()
        self._turn_active = False
        self._speech_end_ts = 0.0
        self._stt_ms = 0.0
        self._send_ts = 0.0
        self._ttft_ms = 0.0
        self._first_audio_logged = False
        self._first_audio_ms: float | None = None
        # The steps behind the first spoken word, for the voice log's timing line.
        self._turn_wait_ms: float | None = None   # silence waited before the turn ended
        self._recall_ms: float | None = None      # memory lookup before the send
        self._first_text_ts = 0.0                 # first word of reply text
        self._voice_ms: float | None = None       # first text -> first audio
        # A finished turn's timing, waiting for its speech to end (see _on_tts_idle).
        self._timing_pending: dict[str, Any] | None = None
        self._block_had_delta = False
        self._turn_ignored = False
        self._turn_ended = False
        self._active_send_rid = 0
        self._spoken_ids: set[str] = set()
        self._reply_buf: list[str] = []
        self._convo_until = 0.0 if self.use_wake else float("inf")
        # The wake word's audio is dropped before STT, so the next utterance is
        # addressed even though its transcript won't contain the wake word.
        self._wake_pending = False
        self._notices: queue.Queue[str] = queue.Queue()
        self._brief_queue: queue.Queue[dict[str, str]] = queue.Queue()
        self._dispatch_lock = threading.Lock()
        self._dispatch_inflight: set[str] = set()
        # Set once self.rpc is assigned; the RPC reader thread can fire events
        # (and so start collector threads) before the constructor returns.
        self._rpc_ready = threading.Event()

    def _on_ws_event(self, event: str, payload: Any) -> None:
        if not isinstance(payload, dict):
            return

        if event == "chats:push":
            cid = payload.get("chatId")
            kind = payload.get("kind")

            if cid == self.chat_id:
                if kind == "delta" and not payload.get("thought"):
                    delta = str(payload.get("text") or "")
                    if not delta:
                        return
                    with self._lock:
                        if not self._turn_active:
                            return
                        if self._ttft_ms == 0.0 and self._send_ts > 0:
                            self._first_text_ts = time.monotonic()
                            self._ttft_ms = (self._first_text_ts - self._send_ts) * 1000
                        self._block_had_delta = True
                        self._reply_buf.append(delta)
                        pieces = self._chunker.feed(delta)
                        now_t = time.monotonic()
                        stream_now = (now_t - self._last_delta_emit) >= 0.12
                        if stream_now:
                            self._last_delta_emit = now_t
                            live_txt = "".join(self._reply_buf).replace("[end]", "").replace("[END]", "").replace("[ignore]", "").strip()
                            if live_txt:
                                self._last_reply = live_txt
                    if stream_now:
                        self._emit_state("speaking" if self.tts.speaking else "thinking", force=True)
                    for piece in pieces:
                        self._say(piece)

                elif kind == "items":
                    # ZumiBot emits clearStreaming=True after EACH thinking/tool/assistant block,
                    # NOT only at the end of the turn! Flush the current block and stay active
                    # until the `chats:send` RPC itself settles.
                    to_speak: list[str] = []
                    with self._lock:
                        if not self._turn_active:
                            return
                        if payload.get("clearStreaming"):
                            to_speak.extend(self._chunker.flush())
                            self._turn_ignored |= self._chunker.ignore
                            self._turn_ended |= self._chunker.end
                        items = payload.get("items") or []
                        for it in items:
                            if not isinstance(it, dict) or it.get("type") != "assistant":
                                continue
                            iid = str(it.get("id") or "")
                            if iid and iid in self._spoken_ids:
                                continue
                            if iid:
                                self._spoken_ids.add(iid)
                            txt = str(it.get("text") or "").strip()
                            # Fallback: if this assistant item wasn't streamed via `delta`, speak it now
                            if txt and not self._block_had_delta:
                                if self._ttft_ms == 0.0 and self._send_ts > 0:
                                    self._first_text_ts = time.monotonic()
                                    self._ttft_ms = (self._first_text_ts - self._send_ts) * 1000
                                self._reply_buf.append(txt)
                                fb = chunker.Chunker()
                                to_speak.extend(fb.feed(txt))
                                to_speak.extend(fb.flush())
                                self._turn_ignored |= fb.ignore
                                self._turn_ended |= fb.end
                        if payload.get("clearStreaming"):
                            self._block_had_delta = False
                            self._chunker = chunker.Chunker()
                    for piece in to_speak:
                        self._say(piece)

                elif kind == "approvals" and int(payload.get("pending") or 0) > 0:
                    self._notices.put("Sir, I need your approval on a card in ZumiBot.")

            else:
                # Proactive notice for OTHER ZumiBot chats needing approval
                if kind == "approvals" and int(payload.get("pending") or 0) > 0:
                    agent = payload.get("agent") or "A ZumiBot"
                    self._notices.put(f"Sir, {agent} is waiting for your approval in ZumiBot.")
                elif kind == "meta" and cid:
                    meta = payload.get("meta")
                    if isinstance(meta, dict) and not meta.get("running") and meta.get("replyAt"):
                        self._maybe_collect_dispatch(str(cid), float(meta.get("replyAt") or 0))

        elif event == "notify:show":
            cid = str(payload.get("chatId") or "")
            if cid and cid != self.chat_id:
                if self._is_tracked_dispatch(cid):
                    self._maybe_collect_dispatch(cid, time.time() * 1000)
                    return
                title = str(payload.get("title") or "ZumiBot").strip()
                body = str(payload.get("body") or "").strip()
                if body:
                    short = body[:180].replace("\n", " ")
                    self._notices.put(f"Update from {title}: {short}")

    def _load_dispatches(self) -> list[dict[str, Any]]:
        if not DISPATCH_TRACKER.exists():
            return []
        try:
            data = json.loads(DISPATCH_TRACKER.read_text(encoding="utf-8"))
            return data if isinstance(data, list) else []
        except (OSError, json.JSONDecodeError):
            return []

    def _is_tracked_dispatch(self, chat_id: str) -> bool:
        return any(d.get("chatId") == chat_id and d.get("status") == "running" for d in self._load_dispatches())

    def _maybe_collect_dispatch(self, chat_id: str, reply_at_ms: float) -> None:
        with self._dispatch_lock:
            if chat_id in self._dispatch_inflight:
                return
            items = self._load_dispatches()
            match = next((d for d in items if d.get("chatId") == chat_id and d.get("status") == "running"), None)
            if not match:
                return
            if reply_at_ms > 0 and reply_at_ms < float(match.get("dispatchedAt") or 0) * 1000 - 1000:
                return
            self._dispatch_inflight.add(chat_id)

        def _worker() -> None:
            try:
                if not self._rpc_ready.wait(30.0):
                    return
                page = self.rpc.call("chats:items", chat_id, timeout=10.0) or {}
                prev_ids = set(match.get("prevAssistantIds") or [])
                reply_text = ""
                for it in reversed(page.get("items") or []):
                    if not isinstance(it, dict):
                        continue
                    t = it.get("type")
                    iid = str(it.get("id") or "")
                    if t == "assistant" and (not iid or iid not in prev_ids):
                        reply_text = str(it.get("text") or "").strip()
                        if reply_text:
                            break
                    elif t == "error":
                        reply_text = f"Error: {it.get('text') or 'unknown error'}"
                        break
                if not reply_text:
                    return
                with self._dispatch_lock:
                    cur = self._load_dispatches()
                    for d in cur:
                        if d.get("chatId") == chat_id:
                            d["status"] = "done"
                            d["finishedAt"] = time.time()
                    tmp = DISPATCH_TRACKER.with_suffix(".tmp")
                    tmp.write_text(json.dumps(cur, indent=2) + "\n", encoding="utf-8")
                    tmp.replace(DISPATCH_TRACKER)
                self._brief_queue.put({
                    "agent": str(match.get("agent") or "ZumiBot"),
                    "task": str(match.get("task") or ""),
                    "reply": reply_text[:1500],
                })
            except Exception:
                log.exception("failed to collect dispatched ZumiBot result")
            finally:
                with self._dispatch_lock:
                    self._dispatch_inflight.discard(chat_id)

        threading.Thread(target=_worker, daemon=True, name="zumi-collect").start()

    def _on_send_done(self, rid: int, msg: dict[str, Any]) -> None:
        with self._lock:
            if rid != self._active_send_rid or not self._turn_active:
                return
            pieces = self._chunker.flush()
            ignored = self._turn_ignored or self._chunker.ignore
            ended = self._turn_ended or self._chunker.end
            full_reply = "".join(self._reply_buf).strip()
            clean_reply = full_reply.replace("[end]", "").replace("[END]", "").replace("[ignore]", "").strip()
            self._turn_active = False
            if not ignored:
                if ended:
                    # Drop to wake-word standby ("Hey Jarvis") even if we were in Live mode!
                    if self.wake is None:
                        self.wake = ears.WakeWord(self.cfg.wake_threshold)
                    self.use_wake = True
                    self._convo_until = 0.0
                else:
                    self._convo_until = (
                        time.monotonic() + self.cfg.conversation_window if self.use_wake else float("inf")
                    )
        for piece in pieces:
            self.tts.say(piece)
        if not msg.get("ok") and msg.get("error"):
            print(f"\033[31m  [Turn error: {msg['error']}]\033[0m", flush=True)
        elif clean_reply and not ignored:
            self._last_reply = clean_reply
            if self._convo_log is not None:
                self._convo_log.record(self._last_heard, clean_reply, session=self.chat_id)
                timing = {
                    "speech_end": self._speech_end_ts, "first_ms": self._first_audio_ms,
                    "stt_ms": self._stt_ms, "text_ms": self._stt_ms + self._ttft_ms,
                    "turn_wait_ms": self._turn_wait_ms, "recall_ms": self._recall_ms, "voice_ms": self._voice_ms,
                }
                with self._lock:
                    # Still speaking: _on_tts_idle logs it when the last piece ends.
                    wait = self.tts.speaking
                    self._timing_pending = timing if wait else None
                if not wait:
                    self._write_timing(timing)
            self._emit_state("standby" if ended else ("speaking" if self.tts.speaking else ("standby" if self.use_wake else "listening")), force=True)
            if not self.control_stdio:
                print(f"\033[1;32mJarvis:\033[0m {clean_reply}", flush=True)
        elif ignored:
            if not self.control_stdio:
                print("\033[90m  [ignored]\033[0m", flush=True)

    def _log_dropped(self, why: str, text: str) -> None:
        log.info("dropped %s, not a turn: %r", why, text[:80])
        if not self.control_stdio:
            print(f"\033[90m  [dropped {why}: {text[:80]}]\033[0m", flush=True)

    def _send_turn(self, text: str, *, stt_ms: float, speech_end_ts: float, addressed: bool,
                   turn_wait_ms: float | None = None) -> None:
        body = self._recall.correct_text(text) if self._recall is not None else text
        prefixes: list[str] = []
        if self._convo_log is not None and not self._carryover_sent:
            recent = self._convo_log.recent()
            self._carryover_sent = True
            if recent:
                prefixes.append(f"[Recent voice conversation carryover]\n{recent}")
        recall_ms: float | None = None
        if self._recall is not None:
            t_recall = time.monotonic()
            facts = self._recall.fetch(body)
            recall_ms = (time.monotonic() - t_recall) * 1000
            if facts:
                prefixes.append("[Relevant saved memory]\n" + "\n".join(f"- {f}" for f in facts))
        base = body if addressed else f"[heard without the wake word] {body}"
        prompt = ("\n\n".join(prefixes) + "\n\n" + base) if prefixes else base
        self._flush_timing("[overtaken]")
        with self._lock:
            self._chunker = chunker.Chunker()
            self._reply_buf.clear()
            self._last_reply = ""
            self._last_delta_emit = 0.0
            self._turn_active = True
            self._block_had_delta = False
            self._turn_ignored = False
            self._turn_ended = False
            self._speech_end_ts = speech_end_ts
            self._stt_ms = stt_ms
            self._send_ts = time.monotonic()
            self._ttft_ms = 0.0
            self._turn_wait_ms, self._recall_ms = turn_wait_ms, recall_ms
            self._first_text_ts, self._voice_ms = 0.0, None
            self._first_audio_logged = False
            self._first_audio_ms = None
            rid = self.rpc.fire(
                "chats:send", self.chat_id, prompt,
                on_done=lambda m: self._on_send_done(int(m.get("id") or 0), m),
            )
            self._active_send_rid = rid

    def _transcribe_long(self, pcm: Any) -> str:
        """Transcribe arbitrarily long speech without hitting model InputTooLong (~20-30s)."""
        chunk_samples = 20 * audio.RATE
        if len(pcm) <= chunk_samples:
            return ears.drop_prompt_echo(self.stt(pcm), self.cfg.stt_prompt)
        parts: list[str] = []
        step = 19 * audio.RATE  # 1s overlap across 20s slices
        for start in range(0, len(pcm), step):
            seg = pcm[start : start + chunk_samples]
            if len(seg) < audio.RATE // 2:
                break
            piece = ears.drop_prompt_echo(self.stt(seg), self.cfg.stt_prompt).strip()
            if piece:
                parts.append(piece)
        return " ".join(parts).strip()

    def _interrupt(self, *, wait_stop: bool = False) -> None:
        self.tts.stop()
        self._flush_timing("[interrupted]")
        with self._lock:
            was_active = self._turn_active
            self._turn_active = False
            self._active_send_rid = 0
        if was_active:
            try:
                if wait_stop:
                    self.rpc.call("chats:stop", self.chat_id, timeout=3.0)
                else:
                    self.rpc.fire("chats:stop", self.chat_id)
            except Exception:
                pass
        if not self.control_stdio:
            print("\n  \033[33m[Interrupted]\033[0m", flush=True)

    def run(self) -> None:
        if self.control_stdio:
            threading.Thread(target=self._stdin_loop, daemon=True, name="jarvis-stdin").start()
            self._emit_state("standby" if self.use_wake else "listening", force=True)
        else:
            mode_str = 'say "Hey Jarvis"' if self.use_wake else "open mic (no wake word)"
            print(f"\n\033[1;32mReady!\033[0m Mode: {mode_str}. Ctrl+C to stop.\n", flush=True)
        try:
            while not self._stop_req.is_set():
                # Update live phase for UI
                if self.tts.speaking:
                    self._emit_state("speaking")
                elif self._turn_active:
                    self._emit_state("thinking")
                else:
                    in_c = (not self.use_wake) or (time.monotonic() < self._convo_until)
                    self._emit_state("listening" if in_c else "standby")

                # Deliver queued background ZumiBot completion briefs to Jarvis when idle
                if not self.seg.in_speech and not self.tts.speaking and not self._turn_active and not self._muted:
                    try:
                        brief = self._brief_queue.get_nowait()
                        cb_prompt = (
                            f"[Background ZumiBot Finished]\n"
                            f"Agent: {brief['agent']}\n"
                            f"Task: {brief['task']}\n"
                            f"Result: {brief['reply']}\n\n"
                            f"Inform Sam concisely in 1-2 natural spoken sentences and advise the next logical step."
                        )
                        self._last_heard = f"({brief['agent']} finished)"
                        self._last_reply = ""
                        self._emit_state("thinking", force=True)
                        self._send_turn(cb_prompt, stt_ms=0.0, speech_end_ts=time.monotonic(), addressed=True)
                        continue
                    except queue.Empty:
                        pass

                # Speak proactive notices from other ZumiBots when idle
                if not self.seg.in_speech and not self.tts.speaking and not self._turn_active and not self._muted:
                    try:
                        note = self._notices.get_nowait()
                        if not self.control_stdio:
                            print(f"\n\033[1;35m[Proactive Brief]\033[0m {note}", flush=True)
                        self._say(note)
                    except queue.Empty:
                        pass

                if self._muted:
                    time.sleep(0.1)
                    continue

                try:
                    chunk = self.mic.q.get(timeout=0.1)
                except queue.Empty:
                    continue

                now = time.monotonic()
                in_convo = (not self.use_wake) or (now < self._convo_until)

                # In standby: check both "Hey Jarvis" wake word AND allow one-shot "Jarvis, ..."
                # sentences via fast Canary 180M screening (just like original Jarvis!).
                if self.use_wake and not in_convo:
                    assert self.wake is not None
                    if self.wake.heard(chunk):
                        if not self.control_stdio:
                            print("\n\033[1;36m[Wake word heard]\033[0m", flush=True)
                        self._convo_until = now + self.cfg.conversation_window
                        self._wake_pending = True
                        self.seg.reset()
                        self._emit_state("listening")
                        continue

                s = self.seg.feed(chunk)
                # Fast barge-in (~0.12s via Canary screener) while speaking aloud
                if s.started and self.tts.speaking:
                    partial = self.seg.partial()
                    if partial is not None and len(partial) >= 6400:
                        heard = ears.drop_prompt_echo(
                            self.stt_fast(partial, log_heard=False), self.cfg.stt_prompt
                        ).strip()
                        recent_list = self.tts.recently_said(8.0)
                        if self._smart_spotter:
                            if spotter.is_echo(heard, recent_list, self._wake_phrase) or spotter.is_backchannel(heard):
                                self.seg.recheck(0.4)
                            elif spotter.is_stop(heard) or spotter.addressed(heard, self._wake_phrase) is not None or (
                                not aec.speakers_audible() or len(heard.split()) >= 2
                            ):
                                self._interrupt(wait_stop=False)
                            else:
                                self.seg.recheck(0.4)
                        else:
                            heard_low = heard.lower()
                            recent = " ".join(recent_list).lower()
                            is_echo = bool(heard_low and recent and heard_low in recent)
                            if heard_low and not is_echo and (
                                not aec.speakers_audible()
                                or len(heard_low.split()) >= 2
                                or any(k in heard_low for k in ("jarvis", "zumi", "stop", "wait", "hold", "cancel", "quiet", "no"))
                            ):
                                self._interrupt(wait_stop=False)
                            else:
                                self.seg.recheck(0.4)

                if s.pcm is not None:
                    speech_end_ts = time.monotonic() - s.silence
                    t0 = time.monotonic()
                    dur_sec = len(s.pcm) / audio.RATE
                    text = ""
                    if self.stt_fast is not self.stt:
                        if self.use_wake and not in_convo:
                            head = s.pcm[: 4 * audio.RATE]
                            head_txt = (self.stt_fast(head, log_heard=False) or "").strip()
                            if self._smart_spotter:
                                if spotter.addressed(head_txt, self._wake_phrase) is None:
                                    continue
                            else:
                                head_low = head_txt.lower()
                                wake_core = self._wake_phrase.lower().split()[-1]
                                if wake_core not in head_low and not any(w in head_low for w in ("jarvis", "jervis", "jarves", "zumi")):
                                    continue
                            self._convo_until = time.monotonic() + self.cfg.conversation_window
                            self._wake_pending = True
                            in_convo = True
                            self._emit_state("listening")
                        elif dur_sec < 3.0:
                            fast_txt = (self.stt_fast(s.pcm, log_heard=False) or "").strip()
                            if not fast_txt:
                                continue
                            if self._smart_spotter and (
                                spotter.is_stop(fast_txt) or spotter.is_end(fast_txt, self._wake_phrase) or spotter.is_reset(fast_txt)
                            ):
                                text = fast_txt
                            else:
                                fast_low = fast_txt.lower().rstrip(".!?,")
                                if fast_low in {
                                    "thank you", "thanks", "thanks jarvis", "thank you jarvis",
                                    "no thank you", "that will be all", "stop listening", "go to sleep",
                                    "stop", "cancel", "never mind", "nevermind", "quiet", "hold on",
                                    "yes", "yeah", "yep", "no", "nope", "okay", "ok", "sure", "go ahead",
                                }:
                                    text = fast_txt
                    elif self.use_wake and not in_convo:
                        continue
                    if not text:
                        text = self._transcribe_long(s.pcm)
                    stt_ms = (time.monotonic() - t0) * 1000
                    if not text:
                        continue
                    raw_text = text
                    # Jarvis's own voice leaking past echo cancellation: only while it was
                    # speaking (or just after), so a reply that reuses its words still counts.
                    seg_start = speech_end_ts + s.silence - dur_sec
                    spoke_over = self.tts.speaking or seg_start <= self.tts.last_heard() + 0.5
                    if spoke_over and spotter.is_echo(text, self.tts.recently_said(20.0), self._wake_phrase):
                        self._log_dropped("echo", text)
                        continue
                    if self._smart_spotter:
                        if spotter.is_noise(text):
                            continue
                        if spotter.is_reset(text):
                            self._reset_chat(skip_carryover=True)
                            self._say("Fresh conversation started.")
                            continue
                        if spotter.is_stop(text):
                            self._interrupt(wait_stop=True)
                            self._emit_state("standby" if self.use_wake else "listening", force=True)
                            continue
                        if self.use_wake and spotter.is_end(text, self._wake_phrase):
                            self._interrupt(wait_stop=True)
                            self._convo_until = 0.0
                            self._emit_state("standby", force=True)
                            continue
                        addr = spotter.addressed(text, self._wake_phrase)
                        addressed = (not self.use_wake) or self._wake_pending or (addr is not None)
                        if addr is not None:
                            if not addr:
                                self._convo_until = time.monotonic() + self.cfg.conversation_window
                                self._emit_state("listening", force=True)
                                continue
                            text = addr
                    else:
                        low = text.strip().lower().rstrip(".!?,")
                        words = low.split()
                        cancel_words = {"stop", "cancel", "never mind", "nevermind", "shut up", "quiet", "hold on"}
                        if self._turn_active and not self.tts.speaking:
                            if low in cancel_words:
                                self._interrupt(wait_stop=True)
                                self._emit_state("listening", force=True)
                                continue
                            if len(words) <= 3:
                                continue
                        addressed = (not self.use_wake) or self._wake_pending or (self._wake_phrase.lower().split()[-1] in text.lower())
                    # A fragment ("yeah, yeah", "and") nobody addressed to Jarvis must not cut
                    # off its reply or start a turn; the brain's [ignore] would come too late.
                    busy = self.tts.speaking or self._turn_active
                    if ((self.use_wake and not addressed) or busy) and spotter.is_fragment(raw_text) \
                            and not spotter.is_stop(raw_text) and spotter.addressed(raw_text, self._wake_phrase) is None:
                        self._log_dropped("fragment", raw_text)
                        continue
                    self._last_heard = text
                    self._last_reply = ""
                    if not self.control_stdio:
                        print(f"\n\033[1;34mYou:\033[0m {text}", flush=True)
                    if self.tts.speaking or self._turn_active:
                        self._interrupt(wait_stop=True)
                        if not self._smart_spotter and text.strip().lower().rstrip(".!?,") in {
                            "stop", "cancel", "never mind", "nevermind", "shut up", "quiet", "hold on"
                        }:
                            self._emit_state("listening", force=True)
                            continue
                    self._wake_pending = False
                    self._emit_state("thinking", force=True)
                    self._send_turn(text, stt_ms=stt_ms, speech_end_ts=speech_end_ts, addressed=addressed,
                                    turn_wait_ms=s.silence * 1000)
        except KeyboardInterrupt:
            pass
        finally:
            self.tts.close()
            self.mic.close()
            if self.aec:
                self.aec.close()
            self.rpc.close()
            if not self.control_stdio:
                print("\nJarvis voice link stopped.")


def run_gemini_live_mode(control_stdio: bool) -> None:
    """Native Gemini Live API mode wired to ZumiBot's side panel & non-blocking ZumiBot dispatch."""
    import asyncio
    import subprocess
    from google import genai
    from google.genai import types

    api_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")
    model = os.environ.get("JARVIS_GEMINI_MODEL", "gemini-4-live").strip() or "gemini-4-live"
    voice_name = os.environ.get("JARVIS_GEMINI_VOICE", "Charon").strip() or "Charon"
    cfg = Config.load()
    stdout_lock = threading.Lock()
    muted = threading.Event()
    stop_req = threading.Event()
    last_heard = [""]
    last_reply = [""]

    def emit(phase: str, err: str | None = None) -> None:
        if not control_stdio:
            return
        payload = {
            "type": "state",
            "phase": phase,
            "muted": muted.is_set(),
            "mode": "live",
            "agent": f"gemini:{model}",
            "chatId": None,
            "lastHeard": last_heard[0],
            "lastReply": last_reply[0],
            "lastError": err,
        }
        with stdout_lock:
            sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
            sys.stdout.flush()

    if not api_key:
        emit("error", "Set your Gemini API key in Settings -> J.A.R.V.I.S. first.")
        raise SystemExit("GEMINI_API_KEY not configured")

    # Generic persona + optional local context files if present in working directory
    ctx_parts = [
        "You are J.A.R.V.I.S., the user's composed, sharp voice assistant inside ZumiBot.",
        "Speak naturally in concise plain English (1-3 sentences unless brainstorming).",
        "Use `dispatch_zumibot` to run coding, research, or testing tasks in parallel without blocking.",
    ]
    for rel in ("SETTINGS.md", "TELOS.md", ".agents/rules/mem0-profile.md"):
        p = Path(DEFAULT_CWD) / rel
        if p.exists():
            try:
                ctx_parts.append(f"--- {rel} ---\n" + p.read_text(encoding="utf-8")[:2500])
            except OSError:
                pass
    sys_prompt = "\n\n".join(ctx_parts)

    def stdin_loop() -> None:
        for raw in sys.stdin:
            line = raw.strip()
            if not line:
                continue
            try:
                cmd = json.loads(line)
            except json.JSONDecodeError:
                continue
            act = cmd.get("cmd")
            if act == "stop":
                stop_req.set()
                break
            elif act == "mute":
                if cmd.get("muted"):
                    muted.set()
                else:
                    muted.clear()
                emit("listening")
            elif act == "new_chat":
                last_heard[0] = ""
                last_reply[0] = ""
                emit("listening")

    if control_stdio:
        threading.Thread(target=stdin_loop, daemon=True, name="gemini-stdin").start()
    emit("starting")

    async def _run() -> None:
        raw_mic = audio.pick_source(cfg.mic_prefer)
        aec_h = aec.EchoCanceller() if cfg.aec else None
        aec_ok = aec_h.start(mic=raw_mic) if aec_h else False
        mic = audio.Mic(device=aec.SOURCE if aec_ok else raw_mic)
        mic.start()

        player_lock = threading.Lock()
        player_proc: list[subprocess.Popen | None] = [None]

        def play_pcm(data: bytes) -> None:
            with player_lock:
                proc = player_proc[0]
                if proc is None or proc.poll() is not None:
                    proc = subprocess.Popen(
                        ["pw-play", "--raw", "--rate", "24000", "--channels", "1", "--format", "s16", "-"],
                        stdin=subprocess.PIPE, stderr=subprocess.DEVNULL,
                    )
                    player_proc[0] = proc
                try:
                    assert proc.stdin is not None
                    proc.stdin.write(data)
                    proc.stdin.flush()
                except BrokenPipeError:
                    player_proc[0] = None

        def kill_player() -> None:
            with player_lock:
                proc = player_proc[0]
                if proc is not None and proc.poll() is None:
                    proc.kill()
                player_proc[0] = None

        dispatch_bin = DISPATCH_BIN
        tools = [
            types.Tool(function_declarations=[
                types.FunctionDeclaration(
                    name="dispatch_zumibot",
                    description="Launch a ZumiBot agent (claude-coder, agy-coder, tester, etc.) in the background without blocking.",
                    parameters=types.Schema(
                        type=types.Type.OBJECT,
                        properties={
                            "agent": types.Schema(type=types.Type.STRING),
                            "task": types.Schema(type=types.Type.STRING),
                            "cwd": types.Schema(type=types.Type.STRING),
                        },
                        required=["agent", "task"],
                    ),
                ),
                types.FunctionDeclaration(
                    name="list_zumibots",
                    description="List available ZumiBot agents.",
                    parameters=types.Schema(type=types.Type.OBJECT, properties={}),
                ),
            ])
        ]

        live_cfg_kw: dict[str, Any] = {
            "response_modalities": ["AUDIO"],
            "system_instruction": types.Content(parts=[types.Part.from_text(text=sys_prompt)]),
            "tools": tools,
            "input_audio_transcription": types.AudioTranscriptionConfig(),
            "output_audio_transcription": types.AudioTranscriptionConfig(),
            "speech_config": types.SpeechConfig(
                voice_config=types.VoiceConfig(prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name=voice_name))
            ),
        }
        if "gemini-4-live" in model:
            live_cfg_kw["thinking_config"] = types.ThinkingConfig(thinking_level="MINIMAL")

        client = genai.Client(api_key=api_key, http_options={"api_version": "v1beta"})
        loop = asyncio.get_running_loop()
        u_buf: list[str] = []
        m_buf: list[str] = []

        try:
            async with client.aio.live.connect(model=model, config=types.LiveConnectConfig(**live_cfg_kw)) as session:
                emit("listening")

                async def send_loop() -> None:
                    while not stop_req.is_set():
                        if muted.is_set():
                            kill_player()
                            await asyncio.sleep(0.1)
                            continue
                        try:
                            chunk = await loop.run_in_executor(None, lambda: mic.q.get(timeout=0.1))
                        except queue.Empty:
                            continue
                        await session.send_realtime_input(
                            audio=types.Blob(data=chunk.tobytes(), mime_type="audio/pcm;rate=16000")
                        )

                async def recv_loop() -> None:
                    async for resp in session.receive():
                        if stop_req.is_set():
                            break
                        if resp.tool_call and resp.tool_call.function_calls:
                            out_resps = []
                            for fc in resp.tool_call.function_calls:
                                args = dict(fc.args or {})
                                if fc.name == "dispatch_zumibot":
                                    cmd = [dispatch_bin, "send", str(args.get("agent", "claude-coder")), str(args.get("task", ""))]
                                    if args.get("cwd"):
                                        cmd.extend(["--cwd", str(args["cwd"])])
                                    r = subprocess.run(cmd, capture_output=True, text=True, timeout=15)
                                    res = r.stdout.strip() or r.stderr.strip()
                                elif fc.name == "list_zumibots":
                                    r = subprocess.run([dispatch_bin, "list"], capture_output=True, text=True, timeout=15)
                                    res = r.stdout.strip() or r.stderr.strip()
                                else:
                                    res = f"Unknown tool {fc.name}"
                                out_resps.append(types.FunctionResponse(name=fc.name, id=fc.id, response={"result": res}))
                            await session.send_tool_response(function_responses=out_resps)

                        sc = resp.server_content
                        if not sc:
                            continue
                        if getattr(sc, "interrupted", False):
                            kill_player()
                            emit("listening")
                        if getattr(sc, "input_transcription", None) and sc.input_transcription.text:
                            u_buf.append(sc.input_transcription.text)
                            last_heard[0] = "".join(u_buf).strip()
                            last_reply[0] = ""
                            emit("thinking")
                        if getattr(sc, "output_transcription", None) and sc.output_transcription.text:
                            m_buf.append(sc.output_transcription.text)
                            last_reply[0] = "".join(m_buf).strip()
                        if sc.model_turn and sc.model_turn.parts:
                            for part in sc.model_turn.parts:
                                if part.inline_data and part.inline_data.data and not muted.is_set():
                                    emit("speaking")
                                    play_pcm(part.inline_data.data)
                        if getattr(sc, "turn_complete", False):
                            u_buf.clear()
                            m_buf.clear()
                            emit("listening")

                await asyncio.gather(send_loop(), recv_loop())
        finally:
            kill_player()
            mic.close()
            if aec_h:
                aec_h.close()

    try:
        asyncio.run(_run())
    except KeyboardInterrupt:
        pass


def run_ollama_mode(use_wake: bool, control_stdio: bool) -> None:
    """100% local offline voice mode: Qwen3-ASR + Ollama streaming + Kokoro TTS + ZumiBot dispatch."""
    import subprocess
    import urllib.request

    cfg = Config.load()
    model = os.environ.get("JARVIS_OLLAMA_MODEL", "qwen3:8b").strip() or "qwen3:8b"
    base_url = os.environ.get("JARVIS_OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")
    stdout_lock = threading.Lock()
    muted = threading.Event()
    stop_req = threading.Event()
    last_heard = [""]
    last_reply = [""]

    def emit(phase: str, err: str | None = None) -> None:
        if not control_stdio:
            return
        payload = {
            "type": "state",
            "phase": phase,
            "muted": muted.is_set(),
            "mode": "wake" if use_wake else "live",
            "agent": f"ollama:{model}",
            "chatId": None,
            "lastHeard": last_heard[0],
            "lastReply": last_reply[0],
            "lastError": err,
        }
        with stdout_lock:
            sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
            sys.stdout.flush()

    emit("starting")
    stt = ears.Transcriber(cfg.stt_model, cfg.stt_language, cfg.stt_backend, cfg.stt_prompt, cfg.stt_threads)
    turn_det = turn.TurnDetector(cfg.turn_model) if cfg.turn_model else None
    wake = ears.WakeWord(cfg.wake_threshold) if use_wake else None
    tts = voice.Voice(cfg)
    tts.wait_ready()

    raw_mic = audio.pick_source(cfg.mic_prefer)
    aec_h = aec.EchoCanceller() if cfg.aec else None
    aec_ok = aec_h.start(mic=raw_mic) if aec_h else False
    mic = audio.Mic(device=aec.SOURCE if aec_ok else raw_mic)
    mic.start()
    seg = audio.Segmenter(
        cfg.vad_aggressiveness, cfg.end_silence, max(60.0, cfg.max_command),
        cfg.barge_in, turn=turn_det, turn_silence=cfg.turn_silence, turn_wait=cfg.turn_wait,
    )

    history: list[dict[str, Any]] = [{
        "role": "system",
        "content": (
            "You are J.A.R.V.I.S., a composed, sharp, concise voice assistant inside ZumiBot. "
            "Reply in plain spoken English (1-3 sentences, no markdown). "
            "Use `dispatch_zumibot` to delegate coding or research tasks to background ZumiBot agents. "
            "If the user says thank you or stop listening, give a short sign-off followed by [end]."
        ),
    }]
    ollama_tools = [{
        "type": "function",
        "function": {
            "name": "dispatch_zumibot",
            "description": "Launch a ZumiBot agent in the background.",
            "parameters": {
                "type": "object",
                "properties": {
                    "agent": {"type": "string"},
                    "task": {"type": "string"},
                    "cwd": {"type": "string"},
                },
                "required": ["agent", "task"],
            },
        },
    }]

    def stdin_loop() -> None:
        nonlocal use_wake, wake
        for raw in sys.stdin:
            line = raw.strip()
            if not line:
                continue
            try:
                cmd = json.loads(line)
            except json.JSONDecodeError:
                continue
            act = cmd.get("cmd")
            if act == "stop":
                stop_req.set()
                break
            elif act == "mute":
                if cmd.get("muted"):
                    muted.set()
                    mic.pause()
                    tts.stop()
                else:
                    muted.clear()
                    mic.resume()
                emit("standby" if use_wake else "listening")
            elif act == "mode":
                want_wake = cmd.get("mode") == "wake"
                if want_wake and wake is None:
                    wake = ears.WakeWord(cfg.wake_threshold)
                use_wake = want_wake
                emit("standby" if use_wake else "listening")
            elif act == "new_chat":
                history[:] = history[:1]
                last_heard[0] = ""
                last_reply[0] = ""
                emit("standby" if use_wake else "listening")

    if control_stdio:
        threading.Thread(target=stdin_loop, daemon=True, name="ollama-stdin").start()

    convo_until = 0.0 if use_wake else float("inf")
    emit("standby" if use_wake else "listening")
    try:
        while not stop_req.is_set():
            if muted.is_set():
                time.sleep(0.1)
                continue
            try:
                chunk = mic.q.get(timeout=0.1)
            except queue.Empty:
                continue
            now = time.monotonic()
            in_convo = (not use_wake) or (now < convo_until)
            if use_wake and not in_convo:
                assert wake is not None
                if wake.heard(chunk):
                    convo_until = now + cfg.conversation_window
                    seg.reset()
                    emit("listening")
                continue
            s = seg.feed(chunk)
            if s.started and tts.speaking:
                tts.stop()
            if s.pcm is None:
                continue
            text = ears.drop_prompt_echo(stt(s.pcm), cfg.stt_prompt)
            if not text:
                continue
            last_heard[0] = text
            last_reply[0] = ""
            emit("thinking")
            history.append({"role": "user", "content": text})
            ch = chunker.Chunker()
            reply_parts: list[str] = []
            try:
                body = json.dumps({
                    "model": model,
                    "messages": history,
                    "tools": ollama_tools,
                    "think": False,
                    "stream": True,
                }).encode("utf-8")
                req = urllib.request.Request(f"{base_url}/api/chat", data=body, headers={"Content-Type": "application/json"})
                tcs: list[dict[str, Any]] = []
                with urllib.request.urlopen(req, timeout=60) as resp:
                    for raw_line in resp:
                        if not raw_line.strip():
                            continue
                        msg = json.loads(raw_line).get("message", {})
                        tok = msg.get("content", "")
                        if tok:
                            reply_parts.append(tok)
                            last_reply[0] = "".join(reply_parts).replace("[end]", "").strip()
                            for piece in ch.feed(tok):
                                emit("speaking")
                                tts.say(piece)
                        if msg.get("tool_calls"):
                            tcs.extend(msg["tool_calls"])
                for piece in ch.flush():
                    emit("speaking")
                    tts.say(piece)
                for tc in tcs:
                    fn = tc.get("function", {})
                    if fn.get("name") == "dispatch_zumibot":
                        args = fn.get("arguments", {})
                        if isinstance(args, str):
                            args = json.loads(args)
                        cmd = [DISPATCH_BIN, "send", str(args.get("agent", "claude-coder")), str(args.get("task", ""))]
                        if args.get("cwd"):
                            cmd.extend(["--cwd", str(args["cwd"])])
                        subprocess.run(cmd, capture_output=True, text=True, timeout=15)
                        if not reply_parts:
                            msg_txt = f"Dispatched to {args.get('agent', 'your agent')} in the background."
                            last_reply[0] = msg_txt
                            tts.say(msg_txt)
                full = "".join(reply_parts).strip()
                if full:
                    history.append({"role": "assistant", "content": full})
                if ch.end:
                    if wake is None:
                        wake = ears.WakeWord(cfg.wake_threshold)
                    use_wake = True
                    convo_until = 0.0
                    emit("standby")
                else:
                    convo_until = time.monotonic() + cfg.conversation_window if use_wake else float("inf")
                    emit("standby" if (use_wake and convo_until <= time.monotonic()) else "listening")
            except Exception as exc:
                emit("error", f"Ollama error: {exc}")
    except KeyboardInterrupt:
        pass
    finally:
        tts.close()
        mic.close()
        if aec_h:
            aec_h.close()


def main() -> None:
    p = argparse.ArgumentParser(description="Native Jarvis Local Voice Engine for ZumiBot")
    p.add_argument("--agent", default="jarvis-claude", help="ZumiBot agent name (jarvis-claude = Claude Code, jarvis = agy ACP)")
    p.add_argument("--cwd", default=DEFAULT_CWD, help="Working directory for a new Jarvis chat")
    p.add_argument("--no-wake", action="store_true", help="Open-mic live mode (no wake word required)")
    p.add_argument("--new-chat", action="store_true", help="Start a fresh Jarvis chat instead of resuming")
    p.add_argument("--control-stdio", action="store_true", help="Run under ZumiBot backend supervision (JSON stdio)")
    args = p.parse_args()

    logging.basicConfig(level=logging.WARNING, format="%(asctime)s %(name)s %(message)s")
    engine_mode = os.environ.get("JARVIS_VOICE_ENGINE", "local").strip().lower()
    if engine_mode == "gemini-live":
        run_gemini_live_mode(control_stdio=args.control_stdio)
        return
    if engine_mode == "ollama":
        run_ollama_mode(use_wake=not args.no_wake, control_stdio=args.control_stdio)
        return
    app = JarvisZumiVoice(
        agent_name=args.agent,
        cwd=args.cwd,
        use_wake=not args.no_wake,
        new_chat=args.new_chat,
        control_stdio=args.control_stdio,
    )
    app.run()


if __name__ == "__main__":
    main()
