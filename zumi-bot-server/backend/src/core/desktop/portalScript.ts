export const PORTAL_LIB = String.raw`
from ctypes import CDLL, POINTER, Structure, byref, c_char_p, c_int, c_uint32, c_void_p

_xkb = CDLL('libxkbcommon.so.0')

class _RuleNames(Structure):
    _fields_ = [(name, c_char_p) for name in ('rules', 'model', 'layout', 'variant', 'options')]

def _bind(name, result, *args):
    fn = getattr(_xkb, 'xkb_' + name)
    fn.restype = result
    fn.argtypes = args
    return fn

_context_new = _bind('context_new', c_void_p, c_int)
_context_unref = _bind('context_unref', None, c_void_p)
_keymap_new = _bind('keymap_new_from_names', c_void_p, c_void_p, POINTER(_RuleNames), c_int)
_keymap_unref = _bind('keymap_unref', None, c_void_p)
_min_keycode = _bind('keymap_min_keycode', c_uint32, c_void_p)
_max_keycode = _bind('keymap_max_keycode', c_uint32, c_void_p)
_syms_at = _bind('keymap_key_get_syms_by_level', c_int, c_void_p, c_uint32, c_uint32,
                 c_uint32, POINTER(POINTER(c_uint32)))
_utf32_to_keysym = _bind('utf32_to_keysym', c_uint32, c_uint32)
_keysym_from_name = _bind('keysym_from_name', c_uint32, c_char_p, c_int)

def _layout_table(context, source):
    layout, _, variant = source.partition('+')
    names = _RuleNames(b'evdev', b'pc105', layout.encode(), variant.encode(), b'')
    keymap = _keymap_new(context, byref(names), 0)
    if not keymap:
        return {}
    try:
        table = {}
        syms = POINTER(c_uint32)()
        # Prefer an unshifted mapping when both levels contain the symbol.
        for level in range(2):
            for code in range(_min_keycode(keymap), _max_keycode(keymap) + 1):
                count = _syms_at(keymap, code, 0, level, byref(syms))
                for index in range(count):
                    if syms[index]:
                        table.setdefault(syms[index], level == 1)
        return table
    finally:
        _keymap_unref(keymap)

def load_layouts(sources: list[tuple[str, str]]) -> list[dict[int, bool]]:
    context = _context_new(0)
    if not context:
        raise RuntimeError('could not create an XKB context')
    try:
        return [_layout_table(context, source) if kind == 'xkb' else {} for kind, source in sources]
    finally:
        _context_unref(context)

def char_sym(ch: str) -> int:
    if ch in ('\n', '\r'):
        return 0xff0d
    if ch == '\t':
        return 0xff09
    return _utf32_to_keysym(ord(ch))

_NAMED = {'enter': 'Return', 'return': 'Return', 'tab': 'Tab', 'escape': 'Escape',
          'backspace': 'BackSpace', 'delete': 'Delete', 'space': 'space', 'up': 'Up',
          'down': 'Down', 'left': 'Left', 'right': 'Right', 'home': 'Home', 'end': 'End',
          'pageup': 'Prior', 'pagedown': 'Next', 'insert': 'Insert', 'ctrl': 'Control_L',
          'alt': 'Alt_L', 'shift': 'Shift_L', 'super': 'Super_L', 'menu': 'Menu',
          'capslock': 'Caps_Lock', 'print': 'Print'}
_NAMED.update({f'f{i}': f'F{i}' for i in range(1, 36)})

def key_sym(name: str) -> int:
    if len(name) == 1:
        return char_sym(name)
    name = _NAMED.get(name, name)
    return _keysym_from_name(name.encode(), 0) or _keysym_from_name(name.capitalize().encode(), 0)

NEUTRAL: set[int] = {
    key_sym(name) for name in (
        'return', 'tab', 'space', 'up', 'down', 'left', 'right',
        'escape', 'backspace', 'delete', 'insert', 'home', 'end', 'pageup', 'pagedown', 'menu', 'print',
        'Shift_L', 'Shift_R', 'Control_L', 'Control_R', 'Caps_Lock', 'Shift_Lock',
        'Meta_L', 'Meta_R', 'Alt_L', 'Alt_R', 'Super_L', 'Super_R', 'Hyper_L', 'Hyper_R',
        'ISO_Level3_Shift', 'ISO_Level5_Shift', 'Num_Lock', 'Mode_switch'
    )
} | {key_sym(f'f{i}') for i in range(1, 36)}

def plan_syms(syms: list[int], tables, active: int) -> list[tuple[int, list[int]]] | None:
    runs = []
    for sym in syms:
        if sym not in NEUTRAL and sym not in tables[active]:
            active = next((index for index, table in enumerate(tables) if sym in table), None)
            if active is None:
                return None
        if not runs or runs[-1][0] != active:
            runs.append((active, []))
        runs[-1][1].append(sym)
    return runs
`

export const PORTAL_MAIN = String.raw`
import json
import os
import re
import signal
import sys
import time
from collections import deque

from gi.repository import Gio, GLib

V = GLib.Variant
PORTAL = 'org.freedesktop.portal.Desktop'
ROOT = '/org/freedesktop/portal/desktop'
REMOTE = 'org.freedesktop.portal.RemoteDesktop'
CAST = 'org.freedesktop.portal.ScreenCast'
REQUEST = 'org.freedesktop.portal.Request'
SESSION = 'org.freedesktop.portal.Session'
RECTS = 'org.cua.WinRects'
SAVER = 'org.gnome.ScreenSaver'
DISPLAY = 'org.gnome.Mutter.DisplayConfig'
KEY = 'NotifyKeyboardKeysym'
BUTTON = 'NotifyPointerButton'
BUTTONS = {'left': 272, 'right': 273, 'middle': 274}
AXES = {'up': (0, -1), 'down': (0, 1), 'left': (1, -1), 'right': (1, 1)}
MODIFIERS = {'primary': 'ctrl', 'control': 'ctrl', 'ctrl': 'ctrl', 'alt': 'alt',
             'shift': 'shift', 'super': 'super', 'meta': 'Meta_L', 'hyper': 'Hyper_L',
             'mod1': 'alt'}


class Refused(Exception):
    pass


def emit(**message):
    print(json.dumps(message), flush=True)


def shortcut(accelerators):
    for accelerator in accelerators:
        names = re.findall(r'<([^>]+)>', accelerator)
        trigger = accelerator.rsplit('>', 1)[-1]
        syms = [key_sym(MODIFIERS.get(name.lower(), '')) for name in names] + [key_sym(trigger)]
        if all(syms):
            return syms
    raise Refused('untypable')


class Portal:
    def __init__(self):
        self.bus = Gio.bus_get_sync(Gio.BusType.SESSION)
        self.loop = GLib.MainLoop()
        self.token = None
        self.request_number = 0
        self.pending_request = None
        self.handle = None
        self.closed_handle = None
        self.session_signal = None
        self.streams = []
        self.shared = None
        self.held = {}
        self.sources = Gio.Settings.new('org.gnome.desktop.input-sources')
        self.keybindings = Gio.Settings.new('org.gnome.desktop.wm.keybindings')
        self.commands = deque()
        self.command = None
        self.buffer = b''
        self.ready = False

    def call(self, name, path, iface, method, args=None, timeout=150):
        reply = self.bus.call_sync(name, path, iface, method, args, None, Gio.DBusCallFlags.NONE, timeout, None)
        return reply.unpack()

    def request(self, iface, method, signature, args, options, deadline):
        self.request_number += 1
        token = f'zumibot{os.getpid()}_{self.request_number}'
        sender = self.bus.get_unique_name()[1:].replace('.', '_')
        path = f'{ROOT}/request/{sender}/{token}'
        response = []
        reply = []
        cancel = Gio.Cancellable()
        sub = self.bus.signal_subscribe(
            PORTAL, REQUEST, 'Response', path, None, Gio.DBusSignalFlags.NONE,
            lambda *event: response.append(event[5].unpack())
        )
        self.pending_request = path

        def finished(bus, result):
            try:
                reply.append(bus.call_finish(result).unpack()[0] == path)
            except GLib.Error:
                reply.append(False)

        try:
            params = V(signature, (*args, {**options, 'handle_token': V('s', token)}))
            self.bus.call(PORTAL, ROOT, iface, method, params, GLib.VariantType('(o)'), Gio.DBusCallFlags.NONE,
                          max(1, int((deadline - time.monotonic()) * 1000)), cancel, finished)
            while not (reply and response):
                if self.closed_handle:
                    raise Refused('permission_denied')
                if time.monotonic() >= deadline:
                    raise Refused('permission_timeout')
                if reply and not reply[0]:
                    raise Refused('permission_denied')
                yield 10
            self.pending_request = None
            code, result = response[0]
            if code or not reply[0] or self.closed_handle:
                raise Refused('permission_denied')
            return result
        finally:
            cancel.cancel()
            self.bus.signal_unsubscribe(sub)

    def open(self):
        layout = self.layout()
        if self.streams:
            if layout == self.shared:
                return
            # Mutter may ignore positions on a share older than the layout, yet still press the button where the pointer is.
            self.close()
        self.shared = layout
        deadline = time.monotonic() + 120
        # Watch the predicted session path before CreateSession can emit Closed.
        sender = self.bus.get_unique_name()[1:].replace('.', '_')
        token = f'zumibot{os.getpid()}_{self.request_number + 1}'
        self.handle = f'{ROOT}/session/{sender}/{token}'
        self.session_signal = self.bus.signal_subscribe(
            PORTAL, SESSION, 'Closed', self.handle, None, Gio.DBusSignalFlags.NONE, self.closed
        )
        try:
            result = yield from self.request(REMOTE, 'CreateSession', '(a{sv})', (),
                                             {'session_handle_token': V('s', token)}, deadline)
            if result['session_handle'] != self.handle:
                self.bus.signal_unsubscribe(self.session_signal)
                self.handle = result['session_handle']
                self.session_signal = self.bus.signal_subscribe(
                    PORTAL, SESSION, 'Closed', self.handle, None, Gio.DBusSignalFlags.NONE, self.closed
                )
            devices = {'types': V('u', 3), 'persist_mode': V('u', 2)}
            if self.token:
                devices['restore_token'] = V('s', self.token)
            args = (self.handle,)
            yield from self.request(REMOTE, 'SelectDevices', '(oa{sv})', args, devices, deadline)
            yield from self.request(CAST, 'SelectSources', '(oa{sv})', args,
                                    {'types': V('u', 1), 'cursor_mode': V('u', 1)}, deadline)
            result = yield from self.request(REMOTE, 'Start', '(osa{sv})', (*args, ''), {}, deadline)
            if result.get('devices', 0) & 3 != 3 or not result.get('streams'):
                raise Refused('permission_denied')
            self.streams = result['streams']
            self.token = result.get('restore_token')
            if self.token:
                emit(token=self.token)
        except Refused:
            self.close()
            raise
        except Exception:
            self.close()
            raise Refused('permission_denied') from None

    def closed(self, _bus, _sender, path, *_):
        if path != self.handle or self.closed_handle:
            return
        self.closed_handle = path
        self.streams = []
        self.release()
        # The user ended the share, so the saved permission must not bring it back without asking.
        self.token = None
        emit(closed=True, ended=True)
        # The suspended command still needs to observe the closed handle.
        if self.command is None:
            self.close()

    def close(self):
        deadline = time.monotonic() + 0.65
        self.release(deadline - 0.2)
        if self.pending_request:
            self.close_object(self.pending_request, REQUEST, deadline - 0.15)
            self.pending_request = None
        if self.handle and not self.closed_handle:
            self.close_object(self.handle, SESSION, deadline)
        if self.session_signal is not None:
            self.bus.signal_unsubscribe(self.session_signal)
            self.session_signal = None
        self.handle = self.closed_handle = None
        self.streams = []
        self.held.clear()

    def close_object(self, path, iface, deadline):
        try:
            self.call(PORTAL, path, iface, 'Close', timeout=max(1, int((deadline - time.monotonic()) * 1000)))
        except GLib.Error:
            pass

    def require_shared(self):
        if not self.streams or self.closed_handle:
            raise Refused('not_shared')

    def notify(self, method, signature, *args, timeout=150):
        self.call(PORTAL, ROOT, REMOTE, method, V(f'(oa{{sv}}{signature})', (self.handle, {}, *args)), timeout)

    def hold(self, method, code, down, timeout=150):
        self.require_shared()
        item = (method, code)
        if down:
            # A timed-out press may still have reached the compositor.
            self.held[item] = None
        self.notify(method, 'iu', code, int(down), timeout=timeout)
        if not down:
            self.held.pop(item, None)

    def release(self, deadline=None):
        if deadline is None:
            deadline = time.monotonic() + 0.35
        for method, code in reversed(tuple(self.held)):
            ms = int((deadline - time.monotonic()) * 1000)
            if ms <= 0:
                break
            try:
                self.notify(method, 'iu', code, 0, timeout=min(ms, 100))
            except GLib.Error:
                continue
            self.held.pop((method, code), None)

    def chord(self, syms):
        # Bound the whole chord so the main loop can service shutdown promptly.
        deadline = time.monotonic() + 0.15
        for keys, down in ((syms, True), (reversed(syms), False)):
            for sym in keys:
                ms = int((deadline - time.monotonic()) * 1000)
                if ms <= 0:
                    raise Refused('desktop_error')
                self.hold(KEY, sym, down, timeout=ms)

    def window(self, target):
        windows, = self.call(RECTS, '/org/cua/WinRects', RECTS, 'GetRects')
        return next((window for window in json.loads(windows) if window['id'] == target), None)

    def require_focus(self, target):
        self.require_shared()
        window = self.window(target)
        if not window or not window.get('focused'):
            raise Refused('focus_lost')

    def activate(self, target):
        if not target:
            raise Refused('no_target')
        window = self.window(target)
        if not window:
            raise Refused('unknown_window')
        if window.get('focused'):
            return
        self.call(RECTS, '/org/cua/WinRects', RECTS, 'Activate', V('(u)', (target,)))
        deadline = time.monotonic() + 0.3
        while time.monotonic() < deadline:
            yield 15
            self.require_shared()
            window = self.window(target)
            if window and window.get('focused'):
                return
        raise Refused('focus_lost')

    def active_source(self, sources):
        if not sources:
            raise Refused('untypable')
        # GNOME starts on the first source until the user has switched once, and skips removed ones.
        recent = self.sources.get_value('mru-sources').unpack()
        return next((source for source in recent if source in sources), sources[0])

    def switch(self, sources, want, target):
        for _ in sources:
            self.require_shared()
            old = self.active_source(sources)
            if old == want:
                return
            syms = shortcut(self.keybindings.get_strv('switch-input-source'))
            self.require_focus(target)
            self.chord(syms)
            deadline = time.monotonic() + 0.5
            while time.monotonic() < deadline:
                yield 10
                self.require_shared()
                current = self.active_source(sources)
                if current == want:
                    return
                if current != old:
                    break
            else:
                break
        raise Refused('untypable')

    def keyboard(self, message, target):
        yield from self.activate(target)
        typing = message['op'] == 'type'
        syms = list(map(char_sym, message['text'])) if typing else list(map(key_sym, message['keys']))
        code = 'untypable' if typing else 'unknown_key'
        if not all(syms):
            raise Refused(code)
        if not syms:
            return
        sources = self.sources.get_value('sources').unpack()
        original = self.active_source(sources)
        tables = load_layouts(sources)
        runs = plan_syms(syms, tables, sources.index(original))
        if runs is None:
            raise Refused(code)
        if not typing:
            runs = [(runs[-1][0], syms)]
        try:
            for layout, keys in runs:
                yield from self.switch(sources, sources[layout], target)
                groups = ([sym] for sym in keys) if typing else [keys]
                for group in groups:
                    yield 0
                    self.require_focus(target)
                    # Mutter supplies Shift for shifted keysyms.
                    self.chord(group)
                    if typing:
                        yield 8
        finally:
            error = sys.exc_info()[1]
            self.release()
            focus_lost = isinstance(error, Refused) and error.args[0] == 'focus_lost'
            if self.streams and not self.held and not focus_lost and not isinstance(error, GeneratorExit):
                try:
                    yield from self.switch(sources, original, target)
                except Exception:
                    if error is None:
                        raise

    def layout(self):
        # Read for every action: the user can change scale or resolution while the share stays open.
        _, monitors, placed, props = self.call(DISPLAY, '/org/gnome/Mutter/DisplayConfig', DISPLAY, 'GetCurrentState')
        modes = {spec: mode[1:3] for spec, available, _ in monitors for mode in available if mode[6].get('is-current')}
        # Layout mode 1 places monitors in scaled pixels (fractional scaling), 2 in physical ones.
        logical = props.get('layout-mode') == 1
        areas = {}
        for x, y, scale, transform, _, specs, _ in placed:
            if not logical:
                scale = 1
            width, height = modes[specs[0]]
            if transform % 2:
                width, height = height, width
            areas[x, y] = scale, round(width / scale), round(height / scale)
        return areas

    def point(self, x, y, areas):
        for node, props in self.streams:
            left, top = props['position']
            scale, width, height = areas.get((left, top), (1, 0, 0))
            dx, dy = x - left, y - top
            if 0 <= dx < width and 0 <= dy < height:
                # Mutter divides a stream position by the monitor's scale.
                return node, float(dx * scale), float(dy * scale), scale, *props['size']
        raise Refused('outside_shared_screen')

    def motion(self, point, previous=None):
        self.require_shared()
        node, x, y, scale, width, height = point
        # The portal refuses positions past the scaled size the stream started with: that far part is reached relatively.
        reachable = x < width and y < height
        if reachable or not previous or previous[0] != node:
            from_x, from_y = (x, y) if reachable else (min(x, width - 1), min(y, height - 1))
            self.notify('NotifyPointerMotionAbsolute', 'udd', node, from_x, from_y)
        else:
            _, from_x, from_y, *_ = previous
        if not reachable:
            self.notify('NotifyPointerMotion', 'dd', (x - from_x) / scale, (y - from_y) / scale)

    def pointer(self, message):
        op = message['op']
        glide = round(min(max(message.get('glideMs', 200), 0), 200))
        areas = self.layout()
        if areas != self.shared:
            raise Refused('display_changed')
        if op == 'drag':
            x, y = message['fromX'], message['fromY']
            dx, dy = message['toX'] - x, message['toY'] - y
            points = [self.point(x + dx * i / 30, y + dy * i / 30, areas) for i in range(31)]
            self.motion(points[0])
            yield glide
            self.hold(BUTTON, 272, True)
            yield 50
            for previous, point in zip(points, points[1:]):
                self.motion(point, previous)
                yield 15
            yield 50
            self.hold(BUTTON, 272, False)
            return
        point = self.point(message['x'], message['y'], areas)
        self.motion(point)
        yield glide
        self.require_shared()
        if op == 'click':
            button = BUTTONS[message.get('button', 'left')]
            modifiers = [sym for sym in map(key_sym, message.get('modifiers', [])) if sym]
            for sym in modifiers:
                self.hold(KEY, sym, True)
                yield 0
            if modifiers:
                # GNOME passes a key on later than a button: pressed at once, the click arrives without its modifier.
                yield 40
            for _ in range(message.get('count', 1)):
                self.hold(BUTTON, button, True)
                yield 40
                self.hold(BUTTON, button, False)
                yield 60
        elif op == 'scroll':
            axis, direction = AXES[message['direction']]
            self.notify('NotifyPointerAxisDiscrete', 'ui', axis, direction * message['amount'])

    def run(self, message):
        op = message['op']
        if op == 'close':
            self.close()
            return {}
        if op not in ('open', 'focus', 'move', 'click', 'drag', 'scroll', 'type', 'key'):
            raise Refused('invalid_arguments')
        # Nobody could answer the permission dialog behind the lock screen either.
        if self.call(SAVER, '/org/gnome/ScreenSaver', SAVER, 'GetActive')[0]:
            raise Refused('locked')
        if op == 'open':
            yield from self.open()
            return {}
        last = message.get('last')
        if op == 'focus':
            return {'last': message['window']}
        self.require_shared()
        try:
            if op in ('type', 'key'):
                yield from self.keyboard(message, last)
            else:
                if op in ('click', 'drag'):
                    last = message.get('window') or last
                yield from self.pointer(message)
        finally:
            self.release()
            if self.held and not self.closed_handle:
                # Closing also releases input when the portal rejected a release.
                self.close()
                emit(closed=True)
                raise Refused('not_shared')
        return {'last': last}

    def execute(self, message):
        ident = message.get('id')
        try:
            result = yield from self.run(message)
            emit(id=ident, ok=True, **result)
        except Refused as error:
            emit(id=ident, ok=False, code=error.args[0])
        except (KeyError, TypeError, ValueError, OverflowError):
            emit(id=ident, ok=False, code='invalid_arguments')
        except Exception:
            emit(id=ident, ok=False, code='desktop_error')
        finally:
            if self.closed_handle:
                self.close()

    def step(self):
        if self.command is None and self.commands:
            self.command = self.execute(self.commands.popleft())
        if self.command is not None:
            try:
                delay = next(self.command)
            except StopIteration:
                self.command = None
                if self.commands:
                    GLib.idle_add(self.step)
            else:
                if delay:
                    GLib.timeout_add(delay, self.step)
                else:
                    GLib.idle_add(self.step)
        return GLib.SOURCE_REMOVE

    def read(self, fd, condition):
        incoming = os.read(fd, 65536) if condition & GLib.IO_IN else b''
        if not incoming:
            return self.stop()
        self.buffer += incoming
        lines = self.buffer.split(b'\n')
        self.buffer = lines.pop()
        waiting = self.command is not None or bool(self.commands)
        for line in lines:
            try:
                message = json.loads(line)
                if not isinstance(message, dict):
                    continue
            except ValueError:
                continue
            if not self.ready:
                self.token = message.get('token')
                if not isinstance(self.token, str):
                    self.token = None
                self.ready = True
                emit(ready=True)
            else:
                self.commands.append(message)
        if self.commands and not waiting:
            GLib.idle_add(self.step)
        return GLib.SOURCE_CONTINUE

    def stop(self):
        self.close()
        self.loop.quit()
        return GLib.SOURCE_REMOVE

    def serve(self):
        GLib.unix_fd_add_full(GLib.PRIORITY_DEFAULT, sys.stdin.fileno(), GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR, self.read)
        GLib.unix_signal_add(GLib.PRIORITY_HIGH, signal.SIGTERM, self.stop)
        self.loop.run()


if __name__ == '__main__':
    try:
        Portal().serve()
    except Exception:
        sys.exit(1)
`

export const PORTAL_SCRIPT = PORTAL_LIB + PORTAL_MAIN
