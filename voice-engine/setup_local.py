#!/usr/bin/env python3
"""One-click generic installer for ZumiBot's Local Voice Engine.

Creates `$XDG_DATA_HOME/zumibot/jarvis-venv` (if needed), installs Python
dependencies, and downloads the local CPU voice models into `~/.cache/jarvis/`:
  - Qwen3-ASR 0.6B (Q4_K_M, ~400 MB) — speech-to-text
  - Smart Turn v3.2 (~8.6 MB) — end-of-turn detection
  - Kokoro-82M — downloaded automatically on first TTS load

With `--torch` (or JARVIS_TTS_BACKEND=torch, or torch already in the venv) it also
installs Kokoro on PyTorch: the CPU-only torch build unless an NVIDIA GPU is present,
since the default (CUDA) wheel maps ~1.3 GB of CUDA libraries the CPU never uses.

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
TORCH_CPU_INDEX = "https://download.pytorch.org/whl/cpu"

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


def pip_install(py: Path, uv: str | None, args: list[str]) -> None:
    if uv:
        subprocess.check_call([uv, "pip", "install", "--python", str(py), *args])
    else:
        subprocess.check_call([str(py), "-m", "pip", "install", "-q", *args])


def has_nvidia_gpu() -> bool:
    return (Path("/proc/driver/nvidia/gpus").is_dir() or Path("/dev/nvidia0").exists()
            or shutil.which("nvidia-smi") is not None)


def installed_torch(py: Path) -> "tuple[str, bool] | None":
    """(version without the +local tag, is a CUDA build) of the venv's torch, or None."""
    r = subprocess.run([str(py), "-I", "-c", "import torch; print(torch.__version__, bool(torch.version.cuda))"],
                       capture_output=True, text=True)
    if r.returncode != 0 or not r.stdout.strip():
        return None
    version, cuda = r.stdout.split()
    return version.split("+")[0], cuda == "True"


def torch_plan(current: "tuple[str, bool] | None", gpu: bool) -> "list[str] | None":
    """pip arguments that give the venv the right torch build, or None if it has it.
    No GPU: the CPU wheel, the installed version if there is one. A GPU: PyPI's default
    (CUDA) wheel; a CPU build already there is left alone."""
    if gpu:
        return None if current else ["torch"]
    if current and not current[1]:
        return None
    pin = f"torch=={current[0]}+cpu" if current else "torch"
    return ["--index-url", TORCH_CPU_INDEX, pin]


def cuda_leftovers(py: Path, uv: str | None) -> list[str]:
    """Packages the CUDA torch wheel pulled in (nvidia-*, cuda-*, triton)."""
    cmd = [uv, "pip", "freeze", "--python", str(py)] if uv else [str(py), "-m", "pip", "freeze"]
    names = [line.split("==")[0].split(" @ ")[0].strip() for line in
             subprocess.run(cmd, capture_output=True, text=True).stdout.splitlines()]
    return [n for n in names if n.lower().startswith(("nvidia-", "cuda-")) or n.lower() == "triton"]


def ensure_torch_tts(py: Path, want: bool) -> None:
    current = installed_torch(py)
    if not want and current is None:
        return
    uv = find_uv()
    gpu = has_nvidia_gpu()
    plan = torch_plan(current, gpu)
    if plan:
        log(f"Installing PyTorch ({'CUDA' if gpu else 'CPU-only'}) for the Kokoro voice...")
        pip_install(py, uv, plan)
        if current and current[1] and not gpu:
            extra = cuda_leftovers(py, uv)
            if extra:
                log(f"Removing {len(extra)} CUDA packages the CPU build does not use...")
                cmd = [uv, "pip", "uninstall", "--python", str(py)] if uv else [str(py), "-m", "pip", "uninstall", "-y"]
                subprocess.check_call(cmd + extra)
    if subprocess.run([str(py), "-I", "-c", "import kokoro"], capture_output=True).returncode != 0:
        log("Installing Kokoro (PyTorch)...")
        try:  # kokoro 0.9.4 declares Python < 3.13; the ONNX voice still works without it
            pip_install(py, uv, ["kokoro"])
        except subprocess.CalledProcessError as e:
            log(f"Could not install kokoro ({e}); use the ONNX voice or install it into {VENV_DIR} by hand.")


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
    want_torch = "--torch" in sys.argv[1:] or os.environ.get("JARVIS_TTS_BACKEND", "").strip().lower() == "torch"
    py = ensure_venv()
    ensure_torch_tts(py, want_torch)
    download_models()
    log("Local Voice setup complete!")


if __name__ == "__main__":
    main()
