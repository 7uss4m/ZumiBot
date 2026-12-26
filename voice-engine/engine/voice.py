"""Jarvis's voice: Kokoro (British voice bm_george), run by jarvis/tts_worker.py as a
child process with the Python of the user's Kokoro install. Text is queued in pieces
(see jarvis.chunker) and played back to back, so Jarvis can start talking as soon as
the first piece of Claude's reply exists."""
import json
import logging
import os
import re
import subprocess
import threading
import time
from pathlib import Path

from .config import voice_threads

log = logging.getLogger("jarvis.voice")
WORKER = Path(__file__).with_name("tts_worker.py")


def speakable(text: str) -> str:
    """Strip markdown and normalize dotted acronyms so Kokoro reads them naturally."""
    text = re.sub(r"```.*?```", " ", text, flags=re.S)
    text = re.sub(r"`([^`]*)`", r"\1", text)
    text = re.sub(r"!?\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"https?://\S+", "a link", text)
    text = re.sub(r"^\s*(#+|[-*•]|\d+\.)\s+", "", text, flags=re.M)
    text = re.sub(r"[*_~|>#]", "", text)
    text = re.sub(r"\bJ\.A\.R\.V\.I\.S\.?", "Jarvis", text, flags=re.I)
    return re.sub(r"[ \t]+", " ", text).strip()


PLAYBACK_LAG = 0.15   # audio written reaches the ear about this much later (pw-play)
CHARS_PER_SEC = 15.0  # bm_george's pace, to estimate a piece still being synthesised


def split_heard(pieces, now: float, lag: float = PLAYBACK_LAG) -> "tuple[str, str]":
    """Split what Jarvis was saying into (heard, not heard) at time `now`.

    `pieces`: (text, starts playing at, seconds of audio so far, all of it written) in
    order. A piece cut mid-way is split by words in proportion to how much played."""
    heard, unheard = [], []
    for text, t, dur, done in pieces:
        played = -1.0 if t is None or unheard else now - lag - t
        if played <= 0:
            unheard.append(text)
            continue
        total = dur if done else max(dur, len(text) / CHARS_PER_SEC)
        if played >= total:
            heard.append(text)
            continue
        words = text.split()
        k = int(len(words) * played / total)
        if k:
            heard.append(" ".join(words[:k]))
        unheard.append(" ".join(words[k:]))
    return " ".join(heard), " ".join(unheard)


def worker_env(base) -> dict:
    """Environment for the Kokoro worker. MALLOC_ARENA_MAX: glibc gives each thread
    that allocates its own malloc arena, and torch's threads keep the memory they free
    in theirs, so the worker's RSS creeps up reply after reply. Two arenas cap that.
    A value already set by the user wins."""
    return dict(base, HF_HUB_OFFLINE="1", MALLOC_ARENA_MAX=base.get("MALLOC_ARENA_MAX", "2"))


class Voice:
    def __init__(self, cfg):
        self.cfg = cfg
        self.lock = threading.Lock()
        self.gen = 0               # bumped by stop(); the worker drops older pieces
        self.next_id = 0
        self.last_id = None        # the last piece queued in this generation
        # What he said recently, for the echo guard: [time last heard, text]. Stamped when
        # queued, then again as the piece plays, so a sentence queued early in a long reply
        # still counts as "just said" while it is coming out of the speakers.
        self.history: "list[list]" = []
        self._heard_at: "dict[int, list]" = {}  # piece id -> its history entry
        self.pieces: "dict[int, list]" = {}  # id -> [text, t, dur, done] of what's queued/playing
        self.on_start = None       # called when audio starts after a quiet spell
        self.on_idle = None        # called when the last queued piece has finished playing
        self.closing = False
        self._busy = threading.Event()
        self._ready = threading.Event()
        self._prerender: "list[str]" = []
        self._start_worker()

    # -- worker process ---------------------------------------------------------------
    def _start_worker(self):
        cpus = self.cfg.tts_cpus
        threads = self.cfg.tts_threads or (voice_threads(cpus) if cpus else 4)
        limit = ["nice", "-n", "10"] + (["taskset", "-c", cpus] if cpus else [])
        self._ready.clear()
        self.proc = subprocess.Popen(
            limit + [self.cfg.tts_python, "-I", "-W", "ignore", str(WORKER), "--voice", self.cfg.tts_voice,
                     "--speed", str(self.cfg.tts_speed), "--threads", str(threads)],
            env=worker_env(os.environ), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, text=True, bufsize=1)
        proc = self.proc
        threading.Thread(target=self._events, args=(proc,), daemon=True, name="voice").start()
        threading.Thread(target=self._stderr, args=(proc,), daemon=True).start()

    def wait_ready(self, timeout=90):
        end = time.monotonic() + timeout
        while not self._ready.wait(0.3):
            if self.proc.poll() is not None:
                raise SystemExit("Kokoro voice worker exited during startup")
            if time.monotonic() > end:
                raise SystemExit("Kokoro voice worker did not start")
        log.info("voice ready (%s on CPUs %s)", self.cfg.tts_voice, self.cfg.tts_cpus or "any")

    def _send(self, **req):
        try:
            self.proc.stdin.write(json.dumps(req) + "\n")
            self.proc.stdin.flush()
            return True
        except (BrokenPipeError, OSError, ValueError) as e:
            log.error("voice worker unreachable: %s", e)
            return False

    def _events(self, proc):
        for line in proc.stdout:
            try:
                ev = json.loads(line)
            except json.JSONDecodeError:
                continue
            kind = ev.get("ev")
            if kind == "ready":
                self._ready.set()
                if self._prerender:
                    self._send(cmd="prerender", texts=self._prerender)
            elif kind == "start" and ev.get("gen") == self.gen:
                if self.on_start:
                    self.on_start()
            elif kind == "audio":
                with self.lock:
                    piece = self.pieces.get(ev.get("id"))
                    if piece is not None and ev.get("gen") == self.gen:
                        piece[1:] = [ev.get("t"), ev.get("dur", 0.0), ev.get("done", False)]
                    entry = self._heard_at.get(ev.get("id"))
                    if entry is not None:
                        entry[0] = time.monotonic()
            elif kind == "idle":
                with self.lock:
                    if ev.get("gen") == self.gen and ev.get("id") == self.last_id:
                        self._busy.clear()
                        self.pieces.clear()  # all of it was heard
                        self._stamp_heard()
                        done = True
                    else:
                        done = False
                if done and self.on_idle:
                    self.on_idle()
        # The worker died (or is being closed).
        with self.lock:
            self._busy.clear()
        if not self.closing and proc is self.proc:
            log.warning("voice worker died (code %s); restarting", proc.wait())
            time.sleep(1)
            self._start_worker()

    @staticmethod
    def _stderr(proc):
        for line in proc.stderr:
            if line.strip():
                log.info("kokoro: %s", line.rstrip()[:300])

    # -- speaking -----------------------------------------------------------------------
    def say(self, text: str):
        """Queue a piece of speech; it plays as soon as the ones before it have."""
        text = speakable(text)
        if not text:
            return
        with self.lock:
            self.history = [h for h in self.history if time.monotonic() - h[0] < 60][-40:]
            entry = [time.monotonic(), text]
            self.history.append(entry)
            self.next_id += 1
            self._heard_at[self.next_id] = entry
            self.last_id = self.next_id
            self.pieces[self.next_id] = [text, None, 0.0, False]
            self._busy.set()
            if not self._send(cmd="say", gen=self.gen, id=self.next_id, text=text):
                self._busy.clear()

    def prerender(self, texts):
        """Synthesise fixed phrases ahead of time so they play instantly."""
        texts = [t for t in (speakable(t) for t in texts) if t]
        self._prerender = list(dict.fromkeys(self._prerender + texts))  # resent if the worker restarts
        if self._ready.is_set():
            self._send(cmd="prerender", texts=texts)

    def recently_said(self, seconds: float = 15.0) -> "list[str]":
        """What Jarvis said in the last `seconds` (including anything still queued or playing)."""
        cutoff = time.monotonic() - seconds
        recent = [t for ts, t in self.history if ts >= cutoff]
        with self.lock:  # still queued or playing: about to be (or being) heard
            pending = [p[0] for _, p in sorted(self.pieces.items())]
        recent += [t for t in pending if t not in recent]
        if self.speaking and self.history and not recent:
            recent = [self.history[-1][1]]  # a long sentence that started earlier
        return recent

    def stop(self) -> "tuple[str, str]":
        """Cut Jarvis off mid-sentence and drop anything queued. Returns (what the
        listener heard, what they didn't) of the speech in progress, leaving out the
        fixed phrases ("One moment.")."""
        with self.lock:
            now = time.monotonic()
            fixed = set(self._prerender)
            pieces = [p for _, p in sorted(self.pieces.items()) if p[0] not in fixed]
            self.pieces.clear()
            self._stamp_heard()
            self.gen += 1
            self.last_id = None
            self._send(cmd="stop", gen=self.gen)
            self._busy.clear()
        return split_heard(pieces, now)

    def last_heard(self) -> float:
        """monotonic() time Jarvis's voice was last coming out (0 if never)."""
        with self.lock:
            return max((h[0] for h in self.history), default=0.0)

    def _stamp_heard(self):
        """Mark every piece of this reply as heard just now (it finished or was cut off).
        Call with the lock held."""
        now = time.monotonic()
        for entry in self._heard_at.values():
            entry[0] = now
        self._heard_at.clear()

    @property
    def speaking(self) -> bool:
        return self._busy.is_set()

    def close(self):
        self.closing = True
        if self.proc.poll() is None:
            try:
                self.proc.stdin.close()  # the worker stops and exits on EOF
                self.proc.wait(timeout=3)
            except (OSError, subprocess.TimeoutExpired):
                self.proc.kill()
