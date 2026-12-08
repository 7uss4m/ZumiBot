#!/usr/bin/env python3
"""One-click generic installer for ZumiBot's Local Voice Engine.

Creates `$XDG_DATA_HOME/zumibot/jarvis-venv` (if needed), installs Python
dependencies, and downloads the local CPU voice models into `~/.cache/jarvis/`:
  - Qwen3-ASR 0.6B (Q4_K_M, ~400 MB) — speech-to-text
  - Smart Turn v3.2 (~8.6 MB) — end-of-turn detection
  - Kokoro-82M — downloaded automatically on first TTS load

Skips anything already installed on disk.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
DATA_HOME = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
CACHE_DIR = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache") / "jarvis"
VENV_DIR = DATA_HOME / "zumibot" / "jarvis-venv"

MODELS = [
    (
        "Qwen3-ASR-0.6B-Q4_K_M.gguf",
        "https://huggingface.co/handy-computer/Qwen3-ASR-0.6B-gguf/resolve/main/Qwen3-ASR-0.6B-Q4_K_M.gguf",
    ),
    (
        "smart-turn-v3.2-cpu.onnx",
        "https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/main/smart-turn-v3.2-cpu.onnx",
    ),
    (
        "kokoro-v1.0.onnx",
        "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx",
    ),
    (
        "voices-v1.0.bin",
        "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin",
    ),
]


def log(msg: str) -> None:
    print(msg, flush=True)


def find_uv() -> str | None:
    found = shutil.which("uv")
    if found:
        return found
    for candidate in (
        Path.home() / ".local/bin/uv",
        Path.home() / ".cargo/bin/uv",
        Path("/usr/local/bin/uv"),
    ):
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    return None


def ensure_venv() -> Path:
    py = VENV_DIR / "bin" / "python"
    uv = find_uv()
    if not py.exists():
        log(f"Creating local voice virtualenv at {VENV_DIR}...")
        VENV_DIR.parent.mkdir(parents=True, exist_ok=True)
        if uv:
            subprocess.check_call([uv, "venv", "--seed", str(VENV_DIR)])
        else:
            subprocess.check_call([sys.executable, "-m", "venv", str(VENV_DIR)])
    req = HERE / "requirements.txt"
    log("Installing Python voice dependencies...")
    if uv:
        subprocess.check_call([uv, "pip", "install", "--python", str(py), "-r", str(req)])
    else:
        has_pip = subprocess.run([str(py), "-m", "pip", "--version"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
        if not has_pip:
            log("Bootstrapping pip inside local voice virtualenv...")
            subprocess.check_call([str(py), "-m", "ensurepip", "--upgrade"])
        subprocess.check_call([str(py), "-m", "pip", "install", "-q", "-r", str(req)])
    return py


def download_models() -> None:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    for fname, url in MODELS:
        dest = CACHE_DIR / fname
        if dest.exists() and dest.stat().st_size > 1_000_000:
            log(f"Model already present: {fname}")
            continue
        log(f"Downloading {fname}...")
        tmp = dest.with_suffix(dest.suffix + ".part")
        urllib.request.urlretrieve(url, tmp)
        tmp.replace(dest)
        log(f"Saved {fname}")


def main() -> None:
    ensure_venv()
    download_models()
    log("Local Voice setup complete!")


if __name__ == "__main__":
    main()
