"""Settings. Every value can be overridden with a JARVIS_* environment variable
(e.g. JARVIS_WAKE_THRESHOLD=0.6), which is how the systemd unit tunes it."""
import glob
import os
from dataclasses import dataclass, field, fields
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HOME = Path.home()


def _parse_cpus(spec: str) -> "list[int]":
    out = []
    for part in spec.strip().split(","):
        if "-" in part:
            a, b = part.split("-")
            out += range(int(a), int(b) + 1)
        elif part.strip():
            out.append(int(part))
    return out


def _voice_cpus() -> str:
    """Where Kokoro runs. On a hybrid Intel CPU: the performance cores, minus the first
    four threads (left to PipeWire's echo canceller and the rest of Jarvis); the slow
    efficiency cores made Kokoro about 1.6x slower. Otherwise: the upper half."""
    try:
        fast = _parse_cpus(Path("/sys/devices/cpu_core/cpus").read_text())
    except (OSError, ValueError):
        fast = []
    if len(fast) >= 8:
        cpus = fast[4:]
    else:
        n = os.cpu_count() or 2
        cpus = list(range(n // 2, n))
    return f"{cpus[0]}-{cpus[-1]}" if cpus == list(range(cpus[0], cpus[-1] + 1)) else ",".join(map(str, cpus))


def voice_threads(cpus: str) -> int:
    """One Kokoro thread per physical core in `cpus` (hyperthreads didn't help)."""
    ids = set()
    try:
        for c in _parse_cpus(cpus):
            ids.add(Path(f"/sys/devices/system/cpu/cpu{c}/topology/core_id").read_text().strip())
    except (OSError, ValueError):
        pass
    return max(1, len(ids) or (os.cpu_count() or 2) // 4)


def _default_tts_python() -> str:
    import sys
    for cand in (
        HOME / ".local/share/zumibot/jarvis-venv/bin/python",
        HOME / "Development/Resources/tts/.venv/bin/python",
    ):
        if cand.exists():
            return str(cand)
    return sys.executable


def _turn_model() -> str:
    path = HOME / ".cache/jarvis/smart-turn-v3.2-cpu.onnx"
    return str(path) if path.exists() else ""


def _canary_model() -> str:
    hits = glob.glob(str(HOME / ".cache/huggingface/hub/models--handy-computer--canary-180m-flash-gguf"
                                "/snapshots/*/*.gguf"))
    return hits[0] if hits else ""


def _stt_model() -> str:
    """Qwen3-ASR 0.6B if downloaded, else Canary 180M (the previous model)."""
    path = HOME / ".cache/jarvis/Qwen3-ASR-0.6B-Q4_K_M.gguf"
    return str(path) if path.exists() else _canary_model()


@dataclass
class Config:
    # Wake word (openWakeWord's bundled "hey jarvis" model)
    wake_threshold: float = 0.5
    # Listening: how long to wait for speech after the chime, how much silence ends a
    # command, and the longest command we accept.
    start_timeout: float = 6.0
    end_silence: float = 0.9
    max_command: float = 25.0
    vad_aggressiveness: int = 2
    # End-of-turn detection (Smart Turn v3, see jarvis/turn.py): after `turn_silence` s of
    # quiet, ask the model whether the user sounds finished; if it isn't sure, wait up to
    # `turn_wait` s. Without the model file, `end_silence` is used. Empty = off.
    # Download: huggingface.co/pipecat-ai/smart-turn-v3 -> smart-turn-v3.2-cpu.onnx
    turn_model: str = field(default_factory=_turn_model)
    turn_silence: float = 0.4
    turn_wait: float = 1.5
    # Conversation mode: after each answer, keep listening this many seconds for
    # follow-ups without the wake word (the timer restarts after every answer).
    conversation_window: float = 60.0
    # Soft blip after each answer to signal "still listening".
    followup_cue: bool = False

    # Microphone: the first input whose name contains one of these words (headsets on
    # USB or Bluetooth), otherwise the system default. Empty = always the default.
    mic_prefer: str = "usb,bluez"

    # Echo cancellation (PipeWire, see jarvis/data/aec.conf) lets Jarvis hear you while
    # he talks. If it can't start, Jarvis falls back to the raw mic.
    aec: bool = True
    # How to interrupt Jarvis while he talks:
    #   "keyword": say "Jarvis", "stop", "wait" or "hold on" (reliable on speakers)
    #   "speech":  start talking and he stops (best with headphones)
    #   "auto":    "speech" while headphones are the output, "keyword" on speakers
    interrupt: str = "auto"
    barge_in: float = 0.6   # seconds of speech before checking it's really you

    # Speech to text (transcribe.cpp): Qwen3-ASR 0.6B, Q4_K_M quant, in ~/.cache/jarvis.
    # Download: huggingface.co/handy-computer/Qwen3-ASR-0.6B-gguf -> Qwen3-ASR-0.6B-Q4_K_M.gguf
    # On the user's recorded voice (2026-11-21) it made 6.9 % word errors against Canary
    # 180M's 15.8 %, and got 35/44 names right against 15/44, for ~0.8 s per command
    # instead of ~0.2 s. Without the file Jarvis falls back to Canary 180M.
    stt_model: str = field(default_factory=_stt_model)
    stt_language: str = "en"
    # Context prompt: biases the model toward these words (models that support it:
    # Qwen3-ASR, Whisper). Most of the accuracy gain comes from this. Empty = off.
    stt_prompt: str = "Voice commands to Jarvis. Names: VS Code, Claude Code, GitHub, Slack, ZumiBot."
    # 4 was the fastest; more threads land on the efficiency cores and slow it down.
    stt_threads: int = 4
    # A small fast model that listens first: for "is this an interruption?" while Jarvis
    # talks (asked up to 5 times per utterance, often about echo leftovers), and to
    # screen every segment so stt_model only runs on real words. Most segments are
    # noise; Qwen3 took 1.5-4 s of 4 cores per segment, Canary 180M ~0.15 s.
    # Empty = stt_model for everything (no screening).
    stt_check_model: str = field(default_factory=_canary_model)
    # Start transcribing after this many seconds of pause, while the turn detector is
    # still deciding whether you've finished (the text is thrown away if you go on).
    # Saves up to ~0.3 s per command. 0 = transcribe only once you've finished.
    stt_early: float = 0.16
    # "cpu" is steady; "vulkan" (Intel GPU) was faster once warm with Canary but paid
    # ~1 s the first time it saw each new clip length.
    stt_backend: str = "cpu"

    # Text to speech: Kokoro, run by tts_worker.py as a child process.
    tts_python: str = field(default_factory=_default_tts_python)
    tts_voice: str = "bm_george"
    tts_speed: float = 1.05
    # Kokoro saturates the CPUs it's given, which made the echo canceller drop audio (so
    # interruptions went unheard). Keep it on these cores, at low priority.
    # Default: the performance cores minus the first four threads. Empty = no limit.
    tts_cpus: str = field(default_factory=_voice_cpus)
    tts_threads: int = 0  # 0 = one per physical core in tts_cpus

    # Brain: a long-lived session working in ./brain ("claude" or "agy")
    brain: str = "agy"
    claude_bin: str = "claude"
    claude_model: str = "sonnet"
    agy_bin: str = "agy"
    agy_model: str = "gemini-4-hydrogen-low"
    agy_mode: str = "auto"
    agy_sandbox: bool = False
    brain_dir: str = str(ROOT / "brain")
    # Start a fresh conversation after this many idle minutes.
    session_idle_minutes: float = 30.0
    # Per-turn recall (jarvis/recall.py): legacy OpenHuman/CortexDB lookup (0 = off;
    # replaced by local Mem0 + Git-backed agy rules in memory_hub/).
    recall_timeout: float = 0.0
    recall_limit: int = 4
    # Optional local Mem0 <-> Letta hub (mem0_letta_pipeline). When reachable, Jarvis
    # posts voice utterances asynchronously (0 ms voice latency) so Mem0 extracts facts
    # and syncs them back into brain/.agents/rules/mem0-profile.md and Letta. "" = off.
    mem0_url: str = "http://127.0.0.1:8787"
    mem0_user_id: str = "sam"
    # How long a permission prompt waits for the approve hotkey before it counts as refused.
    approval_seconds: float = 60.0
    # Plugins to switch off inside Jarvis's Claude session (they add context and latency).
    disable_plugins: str = "superpowers@superpowers-marketplace,meter@sam-mods"

    # HUD: an arc-reactor visual of Jarvis's state, served at http://127.0.0.1:<hud_port>/
    # and shown in a small floating always-on-top window (hud_window).
    hud: bool = True
    hud_port: int = 7419
    hud_window: bool = True
    hud_size: int = 240

    # Show what Jarvis heard as a desktop notification.
    notify_heard: bool = True

    # Where the mute switches (jarvis/mute.py) are saved between runs.
    mute_file: str = str(Path(os.environ.get("XDG_STATE_HOME") or HOME / ".local/state") / "jarvis" / "mute.json")
    # The voice conversation log (jarvis/conversations.py), on this laptop only. "" = off.
    conversations_dir: str = str(Path(os.environ.get("XDG_STATE_HOME") or HOME / ".local/state") / "jarvis" / "conversations")
    # How much of it a new conversation starts with.
    history_exchanges: int = 15
    history_chars: int = 3000

    # Optional local fast-path router (jarvis/fast_router.py): handles short, unambiguous
    # desktop commands locally via Ollama (~1.2 s) and escalates everything else to the
    # full brain. All decisions log to fast_router_log for real-use evaluation.
    fast_router: bool = True
    fast_router_model: str = "minicpm5-1b-agent"
    fast_router_url: str = "http://127.0.0.1:11434/api/chat"
    fast_router_max_words: int = 12
    fast_router_timeout: float = 12.0
    fast_router_log: str = str(Path(os.environ.get("XDG_STATE_HOME") or HOME / ".local/state") / "jarvis" / "fast_router.jsonl")

    # Hot reload: automatically reload brain rules/persona & stateless modules in-place,
    # and gracefully restart when core jarvis/*.py files change while idle.
    hot_reload: bool = True

    # Testing: read "microphone" audio from this raw 16 kHz mono s16le file (in real
    # time, then silence) instead of the mic. Treated as a clean, echo-free signal.
    test_feed: str = ""
    # Testing: send this command right after startup, as if spoken (real mic stays live).
    test_command: str = ""

    @classmethod
    def load(cls) -> "Config":
        cfg = cls()
        for f in fields(cls):
            raw = os.environ.get("JARVIS_" + f.name.upper())
            if raw is None:
                continue
            cur = getattr(cfg, f.name)
            if isinstance(cur, bool):
                val = raw.strip().lower() in ("1", "true", "yes", "on")
            else:
                val = type(cur)(raw)
            setattr(cfg, f.name, val)
        return cfg
