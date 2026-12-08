#!/usr/bin/env python3
"""Jarvis's voice worker: keeps Kokoro loaded and speaks a queue of text pieces with
no gaps between them. Jarvis starts it as a child process with the Python of the
user's Kokoro install (which has torch and kokoro) and talks to it over stdin/stdout,
one JSON object per line. (The user's own `speak` daemon is separate and untouched.)

Commands (stdin):
  {"cmd": "say", "gen": 3, "id": 17, "text": "..."}  queue a piece
  {"cmd": "stop", "gen": 4}       cut off now, drop the queue; older gens are ignored
  {"cmd": "prerender", "texts": [...]}  synthesise these in idle time and keep them,
                                  so saying them later starts instantly
Events (stdout):
  {"ev": "ready"}
  {"ev": "start", "gen": 3, "id": 17}  audio began (first piece after a quiet spell)
  {"ev": "idle", "gen": 3, "id": 17}   finished playing everything up to piece 17
  {"ev": "audio", "gen": 3, "id": 17, "t": 1234.5, "dur": 2.1, "done": false}
      piece 17 plays from monotonic time t (the same clock as the parent's
      time.monotonic()) for dur s so far; done = all of it has been written. Sent after
      each part, so the parent knows how much of a reply was heard when it is cut off.

Pieces are synthesised while the previous one plays, and written to one pw-play
stream, so speech is continuous as long as synthesis runs faster than real time
(about 5x on the P-cores). Kokoro works on whole pieces, so the delay before the
first word is the time to synthesise the first piece: keep it short."""
import argparse
import fcntl
import json
import os
import queue
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

import numpy as np

RATE = 24000
F_SETPIPE_SZ = 1031
DRAIN_MARGIN = 0.15  # pw-play's own buffering beyond what we have written

_out = threading.Lock()


def emit(**ev):
    with _out:
        sys.stdout.write(json.dumps(ev) + "\n")
        sys.stdout.flush()


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def _find_onnx_files() -> "tuple[str, str] | None":
    cache_home = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache"))
    data_home = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share"))
    for base in (cache_home / "jarvis", data_home / "zumibot" / "models"):
        m = base / "kokoro-v1.0.onnx"
        v = base / "voices-v1.0.bin"
        if m.exists() and v.exists():
            return str(m), str(v)
    return None


class Worker:
    def __init__(self, voice: str, speed: float, threads: int, backend: str = "auto"):
        self.voice, self.speed = voice, speed
        self._backend = "onnx"
        self.lang = "en-gb" if voice.startswith("b") else "en-us"
        t = time.monotonic()

        pref = (backend or os.environ.get("JARVIS_TTS_BACKEND", "auto")).strip().lower()
        onnx_files = _find_onnx_files() if pref != "torch" else None
        if onnx_files is not None:
            os.environ["OMP_NUM_THREADS"] = str(threads)
            from kokoro_onnx import Kokoro
            import onnxruntime as ort

            model_path, voices_path = onnx_files
            opts = ort.SessionOptions()
            opts.intra_op_num_threads = threads
            opts.inter_op_num_threads = 1
            self.kokoro = Kokoro.from_session(
                ort.InferenceSession(model_path, sess_options=opts, providers=["CPUExecutionProvider"]),
                voices_path,
            )
            for _ in self.synth("Ready."):
                pass
            log(f"kokoro-onnx ready in {time.monotonic() - t:.2f}s ({voice}, {threads} threads)")
        else:
            import torch
            from kokoro import KPipeline

            self._backend = "torch"
            torch.set_num_threads(threads)
            self.kokoro = KPipeline(lang_code=voice[0], repo_id="hexgrad/Kokoro-82M")
            for _ in self.synth("Ready."):  # warm up and load the voice
                pass
            log(f"kokoro (torch) ready in {time.monotonic() - t:.1f}s ({voice}, {threads} threads)")
        self.q: "queue.Queue[tuple[int, int, str] | None]" = queue.Queue()  # None = wake up
        self.gen = 0
        self.lock = threading.Lock()
        self.player = None
        self.cache: "dict[str, np.ndarray]" = {}
        self.to_prerender: "list[str]" = []
        threading.Thread(target=self.run, daemon=True, name="speak").start()

    def synth(self, text: str):
        if self._backend == "onnx":
            samples, _sr = self.kokoro.create(text, voice=self.voice, speed=self.speed, lang=self.lang)
            if samples is not None and len(samples) > 0:
                yield np.asarray(samples, dtype=np.float32)
        else:
            for r in self.kokoro(text, voice=self.voice, speed=self.speed):
                if r.audio is not None:
                    yield r.audio.numpy().astype(np.float32)

    # -- commands (stdin thread) ------------------------------------------------------
    def say(self, gen: int, id_: int, text: str):
        if gen >= self.gen:
            self.q.put((gen, id_, text))

    def stop(self, gen: int):
        with self.lock:
            self.gen = max(self.gen, gen)
            if self.player is not None and self.player.poll() is None:
                self.player.kill()
            self.player = None
        while True:
            try:
                self.q.get_nowait()
            except queue.Empty:
                break
        self.q.put(None)  # wake the worker so it notices the player is gone

    def prerender(self, texts):
        self.to_prerender += [t for t in texts if t and t not in self.cache]
        self.q.put(None)  # wake the worker if it is waiting for text

    # -- speaking (worker thread) -----------------------------------------------------
    def _open_player(self, gen):
        with self.lock:
            if gen != self.gen:
                return None
            p = subprocess.Popen(
                ["pw-play", "--raw", "--format", "f32", "--rate", str(RATE), "--channels", "1",
                 "--media-role", "Accessibility", "-"],
                stdin=subprocess.PIPE, stderr=subprocess.DEVNULL)
            try:  # room for ~10 s of audio, so synthesis never waits on playback
                fcntl.fcntl(p.stdin.fileno(), F_SETPIPE_SZ, 1 << 20)
            except OSError:
                pass
            self.player = p
            return p

    def _finish(self, player, gen, id_):
        """Nothing more to say: let the stream drain, then report idle."""
        try:
            player.stdin.close()
        except OSError:
            pass
        try:
            player.wait(timeout=10)
        except subprocess.TimeoutExpired:
            player.kill()
        with self.lock:
            if self.player is player:
                self.player = None
            current = gen == self.gen
        if current:
            emit(ev="idle", gen=gen, id=id_)

    def run(self):
        player, play_end, last = None, 0.0, None  # last = (gen, id) written to `player`
        while True:
            if player is not None and self.player is not player:
                player, last = None, None  # killed by stop()
            if player is None:
                if self.to_prerender and self.q.empty():
                    text = self.to_prerender.pop(0)
                    try:
                        self.cache[text] = np.concatenate(list(self.synth(text)))
                    except Exception as e:
                        log("prerender failed:", repr(e))
                    continue
                item = self.q.get()
            else:
                try:
                    item = self.q.get(timeout=max(0.0, play_end - time.monotonic()) + DRAIN_MARGIN)
                except queue.Empty:
                    self._finish(player, *last)
                    player, last = None, None
                    continue
            if item is None:  # just a wake-up
                continue
            gen, id_, text = item
            if gen != self.gen:
                continue
            if player is not None and self.player is not player:
                player, last = None, None  # stop() killed it while we waited
            if player is None:
                player = self._open_player(gen)
                if player is None:
                    continue
                play_end, started = time.monotonic(), False
            else:
                started = True
            piece_t, piece_dur = None, 0.0
            try:
                parts = [self.cache[text]] if text in self.cache else self.synth(text)
                for audio in parts:
                    if gen != self.gen:
                        break
                    player.stdin.write(audio.tobytes())
                    player.stdin.flush()
                    begins = max(play_end, time.monotonic())
                    piece_t = begins if piece_t is None else piece_t
                    piece_dur += len(audio) / RATE
                    play_end = begins + len(audio) / RATE
                    emit(ev="audio", gen=gen, id=id_, t=piece_t, dur=piece_dur, done=False)
                    if not started:
                        started = True
                        emit(ev="start", gen=gen, id=id_)
                else:
                    if piece_t is not None:
                        emit(ev="audio", gen=gen, id=id_, t=piece_t, dur=piece_dur, done=True)
            except (BrokenPipeError, ValueError, OSError):
                pass  # stopped mid-piece
            except Exception as e:  # never let one bad input kill the voice
                log("error:", repr(e))
            last = (gen, id_)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--voice", default="bm_george")
    ap.add_argument("--speed", type=float, default=1.0)
    ap.add_argument("--threads", type=int, default=4)
    ap.add_argument("--backend", default="")
    args = ap.parse_args()
    # Ctrl+C in Jarvis's terminal reaches us too; Jarvis stops us by closing stdin.
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    w = Worker(args.voice, args.speed, args.threads, backend=args.backend)
    emit(ev="ready")
    for line in sys.stdin:  # EOF: Jarvis has gone, so do we
        try:
            req = json.loads(line)
        except json.JSONDecodeError:
            continue
        cmd = req.get("cmd")
        if cmd == "say" and (req.get("text") or "").strip():
            w.say(int(req.get("gen", 0)), int(req.get("id", 0)), req["text"].strip())
        elif cmd == "stop":
            w.stop(int(req.get("gen", 0)))
        elif cmd == "prerender":
            w.prerender([t.strip() for t in req.get("texts", []) if isinstance(t, str)])
    w.stop(1 << 62)


if __name__ == "__main__":
    main()
