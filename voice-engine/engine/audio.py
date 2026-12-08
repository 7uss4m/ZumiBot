"""Microphone capture, speech segmentation, and the little UI chimes."""
import collections
import logging
import queue
import subprocess
import threading
import time
from dataclasses import dataclass

import numpy as np
import webrtcvad

log = logging.getLogger("jarvis.audio")

RATE = 16000
CHUNK = 1280               # 80 ms: what openWakeWord wants per prediction
VAD_FRAME = 160            # 10 ms frames for webrtcvad
CHUNK_SEC = CHUNK / RATE


def pick_source(prefer: str) -> "str | None":
    """The first input whose name contains one of the comma-separated `prefer` words
    (e.g. a USB or Bluetooth headset), or None to use the system default."""
    try:
        out = subprocess.run(["pactl", "list", "short", "sources"], capture_output=True,
                             text=True, timeout=3).stdout
    except (OSError, subprocess.TimeoutExpired):
        return None
    names = [line.split("\t")[1] for line in out.splitlines() if line.count("\t") >= 1]
    names = [n for n in names if not n.endswith(".monitor") and not n.startswith(("jarvis_", "easyeffects"))]
    for word in (w.strip().lower() for w in prefer.split(",") if w.strip()):
        for n in names:
            if word in n.lower():
                return n
    return None


class Mic:
    """Streams 16 kHz mono int16 chunks from a PipeWire/Pulse source on a background
    thread, so audio keeps flowing while Jarvis thinks or speaks.

    `device`: a fixed source name; or `chooser`: a function returning the source to use
    (None = system default), re-checked every few seconds so plugging a headset in or
    out switches automatically."""

    RECHECK = 5.0

    def __init__(self, device=None, feed="", chooser=None):
        self.device = device
        self.chooser = chooser
        self.feed = feed
        self.feed_go = threading.Event()  # test feed starts once Jarvis is ready
        self.q: "queue.Queue[np.ndarray]" = queue.Queue(maxsize=400)  # ~32 s
        self.proc = None
        self._stop = threading.Event()
        self._paused = threading.Event()  # muted: no capture process at all
        self.thread = threading.Thread(target=self._run, daemon=True, name="mic")

    def start(self):
        if self.feed:
            self.thread = threading.Thread(target=self._run_feed, daemon=True, name="mic-feed")
        self.thread.start()

    def _run_feed(self):
        """Test mode: play a recording into the pipeline at real-time speed."""
        audio = np.fromfile(self.feed, dtype=np.int16)
        silence = np.zeros(CHUNK, dtype=np.int16)
        while not self.feed_go.is_set():
            self.q.put(silence)
            time.sleep(CHUNK_SEC)
        log.info("test feed: %s (%.1fs)", self.feed, len(audio) / RATE)
        t = time.monotonic()
        for i in range(0, len(audio) - CHUNK + 1, CHUNK):
            self.q.put(audio[i:i + CHUNK])
            t += CHUNK_SEC
            time.sleep(max(0.0, t - time.monotonic()))
        log.info("test feed finished")
        while not self._stop.is_set():
            self.q.put(silence)
            time.sleep(CHUNK_SEC)

    def _spawn(self):
        if self.chooser:
            dev = self.chooser()
            if dev != self.device:
                log.info("microphone: %s", dev or "system default")
            self.device = dev
        cmd = ["parec", "--format=s16le", f"--rate={RATE}", "--channels=1", "--latency-msec=40",
               "--client-name=Jarvis", "--stream-name=listening"]
        if self.device:
            # Pin it: tools like EasyEffects otherwise move every input onto their own source.
            cmd += [f"--device={self.device}", "--property=node.dont-move=true"]
        return subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)

    def _run(self):
        nbytes = CHUNK * 2
        while not self._stop.is_set():
            if self._paused.is_set():
                self._stop.wait(0.1)
                continue
            self.proc = self._spawn()
            buf = b""
            checked = time.monotonic()
            switching = False
            while not self._stop.is_set() and not self._paused.is_set():
                if self.chooser and time.monotonic() - checked > self.RECHECK:
                    checked = time.monotonic()
                    if self.chooser() != self.device:  # headset plugged in or out
                        switching = True
                        break
                data = self.proc.stdout.read(nbytes - len(buf))
                if not data:
                    break
                buf += data
                if len(buf) == nbytes:
                    chunk = np.frombuffer(buf, dtype=np.int16)
                    buf = b""
                    try:
                        self.q.put_nowait(chunk)
                    except queue.Full:  # consumer stalled: drop the oldest audio
                        self.q.get_nowait()
                        self.q.put_nowait(chunk)
            if self.proc.poll() is None:
                self.proc.kill()
                self.proc.wait()
            if switching or self._paused.is_set():
                continue
            if not self._stop.is_set():
                log.warning("microphone stream ended; restarting")
                self._stop.wait(1)

    def read(self, timeout=None) -> np.ndarray:
        return self.q.get(timeout=timeout)

    def pause(self):
        """Stop capturing and let go of the device (the mic mute)."""
        self._paused.set()
        proc = self.proc
        if proc and proc.poll() is None:
            proc.kill()  # unblocks the reader thread at once
        self.drain()

    def resume(self):
        self.drain()
        self._paused.clear()

    @property
    def paused(self) -> bool:
        return self._paused.is_set()

    def drain(self):
        """Throw away buffered audio (e.g. a chime) before listening."""
        while True:
            try:
                self.q.get_nowait()
            except queue.Empty:
                return

    def close(self):
        self._stop.set()
        if self.proc and self.proc.poll() is None:
            self.proc.kill()


@dataclass
class Segment:
    """Something the segmenter noticed in the last chunk."""
    started: bool = False          # speech has been going on for `barge_in` seconds
    pcm: "np.ndarray | None" = None  # a finished utterance (float32), if one just ended
    silence: float = 0.0           # how much trailing silence it took to decide it had ended
    by_turn: bool = False          # the turn detector ended it early
    early: "np.ndarray | None" = None  # the speech so far, at the start of a pause
    key: int = 0                   # same for `early` and `pcm` if nothing was said in between


class Segmenter:
    """Cuts the continuous mic stream into utterances using voice activity detection.
    Feed it every chunk; it reports when someone has started talking and hands back
    each utterance once it is followed by `end_silence` seconds of quiet.

    With a turn detector (jarvis.turn), it asks after `turn_silence` s of quiet (and
    every TURN_RECHECK s after that) whether the speaker sounds finished: if so the
    utterance ends right there; if not it waits up to `turn_wait` s, so a mid-sentence
    pause doesn't cut the user off.

    With `early` > 0 it also hands out the speech so far once the speaker has paused for
    `early` s, so it can be transcribed while the turn detector decides; `key` tells
    whether the finished utterance is still that same speech."""

    TURN_RECHECK = 0.4

    def __init__(self, aggressiveness: int, end_silence: float, max_len: float, barge_in: float,
                 turn=None, turn_silence: float = 0.4, turn_wait: float = 1.5, early: float = 0.0):
        self.vad = webrtcvad.Vad(aggressiveness)
        self.early = early
        self.spoken = 0  # voiced chunks ever seen: the `key` of what's been said so far
        self.end_silence = end_silence
        self.max_len = max_len
        self.barge_in = barge_in
        self.turn = turn
        self.turn_silence = turn_silence
        self.turn_wait = turn_wait
        self.reset()

    def reset(self):
        self.preroll = collections.deque(maxlen=4)  # ~320 ms before speech onset
        self.frames = []
        self.voiced_run = 0.0       # seconds of speech so far in this utterance
        self.silence = 0.0
        self.checked_at = 0.0       # silence length at the last turn check (0 = none yet)
        self.announced = False
        self.announce_at = self.barge_in  # speech needed before reporting `started`
        self.early_sent = False     # handed out `early` for the current pause

    def recheck(self, more: float):
        """Report `started` again once `more` s of further speech is heard (the first
        look at an interruption was too short to make out any words)."""
        self.announced = False
        self.announce_at = self.voiced_run + more

    @property
    def in_speech(self) -> bool:
        return bool(self.frames)

    def partial(self) -> "np.ndarray | None":
        """The utterance so far (float32), while one is in progress."""
        if not self.frames:
            return None
        return np.concatenate(self.frames).astype(np.float32) / 32768.0

    def voiced(self, chunk: np.ndarray) -> bool:
        raw = chunk.tobytes()
        hits = sum(self.vad.is_speech(raw[i * 2:(i + VAD_FRAME) * 2], RATE)
                   for i in range(0, CHUNK, VAD_FRAME))
        return hits >= 4  # at least 40 of the 80 ms

    def feed(self, chunk: np.ndarray) -> Segment:
        v = self.voiced(chunk)
        out = Segment()
        if not self.frames:
            self.preroll.append(chunk)
            if v:
                self.frames = list(self.preroll)
                self.voiced_run, self.silence = CHUNK_SEC, 0.0
                self.spoken += 1
            return out
        self.frames.append(chunk)
        if v:
            self.voiced_run += CHUNK_SEC
            self.silence = 0.0
            self.checked_at = 0.0
            self.spoken += 1
            self.early_sent = False
        else:
            self.silence += CHUNK_SEC
        if not self.announced and self.voiced_run >= self.announce_at - 1e-9:
            self.announced = out.started = True
        real = self.voiced_run >= 0.24  # not just a click or a cough
        done = (self.silence >= (self.turn_wait if self.turn else self.end_silence)
                or len(self.frames) * CHUNK_SEC >= self.max_len)
        if (self.early and real and not done and not self.early_sent
                and self.silence >= self.early - 1e-6):
            self.early_sent = True
            out.early = np.concatenate(self.frames).astype(np.float32) / 32768.0
            out.key = self.spoken
        if (not done and real and self.turn is not None and self.silence >= self.turn_silence - 1e-6
                and (not self.checked_at or self.silence - self.checked_at >= self.TURN_RECHECK - 1e-6)):
            self.checked_at = self.silence
            pcm = np.concatenate(self.frames).astype(np.float32) / 32768.0
            try:
                done = out.by_turn = self.turn.complete_prob(pcm) >= 0.5
            except Exception as e:  # never lose an utterance to the turn model
                log.warning("turn detector failed: %s", e)
                self.turn = None
        if done:
            if real:
                out.pcm = np.concatenate(self.frames).astype(np.float32) / 32768.0
                out.silence = self.silence
                out.key = self.spoken
            self.reset()
        return out


def _tone(freqs, dur=0.09, rate=24000, vol=0.18):
    out = []
    for f in freqs:
        t = np.arange(int(rate * dur)) / rate
        env = np.minimum(1, np.minimum(t, dur - t) * 60)  # soft attack/release
        out.append(np.sin(2 * np.pi * f * t) * env * vol)
    return np.concatenate(out).astype(np.float32).tobytes()


def _pulse(rate=24000, dur=0.3, vol=0.06):
    """A soft, slightly shimmering swell around 680 Hz (from the HUD sound set)."""
    t = np.arange(int(rate * dur)) / rate
    f = 660 * (700 / 660) ** (t / dur)
    ph = 2 * np.pi * np.cumsum(f) / rate
    sig = (np.sin(ph) + 0.5 * np.sin(2 * ph)) * (1 + 0.15 * np.sin(2 * np.pi * 3 * t))
    env = np.minimum(1, t / 0.008) * np.exp(-2.0 * t)
    return (sig * env * vol).astype(np.float32).tobytes()


CHIMES = {
    "wake": _tone([880, 1320]),            # rising: listening
    "done": _tone([1100, 740]),            # falling: conversation over
    "listening": _pulse(),                 # faint warm pulse: still listening for a follow-up
    "error": _tone([440, 330], dur=0.15),
}


def chime(name: str, wait: bool = False):
    """Play a cue. wait=True blocks until it has finished playing, so the mic
    doesn't record the chime as the start of a command."""
    try:
        p = subprocess.Popen(["pw-play", "--raw", "--format", "f32", "--rate", "24000",
                              "--channels", "1", "--media-role", "Notification", "-"],
                             stdin=subprocess.PIPE, stderr=subprocess.DEVNULL)
        p.stdin.write(CHIMES[name])
        p.stdin.close()
        if wait:
            p.wait(timeout=3)
            time.sleep(0.12)  # let the speaker/room tail die out
    except (OSError, subprocess.TimeoutExpired) as e:
        log.warning("chime failed: %s", e)
