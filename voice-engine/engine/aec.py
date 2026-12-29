"""Runs PipeWire's echo canceller as a child process (see data/aec.conf). It adds a
virtual microphone, "jarvis_aec", in which everything the speakers play is
cancelled out, so Jarvis can listen while he talks. Nothing is installed: the
virtual mic disappears when Jarvis exits."""
import logging
import shutil
import subprocess
import time
from pathlib import Path

log = logging.getLogger("jarvis.aec")

CONF = Path(__file__).parent / "data" / "aec.conf"
SOURCE = "jarvis_aec"


def _source_exists() -> bool:
    try:
        out = subprocess.run(["pactl", "list", "short", "sources"], capture_output=True,
                             text=True, timeout=3).stdout
    except (OSError, subprocess.TimeoutExpired):
        return False
    return any(line.split("\t")[1] == SOURCE for line in out.splitlines() if "\t" in line)


class EchoCanceller:
    def __init__(self):
        self.proc = None

    def start(self, mic: "str | None" = None, timeout=6.0) -> bool:
        """Start the canceller on `mic` (None = system default). Returns False (and
        Jarvis uses the raw mic only) if it can't."""
        if _source_exists():  # left over from a crashed run: reuse it
            log.info("echo canceller already present")
            return True
        try:
            conf = CONF
            if mic:
                import os
                runtime = Path(os.environ.get("XDG_RUNTIME_DIR", "/tmp")) / "jarvis"
                runtime.mkdir(mode=0o700, exist_ok=True)
                conf = runtime / "aec.conf"
                conf.write_text(CONF.read_text().replace(
                    'node.name    = "jarvis_aec_capture"',
                    f'node.name    = "jarvis_aec_capture"\n                target.object = "{mic}"'
                    '\n                node.dont-move = true'))
                log.info("echo canceller listens on %s", mic)
            cmd = ["pipewire", "-c", str(conf)]
            # ZumiBot stops the engine with a signal, which skips close(). Have the kernel
            # end the canceller with us, or it runs on forever. It fires when the *thread*
            # that starts it ends, so call start() from the main thread.
            if setpriv := shutil.which("setpriv"):
                cmd = [setpriv, "--pdeathsig", "TERM", "--", *cmd]
            self.proc = subprocess.Popen(cmd,
                                         stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        except OSError as e:
            log.warning("echo canceller unavailable (%s); using the raw microphone", e)
            return False
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            if self.proc.poll() is not None:
                err = self.proc.stderr.read().decode(errors="replace").strip()[-300:]
                log.warning("echo canceller exited (%s); using the raw microphone", err)
                return False
            if _source_exists():
                log.info("echo canceller ready")
                return True
            time.sleep(0.2)
        log.warning("echo canceller did not appear; using the raw microphone")
        self.close()
        return False

    def alive(self) -> bool:
        return self.proc is None or self.proc.poll() is None

    def close(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                self.proc.kill()


_sink_cache = (0.0, True)


def speakers_audible(max_age: float = 5.0) -> bool:
    """Can the microphone hear what's playing? True for the laptop speakers, HDMI
    (a monitor or TV) and anything unrecognised; False for headphones and headsets
    (USB, Bluetooth, or the headphone jack). Cached for `max_age` seconds."""
    global _sink_cache
    now = time.monotonic()
    if now - _sink_cache[0] < max_age:
        return _sink_cache[1]
    audible = True
    try:
        import json
        default = subprocess.run(["pactl", "get-default-sink"], capture_output=True,
                                 text=True, timeout=3).stdout.strip()
        sinks = json.loads(subprocess.run(["pactl", "-f", "json", "list", "sinks"], capture_output=True,
                                          text=True, timeout=3).stdout or "[]")
        sink = next((s for s in sinks if s.get("name") == default), None)
        if sink:
            p = sink.get("properties", {})
            form = (p.get("device.form_factor") or "").lower()
            port = (sink.get("active_port") or "").lower()
            name = default.lower()
            if form in ("headphone", "headset", "hands-free", "handset"):
                audible = False
            elif form == "speaker" or "speaker" in port or "hdmi" in name or "hdmi" in port:
                audible = True
            elif "headphone" in port or "headset" in port or p.get("device.bus") in ("usb", "bluetooth") \
                    or name.startswith("bluez_output"):
                audible = False
    except (OSError, subprocess.TimeoutExpired, ValueError):
        pass
    if audible != _sink_cache[1]:
        log.info("audio output is now %s", "speakers" if audible else "headphones")
    _sink_cache = (now, audible)
    return audible
