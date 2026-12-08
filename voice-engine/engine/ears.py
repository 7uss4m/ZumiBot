"""Wake word (openWakeWord "hey jarvis") and speech-to-text (Qwen3-ASR or Canary via
transcribe.cpp)."""
import logging
import re
import threading
import time

import numpy as np

log = logging.getLogger("jarvis.ears")

# What a prompted model says for silence or noise instead of nothing.
_FILLERS = {"the", "a", "uh", "um"}


def _words(text: str) -> "list[str]":
    return re.findall(r"[a-z0-9']+", text.lower())


def drop_prompt_echo(text: str, prompt: str) -> str:
    """Return "" for what a prompted model makes up from silence or noise; else `text`.

    Given a context prompt, Qwen3-ASR answers silence, fan noise and echo leftovers by
    repeating the prompt ("Voice commands to Jarvis. Names: VS Code, ..."), and without
    one by saying "The.". Real commands use a few of the prompt's words, never most of
    them, so only text that is mostly prompt words AND covers at least half of the
    prompt counts as an echo."""
    words = _words(text)
    if not words or (len(words) == 1 and words[0] in _FILLERS):
        return ""
    prompt_words = _words(prompt)
    if prompt_words:
        if len(words) <= len(prompt_words) and words == prompt_words[: len(words)]:
            return ""
        vocab = set(prompt_words)
        from_prompt = [w for w in words if w in vocab]
        if len(words) <= 4 and len(from_prompt) == len(words):
            return ""
        if len(from_prompt) >= 0.8 * len(words) and len(set(from_prompt)) >= 0.5 * len(vocab):
            return ""
    return text


class WakeWord:
    def __init__(self, threshold: float):
        import openwakeword
        from openwakeword.model import Model

        self.model = Model(wakeword_model_paths=[openwakeword.models["hey_jarvis"]["model_path"]])
        self.key = next(iter(self.model.models))
        self.threshold = threshold

    def heard(self, chunk: np.ndarray) -> bool:
        score = self.model.predict(chunk)[self.key]
        if score >= self.threshold:
            log.info("wake word (score %.2f)", score)
            self.reset()
            return True
        return False

    def reset(self):
        """Forget recent audio. model.reset() only clears the score history; the
        feature buffers still hold the last ~1.5 s (e.g. the wake phrase itself),
        which would re-trigger on the next chunk, so flush them with silence."""
        silence = np.zeros(1280, dtype=np.int16)
        for _ in range(20):
            self.model.predict(silence)
        self.model.reset()


class Transcriber:
    def __init__(self, model_path: str, language: str, backend: str = "cpu",
                 prompt: str = "", threads: int = 0):
        import transcribe_cpp

        if not model_path:
            raise SystemExit("No speech model: put Qwen3-ASR-0.6B-Q4_K_M.gguf in ~/.cache/jarvis "
                             "or download Canary 180M in Handy")
        self.language = language
        t = time.monotonic()
        self.model = transcribe_cpp.Model(model_path, backend=backend)
        self.session = self.model.session(n_threads=threads)
        # Only models that support a context prompt get one (others warn and ignore it).
        self.prompt = prompt if prompt and self.model.supports("context_prompt") else ""
        self.session.run(np.zeros(16000, dtype=np.float32), language=language)  # warm up GPU kernels
        log.info("speech model %s ready in %.1fs%s", self.model.arch, time.monotonic() - t,
                 " (with context prompt)" if self.prompt else "")

    def cancel(self):
        """Abort the transcription in progress on this model, from another thread (it
        raises transcribe_cpp.errors.Aborted there)."""
        self.session.cancel()

    def __call__(self, pcm: np.ndarray, early: bool = False, log_heard: bool = True) -> str:
        from transcribe_cpp.errors import InputTooLong, InputTooShort, OutputTruncated

        t = time.monotonic()
        try:
            raw = (self.session.run(pcm, language=self.language,
                                    prompt=self.prompt or None).text or "").strip()
        except (OutputTruncated, InputTooShort, InputTooLong) as e:
            # Noise or music can send the decoder into a loop (OutputRepetition is an
            # OutputTruncated); treat the segment as unintelligible rather than crashing.
            log.warning("could not transcribe %.1fs of audio: %s", len(pcm) / 16000, e)
            return ""
        text = drop_prompt_echo(raw, self.prompt)
        if raw and not text:
            log.info("ignored %r (not speech)", raw)
        if log_heard:
            log.info("heard%s %r (%.2fs for %.1fs audio)", " (early)" if early else "", text,
                     time.monotonic() - t, len(pcm) / 16000)
        return text


class Screened:
    """A fast model listens first; the accurate (slow) one runs only if it heard words.

    Most of what the mic picks up is noise, echo or other people (about three quarters
    of segments): Qwen3-ASR took 1.5-4 s of 4 cores for each, so an idle Jarvis in a
    lived-in room kept the CPU busy. Canary 180M answers "" for those in ~0.15 s."""

    def __init__(self, fast, accurate):
        self.fast, self.accurate = fast, accurate

    ALWAYS_CHECK = 3.0  # seconds: audio this long always gets the accurate model too

    def __call__(self, pcm: np.ndarray, early: bool = False) -> str:
        t = time.monotonic()
        if self.fast(pcm, early=early, log_heard=False).strip():
            return self.accurate(pcm, early=early)
        if len(pcm) < self.ALWAYS_CHECK * 16000:
            log.debug("no words (%.2fs for %.1fs audio)", time.monotonic() - t, len(pcm) / 16000)
            return ""
        # A long stretch the fast model made nothing of: too costly to lose a real
        # sentence on its word (2026-11-22 a 12 s sentence vanished here), so ask.
        text = self.accurate(pcm, early=early)
        if text:
            log.info("screen missed %.1fs of speech: %r", len(pcm) / 16000, text)
        return text

    def cancel(self):
        self.fast.cancel()
        self.accurate.cancel()


class Ahead:
    """Transcribes what the user said in the background as soon as they pause, while
    the turn detector is still deciding whether they have finished. If they have, and
    said nothing more, the text is ready (or nearly) instead of only starting then.

    `key` (from the Segmenter) says which speech a transcript is of: a transcript is
    used only for the utterance that ends with exactly that speech. One that turns out
    stale is cancelled, so the next transcription doesn't queue behind it. (That is
    safe because only Ahead and its caller, on one thread, use this model's session:
    interruption checks have their own.)"""

    STOP_WAIT = 1.0  # a cancelled run stops at its next decoding step

    def __init__(self, stt):
        self.stt = stt
        self.job: "dict | None" = None

    def start(self, pcm: np.ndarray, key: int):
        job = {"key": key, "text": None, "done": threading.Event()}

        def run():
            try:
                job["text"] = self.stt(pcm, early=True)
            except Exception as e:  # the normal transcription runs instead
                if type(e).__name__ != "Aborted":
                    log.warning("early transcription failed: %s", e)
            finally:
                job["done"].set()

        self._drop(self.job)
        self.job = job
        threading.Thread(target=run, daemon=True, name="stt-early").start()

    def _drop(self, job):
        """Stop a stale job and wait until it has (the next run would clear the cancel
        flag before the stale one saw it)."""
        if job is not None and not job["done"].is_set():
            self.stt.cancel()
            job["done"].wait(self.STOP_WAIT)

    def take(self, key: int) -> "str | None":
        """The early transcript of exactly this speech (waiting for it if it's still
        running), or None if there is none."""
        job, self.job = self.job, None
        if job is None or job["key"] != key:
            self._drop(job)
            return None
        job["done"].wait()
        return job["text"]
