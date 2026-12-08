"""Screen control for Jarvis: a virtual mouse and keyboard (dotool) behind safety
gates that this code enforces, so the model cannot talk its way past them.

Two entry points share this module:
  brain/bin/control      what Jarvis may run: look at the screen, click, scroll, type, press keys
  tools/jarvis-control   what only the user runs, from hotkeys: arm, approve, stop

The gates:
  * Armed: actions work only for a few minutes after the user presses the arm hotkey.
    The armed state lives in $XDG_RUNTIME_DIR/jarvis-control, which Jarvis cannot write.
  * Windows: the target window (the one under the pointer for clicks, the focused one
    for typing and keys) must be on the allowlist (brain/control-windows.txt) and is
    never a terminal, password manager, system dialog or the Plasma shell.
  * Keys: Enter and any shortcut outside a small editing set wait until the user presses
    the approve hotkey. Super/Meta and Ctrl+Alt combinations are always refused, so
    Jarvis can never press the hotkeys that arm or approve it.
  * Text: typed text may not contain newlines or other control characters.
Every action is logged to ~/.local/state/jarvis/control.log and the journal.
"""
import fnmatch
import json
import os
import re
import secrets
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import warnings
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
_DEFAULT_STATE = Path(os.environ.get("ZUMIBOT_VOICE_STATE_DIR") or (Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local/state") / "zumibot-voice"))
ALLOW_FILE = Path(os.environ.get("ZUMIBOT_SCREEN_ALLOWLIST_FILE") or (_DEFAULT_STATE / "control-windows.txt"))
STATE_DIR = Path(os.environ.get("ZUMIBOT_SCREEN_CONTROL_DIR") or (Path(os.environ.get("XDG_RUNTIME_DIR") or f"/run/user/{os.getuid()}") / "zumibot-control"))
LOG_FILE = _DEFAULT_STATE / "control.log"
SHOT_DIR = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache") / "zumibot-voice" / "screens"
USER_TOOL = REPO / "tools" / "screen-arm"

HOTKEY_ARM = "Meta+Ctrl+J"
HOTKEY_APPROVE = "Meta+Ctrl+Y"
HOTKEY_STOP = "Meta+Ctrl+K"
ARM_SECONDS = 5 * 60
APPROVAL_SECONDS = 30
MAX_TEXT = 2000
KEEP_SHOTS = 10

# Never acted on, whatever the allowlist says. Matched against the window's class and
# name, lower-cased.
DENY = [
    "plasmashell", "*krunner*", "kwin*", "*polkit*", "*kwallet*", "*ksecret*",
    "*ksshaskpass*", "*pinentry*", "*keepass*", "*bitwarden*", "*1password*",
    "*systemsettings*", "*konsole*", "*yakuake*", "kitty", "alacritty", "foot*",
    "*wezterm*", "*ghostty*", "*terminal*", "xterm", "*tilix*", "*terminator*",
    "*spectacle*", "local.jarvis.hud",
]


class Refused(Exception):
    """An action the gates do not allow; the message is shown to Jarvis."""


# --- pure policy (unit-tested) -------------------------------------------------------

def load_allowlist(path=ALLOW_FILE):
    try:
        lines = Path(path).read_text().splitlines()
    except FileNotFoundError:
        return []
    return [ln.split("#", 1)[0].strip().lower() for ln in lines if ln.split("#", 1)[0].strip()]


def _names(win):
    return {str(win.get("cls", "")).lower(), str(win.get("rn", "")).lower()} - {""}


def window_verdict(win, allow):
    """(ok, reason) for acting on this window."""
    if not win:
        return False, "there is no window there"
    names = _names(win)
    label = win.get("cls") or win.get("rn") or "unknown"
    if any(fnmatch.fnmatch(n, pat) for n in names for pat in DENY):
        return False, f"{label} is never controlled (terminal, password or system window, or the desktop shell)"
    if any(fnmatch.fnmatch(n, pat) for n in names for pat in allow):
        return True, ""
    return False, f"{label} is not on the allowlist ({ALLOW_FILE.name})"


def window_at(windows, x, y):
    """The topmost visible window containing logical point (x, y). `windows` is in
    stacking order, bottom first, as KWin reports it."""
    for w in reversed(windows):
        if not w.get("vis", True):
            continue
        gx, gy, gw, gh = w["g"]
        if gx <= x < gx + gw and gy <= y < gy + gh:
            return w
    return None


ALIASES = {
    "return": "enter", "escape": "esc", "del": "delete", "pgup": "pageup", "pgdn": "pagedown",
    "page_up": "pageup", "page_down": "pagedown", "pageup": "pageup", "pagedown": "pagedown",
    "control": "ctrl", "ctl": "ctrl", "meta": "super", "win": "super", "windows": "super",
    "logo": "super", "cmd": "super", "command": "super", "option": "alt",
    "arrowup": "up", "arrowdown": "down", "arrowleft": "left", "arrowright": "right",
    "bksp": "backspace", "spacebar": "space",
}
MODIFIERS = {"ctrl", "shift", "alt", "super", "altgr"}
NAV = {"up", "down", "left", "right", "home", "end", "pageup", "pagedown"}
FREE = {
    frozenset(): NAV | {"esc", "tab", "backspace", "delete", "space"},
    frozenset({"shift"}): NAV | {"tab"},
    frozenset({"ctrl"}): {"a", "c", "f", "z", "left", "right", "home", "end", "backspace", "delete"},
    frozenset({"ctrl", "shift"}): {"left", "right", "home", "end", "z"},
}


def parse_chord(chord):
    """'Ctrl+Shift+P' -> (frozenset({'ctrl', 'shift'}), 'p')."""
    parts = [p.strip().lower() for p in chord.replace(" ", "").split("+")]
    if not parts or any(not p for p in parts):
        raise Refused(f"cannot read the key {chord!r}; write it like enter, ctrl+s or shift+tab")
    parts = [ALIASES.get(p, p) for p in parts]
    *mods, key = parts
    if key in MODIFIERS or any(m not in MODIFIERS for m in mods):
        raise Refused(f"cannot read the key {chord!r}; write it like enter, ctrl+s or shift+tab")
    return frozenset(mods), key


def key_policy(mods, key):
    """'allow', 'confirm' (needs the user's approve hotkey) or 'refuse'."""
    if "super" in mods or "altgr" in mods or {"ctrl", "alt"} <= mods:
        return "refuse"
    if not mods and len(key) == 1 and key.isalnum():
        return "allow"  # same as typing it
    if key in FREE.get(mods, set()):
        return "allow"
    return "confirm"


def chord_text(mods, key):
    order = ["super", "ctrl", "alt", "altgr", "shift"]
    return "+".join([m for m in order if m in mods] + [key])


PUNCT = {"‘": "'", "’": "'", "“": '"', "”": '"', "–": "-",
         "—": "-", "…": "...", " ": " "}


def _is_arabic(ch):
    o = ord(ch)
    return 0x0600 <= o <= 0x06FF or 0x0750 <= o <= 0x077F


def text_runs(text):
    """Split text into [(layout, chunk)] runs typed with the 'us' or 'ara' layout.
    Refuses newlines, control characters and characters neither layout can type."""
    if len(text) > MAX_TEXT:
        raise Refused(f"text is {len(text)} characters; the limit is {MAX_TEXT}")
    runs = []
    for ch in text:
        ch = PUNCT.get(ch, ch)
        for c in ch:
            if c in "\r\n":
                raise Refused("text may not contain line breaks; type each line, then press enter separately")
            if ord(c) < 32 or ord(c) == 127:
                raise Refused("text may not contain control characters such as tabs")
            if c == " ":
                layout = runs[-1][0] if runs else "us"
            elif ord(c) < 127:
                layout = "us"
            elif _is_arabic(c):
                layout = "ara"
            else:
                raise Refused(f"cannot type the character {c!r}")
            if runs and runs[-1][0] == layout:
                runs[-1][1] += c
            else:
                runs.append([layout, c])
    return [tuple(r) for r in runs]


def image_to_logical(px, py, shot):
    """Screenshot pixel -> logical desktop coordinate."""
    vx, vy, vw, vh = shot["virt"]
    return vx + px * vw / shot["img"][0], vy + py * vh / shot["img"][1]


def logical_to_image(lx, ly, shot):
    vx, vy, vw, vh = shot["virt"]
    return round((lx - vx) * shot["img"][0] / vw), round((ly - vy) * shot["img"][1] / vh)


def logical_to_fraction(lx, ly, virt):
    vx, vy, vw, vh = virt
    fx, fy = (lx - vx) / vw, (ly - vy) / vh
    if not (0 <= fx < 1 and 0 <= fy < 1):
        raise Refused("that point is off the screen")
    return fx, fy


def png_size(path):
    with open(path, "rb") as f:
        head = f.read(24)
    if head[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("not a PNG")
    return struct.unpack(">II", head[16:24])


# --- state -----------------------------------------------------------------------------

def _state_dir():
    STATE_DIR.mkdir(mode=0o700, exist_ok=True)
    os.chmod(STATE_DIR, 0o700)
    return STATE_DIR


def _read_json(name):
    try:
        return json.loads((STATE_DIR / name).read_text())
    except (FileNotFoundError, ValueError):
        return None


def _write_json(name, data):
    d = _state_dir()
    fd, tmp = tempfile.mkstemp(dir=d)
    with os.fdopen(fd, "w") as f:
        json.dump(data, f)
    os.replace(tmp, d / name)


def _remove(name):
    try:
        (STATE_DIR / name).unlink()
    except FileNotFoundError:
        pass


def armed_until():
    st = _read_json("armed")
    if st and st.get("until", 0) > time.time():
        return st["until"]
    return None


def log(event, **fields):
    rec = {"t": time.strftime("%Y-%m-%dT%H:%M:%S"), "event": event, **fields}
    try:
        LOG_FILE.parent.mkdir(parents=True, exist_ok=True)
        with open(LOG_FILE, "a") as f:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
    except OSError:
        pass
    subprocess.run(["logger", "-t", "jarvis-control", json.dumps(rec, ensure_ascii=False)],
                   check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


# --- desktop plumbing (D-Bus via PyGObject, dotool) -------------------------------------

def _bus():
    from gi.repository import Gio
    return Gio.bus_get_sync(Gio.BusType.SESSION)


def _call(dest, path, iface, method, sig=None, args=None, timeout=3000):
    from gi.repository import Gio, GLib
    params = GLib.Variant(sig, args) if sig else None
    res = _bus().call_sync(dest, path, iface, method, params, None, Gio.DBusCallFlags.NONE, timeout, None)
    return res.unpack() if res is not None else ()


def _gvariant_str(s):
    """A GVariant text-format string literal, for gdbus arguments."""
    return "'" + str(s).replace("\\", "\\\\").replace("'", "\\'").replace("\n", "\\n") + "'"


def _gdbus_notifications(method, *args):
    """org.freedesktop.Notifications via the gdbus CLI. The voice link runs in uv's own
    Python, which has no PyGObject (gi); the hotkey tools use the system Python, which does."""
    r = subprocess.run(["gdbus", "call", "--session", "--dest", "org.freedesktop.Notifications",
                        "--object-path", "/org/freedesktop/Notifications",
                        "--method", f"org.freedesktop.Notifications.{method}", *args],
                       capture_output=True, text=True, timeout=3, check=True)
    m = re.search(r"uint32 (\d+)", r.stdout)
    return int(m.group(1)) if m else 0


def notify(summary, body, replace_id=0, timeout_ms=-1, critical=False):
    try:
        from gi.repository import GLib
    except ImportError:
        try:
            hints = ("{'urgency': <byte %d>, 'desktop-entry': <'jarvis-control'>}" % (2 if critical else 1))
            return _gdbus_notifications("Notify", _gvariant_str("Jarvis"), f"uint32 {int(replace_id)}",
                                        _gvariant_str("input-mouse"), _gvariant_str(summary),
                                        _gvariant_str(body), "@as []", hints, f"int32 {int(timeout_ms)}")
        except Exception:
            return 0
    hints = {"urgency": GLib.Variant("y", 2 if critical else 1),
             "desktop-entry": GLib.Variant("s", "jarvis-control")}
    try:
        return _call("org.freedesktop.Notifications", "/org/freedesktop/Notifications",
                     "org.freedesktop.Notifications", "Notify", "(susssasa{sv}i)",
                     ("Jarvis", replace_id, "input-mouse", summary, body, [], hints, timeout_ms))[0]
    except Exception:
        return 0


def close_notification(nid):
    if nid:
        try:
            try:
                import gi  # noqa: F401
            except ImportError:
                _gdbus_notifications("CloseNotification", f"uint32 {int(nid)}")
                return
            _call("org.freedesktop.Notifications", "/org/freedesktop/Notifications",
                  "org.freedesktop.Notifications", "CloseNotification", "(u)", (nid,))
        except Exception:
            pass


def screen_locked():
    try:
        return bool(_call("org.freedesktop.ScreenSaver", "/ScreenSaver",
                          "org.freedesktop.ScreenSaver", "GetActive")[0])
    except Exception:
        return False


_KWIN_JS = """
function onCur(w) {
  try {
    if (w.onAllDesktops) return true;
    var d = w.desktops;
    for (var i = 0; i < d.length; i++) if (d[i] === workspace.currentDesktop) return true;
    return d.length === 0;
  } catch (e) { return true; }
}
function info(w) {
  if (!w) return null;
  var g = w.frameGeometry;
  return {cls: String(w.resourceClass), rn: String(w.resourceName), cap: String(w.caption),
          g: [g.x, g.y, g.width, g.height], vis: !w.minimized && !w.hidden && onCur(w),
          id: String(w.internalId), normal: !!w.normalWindow};
}
var all = [], order = workspace.stackingOrder;
for (var i = 0; i < order.length; i++) all.push(info(order[i]));
var v = workspace.virtualScreenGeometry;
callDBus("%(name)s", "/", "org.jarvis.ControlProbe", "Report", JSON.stringify(
  {active: info(workspace.activeWindow), windows: all, virt: [v.x, v.y, v.width, v.height]}));
"""
_PROBE_XML = ('<node><interface name="org.jarvis.ControlProbe"><method name="Report">'
              '<arg type="s" direction="in"/></method></interface></node>')


def kwin_query():
    """{'active': win, 'windows': [win...] bottom first, 'virt': [x, y, w, h]} from a
    one-shot KWin script that reports back over D-Bus."""
    from gi.repository import Gio, GLib
    bus = _bus()
    name = f"org.jarvis.ControlProbe.p{os.getpid()}"
    out, loop = {}, GLib.MainLoop()

    def on_call(conn, sender, path, iface, method, params, inv):
        out["v"] = params.unpack()[0]
        inv.return_value(None)
        loop.quit()

    with warnings.catch_warnings():
        warnings.simplefilter("ignore", DeprecationWarning)
        reg = bus.register_object("/", Gio.DBusNodeInfo.new_for_xml(_PROBE_XML).interfaces[0], on_call)
    owner = Gio.bus_own_name_on_connection(bus, name, Gio.BusNameOwnerFlags.NONE, None, None)
    fd, js = tempfile.mkstemp(suffix=".js", prefix="jarvis-control-")
    plugin = f"jarvis_control_{os.getpid()}_{secrets.token_hex(3)}"
    try:
        with os.fdopen(fd, "w") as f:
            f.write(_KWIN_JS % {"name": name})
        sid = _call("org.kde.KWin", "/Scripting", "org.kde.kwin.Scripting", "loadScript",
                    "(ss)", (js, plugin))[0]
        if sid < 0:
            raise RuntimeError("KWin refused the window query script")
        _call("org.kde.KWin", f"/Scripting/Script{sid}", "org.kde.kwin.Script", "run")
        GLib.timeout_add(3000, loop.quit)
        loop.run()
    finally:
        try:
            _call("org.kde.KWin", "/Scripting", "org.kde.kwin.Scripting", "unloadScript", "(s)", (plugin,))
        except Exception:
            pass
        os.unlink(js)
        Gio.bus_unown_name(owner)
        bus.unregister_object(reg)
    if "v" not in out:
        raise RuntimeError("KWin did not answer the window query")
    return json.loads(out["v"])


def _layouts():
    lst = _call("org.kde.keyboard", "/Layouts", "org.kde.KeyboardLayouts", "getLayoutsList")[0]
    return [short for short, _variant, _name in lst]


def _get_layout():
    return _call("org.kde.keyboard", "/Layouts", "org.kde.KeyboardLayouts", "getLayout")[0]


def _set_layout(idx):
    _call("org.kde.keyboard", "/Layouts", "org.kde.KeyboardLayouts", "setLayout", "(u)", (idx,))


def dotool(script, layout="us"):
    if not shutil.which("dotool"):
        raise Refused("dotool is not installed")
    env = {**os.environ, "DOTOOL_XKB_LAYOUT": layout}
    timeout = 15 + len(script) / 40
    r = subprocess.run(["dotool"], input=script, text=True, env=env, timeout=timeout,
                       capture_output=True)
    if r.returncode != 0:
        if not armed_until():
            raise Refused("stopped: the user switched screen control off")
        raise Refused(f"dotool failed: {r.stderr.strip() or r.returncode}")


# --- gates -------------------------------------------------------------------------------

def require_armed():
    if not armed_until():
        raise Refused(f"screen control is off. Ask the user to press {HOTKEY_ARM} to switch it on "
                      f"for {ARM_SECONDS // 60} minutes, then try again.")
    if screen_locked():
        raise Refused("the screen is locked")


def request_approval(what, timeout=APPROVAL_SECONDS, need_armed=True, cancelled=None, rid=None):
    """Block until the user presses the approve hotkey (True), or stops/ignores it (False).
    need_armed=False is for approvals outside screen control (Claude Code permission
    prompts); `cancelled()` returning true gives up early, also with False. `rid` lets the
    caller name the request, so the HUD's buttons can answer it (see answer())."""
    rid = rid or secrets.token_hex(8)
    # No clearing of "approved" here: answers carry the request id, so an old one can't
    # match, and removing it could swallow an answer meant for a request still waiting.
    _write_json("pending", {"id": rid, "what": what, "ts": time.time()})
    try:  # a missing notification must not refuse: the hotkey and the HUD card still answer
        nid = notify("Jarvis asks permission",
                     f"{what}\n{HOTKEY_APPROVE} to allow · {HOTKEY_STOP} to stop", critical=True, timeout_ms=0)
    except Exception:
        nid = 0
    log("approval_requested", what=what, id=rid)
    try:
        deadline = time.time() + timeout
        while time.time() < deadline:
            if need_armed and not armed_until():
                return False
            if cancelled and cancelled():
                log("approval_cancelled", id=rid)
                return False
            ok = _read_json("approved")
            if ok and ok.get("id") == rid:
                log("approved", id=rid)
                return True
            pending = _read_json("pending")
            if not pending or pending.get("id") != rid:
                return False  # the stop hotkey cleared it, or a newer request replaced it
            time.sleep(0.1)
        log("approval_timeout", id=rid)
        return False
    finally:
        # Clean up only our own files: a newer request may own them by now, and deleting
        # its "pending" would refuse it on the spot (two overlapping prompts both denied).
        for name in ("pending", "approved"):
            st = _read_json(name)
            if st and st.get("id") == rid:
                _remove(name)
        close_notification(nid)


def _note_action(desc):
    """Show the latest action in the 'screen control on' notification and log it."""
    st = _read_json("armed") or {}
    if st.get("nid"):
        until = time.strftime("%H:%M", time.localtime(st["until"]))
        notify("Jarvis screen control ON", f"Until {until} · {HOTKEY_STOP} to stop\nLast: {desc}",
               replace_id=st["nid"], timeout_ms=0)
    log("action", what=desc)


def _label(win):
    cap = win.get("cap") or ""
    return f"{win.get('cls')}" + (f" ({cap[:60]})" if cap else "")


# --- Jarvis-facing commands (brain/bin/control) -------------------------------------------

def cmd_status(_args):
    until = armed_until()
    if until:
        left = int(until - time.time())
        print(f"Screen control is ON for {left // 60}m{left % 60:02d}s more.")
    else:
        print(f"Screen control is OFF. The user switches it on with {HOTKEY_ARM}.")
    allow = load_allowlist()
    print("Windows I may control: " + (", ".join(allow) if allow else "none (allowlist is empty)"))
    print(f"Needs the user's approval ({HOTKEY_APPROVE}): Enter and most shortcuts.")


def _shot_info():
    return _read_json("shot")


def cmd_screenshot(_args):
    SHOT_DIR.mkdir(parents=True, exist_ok=True)
    path = SHOT_DIR / f"screen-{time.strftime('%Y%m%d-%H%M%S')}.png"
    r = subprocess.run(["spectacle", "--background", "--nonotify", "--fullscreen", "--output", str(path)],
                       capture_output=True, text=True, timeout=20)
    if r.returncode != 0 or not path.exists():
        raise Refused(f"screenshot failed: {r.stderr.strip()}")
    for old in sorted(SHOT_DIR.glob("screen-*.png"))[:-KEEP_SHOTS]:
        old.unlink(missing_ok=True)
    q = kwin_query()
    shot = {"img": list(png_size(path)), "virt": q["virt"], "path": str(path), "ts": time.time()}
    _write_json("shot", shot)
    allow = load_allowlist()
    print(f"Screenshot: {path} ({shot['img'][0]}x{shot['img'][1]} px). Read it, then use pixel "
          f"coordinates from this image for click and scroll.")
    print("Screen control is " + ("ON." if armed_until() else f"OFF (the user switches it on with {HOTKEY_ARM})."))
    if q.get("active"):
        ok, _ = window_verdict(q["active"], allow)
        print(f"Focused window: {_label(q['active'])} [{'allowed' if ok else 'blocked'}]")
    print("Visible windows, top first (x,y,w,h in image px):")
    for w in reversed(q["windows"]):
        if not w.get("vis") or not w["g"][2] or not w["g"][3]:
            continue
        x, y = logical_to_image(w["g"][0], w["g"][1], shot)
        x2, y2 = logical_to_image(w["g"][0] + w["g"][2], w["g"][1] + w["g"][3], shot)
        ok, _ = window_verdict(w, allow)
        print(f"  {_label(w)} at {x},{y},{x2 - x},{y2 - y} [{'allowed' if ok else 'blocked'}]")
    log("screenshot", path=str(path))


def _point(args, usage):
    try:
        px, py = float(args[0]), float(args[1])
    except (IndexError, ValueError):
        raise Refused(f"usage: {usage}")
    shot = _shot_info()
    if shot:
        return image_to_logical(px, py, shot)
    return px, py


def cmd_click(args):
    usage = "control click X Y [left|right|middle|double]"
    lx, ly = _point(args, usage)
    kind = (args[2] if len(args) > 2 else "left").lower()
    if kind not in ("left", "right", "middle", "double"):
        raise Refused(f"usage: {usage}")
    require_armed()
    q = kwin_query()
    target = window_at(q["windows"], lx, ly)
    ok, why = window_verdict(target, load_allowlist())
    if not ok:
        raise Refused(f"not clicking: {why}")
    fx, fy = logical_to_fraction(lx, ly, q["virt"])
    button = "left" if kind == "double" else kind
    clicks = 2 if kind == "double" else 1
    dotool(f"mouseto {fx:.6f} {fy:.6f}\n" + f"click {button}\n" * clicks)
    desc = f"{kind} click at {int(lx)},{int(ly)} in {_label(target)}"
    _note_action(desc)
    print(f"Done: {desc}.")


def cmd_scroll(args):
    usage = "control scroll X Y up|down [steps]"
    lx, ly = _point(args, usage)
    direction = (args[2] if len(args) > 2 else "").lower()
    if direction not in ("up", "down"):
        raise Refused(f"usage: {usage}")
    steps = max(1, min(20, int(args[3]) if len(args) > 3 and args[3].isdigit() else 3))
    require_armed()
    q = kwin_query()
    target = window_at(q["windows"], lx, ly)
    ok, why = window_verdict(target, load_allowlist())
    if not ok:
        raise Refused(f"not scrolling: {why}")
    fx, fy = logical_to_fraction(lx, ly, q["virt"])
    dotool(f"mouseto {fx:.6f} {fy:.6f}\nwheel {steps if direction == 'up' else -steps}\n")
    desc = f"scroll {direction} {steps} in {_label(target)}"
    _note_action(desc)
    print(f"Done: {desc}.")


def _focused_allowed():
    q = kwin_query()
    win = q.get("active")
    ok, why = window_verdict(win, load_allowlist())
    if not ok:
        raise Refused(f"the focused window can't be controlled: {why}")
    return win


def cmd_type(args):
    text = " ".join(args)
    if not text:
        raise Refused('usage: control type "TEXT"')
    runs = text_runs(text)
    require_armed()
    win = _focused_allowed()
    layouts = _layouts()
    before = _get_layout()
    try:
        for layout, chunk in runs:
            if layout not in layouts:
                raise Refused(f"the {layout} keyboard layout is not set up")
            _set_layout(layouts.index(layout))
            dotool(f"type {chunk}\n", layout=layout)
    finally:
        _set_layout(before)
    desc = f"typed {len(text)} characters into {_label(win)}"
    _note_action(desc)
    print(f"Done: {desc}. Nothing was submitted.")


def cmd_key(args):
    if len(args) != 1:
        raise Refused("usage: control key CHORD   (e.g. enter, tab, ctrl+s, shift+tab)")
    mods, key = parse_chord(args[0])
    chord = chord_text(mods, key)
    policy = key_policy(mods, key)
    if policy == "refuse":
        raise Refused(f"{chord} is never pressed by Jarvis (Super and Ctrl+Alt shortcuts are reserved for the user)")
    require_armed()
    win = _focused_allowed()
    if policy == "confirm":
        if not request_approval(f"Press {chord} in {_label(win)}"):
            raise Refused(f"the user did not approve {chord}; it was not pressed")
        again = kwin_query().get("active") or {}
        if again.get("id") != win.get("id"):
            raise Refused(f"the focused window changed while waiting; {chord} was not pressed")
    dotool(f"key {chord}\n")
    desc = f"pressed {chord} in {_label(win)}"
    _note_action(desc)
    print(f"Done: {desc}.")


def cmd_windows(_args):
    q = kwin_query()
    allow = load_allowlist()
    for w in reversed(q["windows"]):
        if w.get("vis") and w.get("normal"):
            ok, _ = window_verdict(w, allow)
            print(f"{_label(w)} [{'allowed' if ok else 'blocked'}]")


AGENT_USAGE = f"""Screen control (virtual mouse and keyboard), for Jarvis.
  control status                         is it on, which windows are allowed
  control screenshot                     capture the screen; prints the image path and windows
  control windows                        list open windows and whether they are allowed
  control click X Y [left|right|middle|double]   X Y in pixels of the last screenshot
  control scroll X Y up|down [steps]
  control type "TEXT"                    into the focused window; no line breaks, never submits
  control key CHORD                      e.g. tab, esc, ctrl+a; enter and most shortcuts wait
                                         for the user's approval ({HOTKEY_APPROVE})
Actions work only while the user has switched screen control on ({HOTKEY_ARM}, {ARM_SECONDS // 60} minutes)."""

AGENT_COMMANDS = {"status": cmd_status, "screenshot": cmd_screenshot, "windows": cmd_windows,
                  "click": cmd_click, "scroll": cmd_scroll, "type": cmd_type, "key": cmd_key}


def agent_main(argv):
    if not argv or argv[0] not in AGENT_COMMANDS:
        print(AGENT_USAGE)
        return 2
    try:
        AGENT_COMMANDS[argv[0]](argv[1:])
        return 0
    except Refused as e:
        log("refused", command=argv[0], reason=str(e))
        print(f"Refused: {e}")
        return 3
    except Exception as e:  # report, don't crash with a traceback the voice would read out
        log("error", command=argv[0], error=repr(e))
        print(f"Error: {e}")
        return 1


# --- user-facing commands (tools/jarvis-control, bound to hotkeys) ------------------------

def arm(seconds=ARM_SECONDS):
    until = time.time() + seconds
    st = _read_json("armed") or {}
    nid = notify("Jarvis screen control ON",
                 f"Until {time.strftime('%H:%M', time.localtime(until))} · {HOTKEY_STOP} to stop",
                 replace_id=st.get("nid", 0), timeout_ms=0)
    _write_json("armed", {"until": until, "nid": nid})
    # A detached timer switches it off (and closes the notification) when time is up.
    # Actions check the deadline themselves too, so this is only for the notification.
    subprocess.Popen(["sh", "-c", 'sleep "$1"; exec "$2" expire', "jarvis-control-expire",
                      str(seconds + 1), str(USER_TOOL)], start_new_session=True,
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    log("armed", until=time.strftime("%H:%M:%S", time.localtime(until)))


def disarm(reason):
    st = _read_json("armed") or {}
    pending = _read_json("pending")
    _remove("armed")
    _remove("pending")  # also refuses a waiting permission prompt
    _remove("approved")
    subprocess.run(["pkill", "-x", "dotool"], check=False)
    close_notification(st.get("nid"))
    if st:
        notify("Jarvis screen control OFF", reason, timeout_ms=4000)
        log("disarmed", reason=reason)
    elif pending:
        notify("Jarvis", "Refused.", timeout_ms=3000)
        log("refused", id=pending.get("id"))


def approve():
    p = _read_json("pending")
    if not p:
        notify("Jarvis", "Nothing is waiting for approval.", timeout_ms=3000)
        return
    _write_json("approved", {"id": p["id"]})


def answer(rid, allow):
    """Allow or refuse the waiting request `rid` (the HUD's buttons). Returns False if
    that request is no longer the one waiting, so a stale click can't approve a newer one."""
    p = _read_json("pending")
    if not p or p.get("id") != rid:
        return False
    if allow:
        _write_json("approved", {"id": rid})
    else:
        _remove("pending")
        log("refused", id=rid)
    return True


USER_USAGE = f"""Switch Jarvis's screen control on and off (bound to hotkeys).
  jarvis-control toggle     on for {ARM_SECONDS // 60} minutes, or off if on       ({HOTKEY_ARM})
  jarvis-control approve    allow the key Jarvis is waiting to press      ({HOTKEY_APPROVE})
  jarvis-control stop       off now, cancel anything pending              ({HOTKEY_STOP})
  jarvis-control on [MIN] | off | status"""


def user_main(argv):
    cmd = argv[0] if argv else ""
    if cmd == "toggle":
        if armed_until():
            disarm("Switched off.")
        else:
            arm()
    elif cmd == "on":
        arm(int(float(argv[1]) * 60) if len(argv) > 1 else ARM_SECONDS)
    elif cmd in ("off", "stop"):
        disarm("Stopped." if cmd == "stop" else "Switched off.")
    elif cmd == "expire":
        until = (_read_json("armed") or {}).get("until", 0)
        if until and until <= time.time() + 1:
            disarm("Timed out.")
    elif cmd == "approve":
        approve()
    elif cmd == "status":
        until = armed_until()
        print(f"on until {time.strftime('%H:%M:%S', time.localtime(until))}" if until else "off")
    else:
        print(USER_USAGE)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(agent_main(sys.argv[1:]))
