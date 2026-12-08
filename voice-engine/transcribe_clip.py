#!/usr/bin/env python3
"""Local speech-to-text worker for ZumiBot Voice Input.

Decodes browser audio (webm, ogg, m4a, wav) to 16 kHz mono float32 PCM via ffmpeg
and transcribes locally with Qwen3-ASR 0.6B or Canary 180M via transcribe_cpp.

Usage:
  # Persistent warm daemon (newline-delimited JSON on stdin/stdout):
  python transcribe_clip.py --daemon

  # Single-shot:
  python transcribe_clip.py --file /tmp/clip.webm --lang auto --model qwen3-0.6b
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path

import numpy as np

SAMPLE_RATE = 16000
CHUNK_SEC = 20.0
CHUNK_SAMPLES = int(CHUNK_SEC * SAMPLE_RATE)
_CJK_RE = re.compile(r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]")


def find_model(kind: str) -> str | None:
    cache_home = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache"))
    data_home = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share"))
    if kind == "canary-180m":
        candidates = [
            cache_home / "jarvis" / "canary-180m-flash-q4_k_m.gguf",
            data_home / "com.pais.handy" / "models" / "canary-180m-flash-q4_k_m.gguf",
            data_home / "zumibot" / "models" / "canary-180m-flash-q4_k_m.gguf",
        ]
    else:
        candidates = [
            cache_home / "jarvis" / "Qwen3-ASR-0.6B-Q4_K_M.gguf",
            data_home / "zumibot" / "models" / "Qwen3-ASR-0.6B-Q4_K_M.gguf",
        ]
    for p in candidates:
        if p.exists():
            return str(p)
    return None


def decode_to_pcm(path: str) -> np.ndarray:
    proc = subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            path,
            "-f",
            "f32le",
            "-ac",
            "1",
            "-ar",
            str(SAMPLE_RATE),
            "pipe:1",
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=30,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg decode failed (exit {proc.returncode})")
    if not proc.stdout:
        return np.zeros(0, dtype=np.float32)
    return np.frombuffer(proc.stdout, dtype=np.float32).copy()


class LocalRunner:
    def __init__(self) -> None:
        self._loaded_kind: str | None = None
        self._model = None
        self._session = None

    def _ensure_model(self, kind: str) -> None:
        if self._loaded_kind == kind and self._session is not None:
            return
        import transcribe_cpp

        model_path = find_model(kind)
        if not model_path and kind == "canary-180m":
            model_path = find_model("qwen3-0.6b")
            kind = "qwen3-0.6b"
        if not model_path:
            raise RuntimeError(f"Local STT model not found ({kind}). Run Local Setup in Settings -> J.A.R.V.I.S.")
        threads = max(1, min(6, (os.cpu_count() or 4) // 2))
        self._model = transcribe_cpp.Model(model_path, backend="cpu")
        self._session = self._model.session(n_threads=threads)
        self._loaded_kind = kind

    def transcribe(self, path: str, lang: str = "auto", kind: str = "qwen3-0.6b") -> str:
        from transcribe_cpp.errors import InputTooLong, InputTooShort, OutputTruncated

        pcm = decode_to_pcm(path)
        if len(pcm) < int(0.15 * SAMPLE_RATE):
            return ""

        # Drop near-silent clips so Qwen3-ASR doesn't hallucinate on pure zero/dead mic
        rms = float(np.sqrt(np.mean(pcm * pcm)))
        peak = float(np.max(np.abs(pcm)))
        if rms < 0.0003 or peak < 0.002:
            return ""
        # Gently boost quiet speech without ever over-amplifying room noise (max 3x gain)
        if rms >= 0.003 and peak < 0.25:
            gain = min(3.0, 0.4 / peak)
            pcm = np.clip(pcm * gain, -1.0, 1.0).astype(np.float32)

        self._ensure_model(kind)
        req_lang = None if lang == "auto" else lang

        def run_slice(chunk: np.ndarray, force_lang: str | None = req_lang) -> str:
            try:
                res = self._session.run(chunk, language=force_lang)
                text = (res.text or "").strip()
            except (OutputTruncated, InputTooShort, InputTooLong):
                return ""
            # Qwen3-ASR in auto mode occasionally misdetects quiet/accented speech as Chinese.
            # Since ZumiBot's voice languages are auto/en/ar, retry as English if CJK appears.
            if force_lang is None and text and _CJK_RE.search(text):
                return run_slice(chunk, force_lang="en")
            if text in {".", "。", ",", "،", "?", "؟", "!"}:
                return ""
            return text

        if len(pcm) <= CHUNK_SAMPLES:
            return run_slice(pcm)

        parts: list[str] = []
        for start in range(0, len(pcm), CHUNK_SAMPLES):
            sl = pcm[start : start + CHUNK_SAMPLES]
            if len(sl) < int(0.25 * SAMPLE_RATE):
                continue
            t = run_slice(sl)
            if t:
                parts.append(t)
        return " ".join(parts).strip()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--daemon", action="store_true")
    ap.add_argument("--file", default="")
    ap.add_argument("--lang", default="auto")
    ap.add_argument("--model", default="qwen3-0.6b")
    args = ap.parse_args()

    runner = LocalRunner()

    if not args.daemon:
        try:
            text = runner.transcribe(args.file, lang=args.lang, kind=args.model)
            print(json.dumps({"ok": True, "text": text}), flush=True)
            return 0
        except Exception as exc:
            print(json.dumps({"ok": False, "error": str(exc)}), flush=True)
            return 1

    # Warm daemon loop
    print(json.dumps({"ready": True}), flush=True)
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = ""
        try:
            req = json.loads(line)
            req_id = str(req.get("id", ""))
            if req.get("cmd") == "ping":
                kind = str(req.get("model", "qwen3-0.6b"))
                ok = find_model(kind) is not None
                print(json.dumps({"id": req_id, "ok": ok}), flush=True)
                continue
            text = runner.transcribe(
                str(req.get("path", "")),
                lang=str(req.get("lang", "auto")),
                kind=str(req.get("model", "qwen3-0.6b")),
            )
            print(json.dumps({"id": req_id, "ok": True, "text": text}), flush=True)
        except Exception as exc:
            print(json.dumps({"id": req_id, "ok": False, "error": str(exc)}), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
