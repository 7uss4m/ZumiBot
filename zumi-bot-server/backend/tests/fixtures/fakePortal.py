import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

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
SOURCES = 'org.gnome.desktop.input-sources'
NOTIFY = {
    'NotifyKeyboardKeysym': ('iu', 'key'),
    'NotifyPointerMotionAbsolute': ('udd', 'motion'),
    'NotifyPointerMotion': ('dd', 'relative'),
    'NotifyPointerButton': ('iu', 'button'),
    'NotifyPointerAxisDiscrete': ('ui', 'scroll'),
}


def serve(options, log):
    bus = Gio.bus_get_sync(Gio.BusType.SESSION)
    loop = GLib.MainLoop()
    settings = Gio.Settings.new(SOURCES)
    windows = options.get('windows', [{'id': 7, 'focused': True}])
    handle = None
    calls = 0
    keys = 0
    switching = False
    request_order = []
    saved_token = 'secret-old'

    def register(path, iface, methods, callback):
        xml = f'<node><interface name="{iface}">'
        for name, (inputs, outputs) in methods.items():
            xml += f'<method name="{name}">'
            for direction, types in [('in', inputs), ('out', outputs)]:
                xml += ''.join(f'<arg type="{t}" direction="{direction}"/>' for t in types)
            xml += '</method>'
        info = Gio.DBusNodeInfo.new_for_xml(xml + '</interface></node>')
        bus.register_object(path, info.interfaces[0], callback, None, None)

    def record(event):
        with log.open('a') as out:
            print(json.dumps([time.monotonic(), *event]), file=out)

    def dispatch(_bus, sender, path, iface, method, parameters, invocation):
        nonlocal handle, calls, keys, switching, saved_token
        args = parameters.unpack()
        if method == 'GetActive':
            invocation.return_value(V('(b)', (options.get('locked', False),)))
        elif method == 'GetCurrentState':
            x, y = options.get('position', [0, 0])
            specs = [('DP-1', 'V', 'P', '1'), ('DP-2', 'V', 'P', '2')]
            sizes = [options.get('mode', [1920, 1080]), [800, 600]]
            modes = [((spec, [('old', 640, 480, 60.0, 1.0, [1.0], {}),
                              ('now', *size, 60.0, 1.0, [1.0], {'is-current': V('b', True)})], {}))
                     for spec, size in zip(specs, sizes)]
            monitors = [(x, y, options.get('scale', 1.0), options.get('transform', 0), True, specs[:1], {}),
                        (x + 5000, y, 3.0, 0, False, specs[1:], {})]
            layout = {'layout-mode': V('u', options.get('layout_mode', 1))}
            invocation.return_value(V('(ua((ssss)a(siiddada{sv})a{sv})a(iiduba(ssss)a{sv})a{sv})', (1, modes, monitors, layout)))
        elif method == 'GetRects':
            invocation.return_value(V('(s)', (json.dumps(windows),)))
        elif method == 'Activate':
            for window in windows:
                window['focused'] = window['id'] == args[0]
            invocation.return_value(V('(b)', (any(w['focused'] for w in windows),)))
        elif method == 'Close':
            record(['close'])
            invocation.return_value(None)
        elif method in NOTIFY:
            calls += 1
            kind = NOTIFY[method][1]
            if options.get('fail_after') == calls:
                invocation.return_dbus_error('org.freedesktop.DBus.Error.Failed', 'secret-old')
                return
            event = args[3:] if kind == 'motion' else args[2:]
            # The real portal holds positions to the stream's advertised size, although Mutter reads physical pixels.
            if kind == 'motion' and any(v < 0 or v >= size for v, size in zip(event, options.get('size', [1920, 1080]))):
                invocation.return_dbus_error('org.freedesktop.DBus.Error.Failed', 'Invalid position')
                return
            record([kind, *event])
            if kind == 'key':
                sym, state = event
                if sym == 0xffeb:
                    switching = bool(state)
                if switching and sym == 32 and state:
                    mru = settings.get_value('mru-sources').unpack()
                    settings.set_value('mru-sources', V('a(ss)', mru[::-1]))
                    Gio.Settings.sync()
                if not switching and not state and sym != 0xffeb:
                    keys += 1
                    if keys == options.get('lose_after'):
                        for window in windows:
                            window['focused'] = False
            if calls == options.get('rescale_after'):
                options.update(scale=1.25, size=[1536, 864])
            if calls == options.get('close_after'):
                # The user ended the share: only a session that asks again is valid now.
                saved_token = None
                bus.emit_signal(sender, handle, SESSION, 'Closed', None)
            invocation.return_value(None)
        else:
            opts = args[-1]
            request_order.append(method)
            expected = ['CreateSession', 'SelectDevices', 'SelectSources', 'Start']
            valid = request_order == expected[:len(request_order)]
            client = sender[1:].replace('.', '_')
            request = f'{ROOT}/request/{client}/{opts["handle_token"]}'
            reply = {}
            status = 0
            if method == 'CreateSession':
                handle = f'{ROOT}/session/{client}/{opts["session_handle_token"]}'
                register(handle, SESSION, {'Close': ([], [])}, dispatch)
                reply['session_handle'] = V('s', handle)
            if method == 'SelectDevices':
                valid &= (opts.get('types'), opts.get('persist_mode'), opts.get('restore_token')) == (3, 2, saved_token)
                valid &= all(parameters.get_child_value(1).lookup_value(key, None).get_type_string() == 'u'
                             for key in ('types', 'persist_mode'))
            if method == 'SelectSources':
                valid &= opts.get('types') == opts.get('cursor_mode') == 1 and 'persist_mode' not in opts
                valid &= all(parameters.get_child_value(1).lookup_value(key, None).get_type_string() == 'u'
                             for key in ('types', 'cursor_mode'))
            if method == 'Start':
                status = int(options.get('refuse', False))
                reply = {
                    'devices': V('u', 3),
                    'restore_token': V('s', 'secret-new'),
                    'streams': V('a(ua{sv})', [(42, {
                        'position': V('(ii)', tuple(options.get('position', [0, 0]))),
                        'size': V('(ii)', tuple(options.get('size', [1920, 1080]))),
                    })]),
                }
                request_order.clear()
                if valid and not status:
                    saved_token = 'secret-new'
            # The response can beat the method reply.
            bus.emit_signal(sender, request, REQUEST, 'Response', V('(ua{sv})', (status if valid else 2, reply)))
            invocation.return_value(V('(o)', (request,)))

    register(ROOT, REMOTE, {
        'CreateSession': (['a{sv}'], ['o']),
        'SelectDevices': (['o', 'a{sv}'], ['o']),
        'Start': (['o', 's', 'a{sv}'], ['o']),
        **{method: (['o', 'a{sv}', *sig], []) for method, (sig, _) in NOTIFY.items()},
    }, dispatch)
    register(ROOT, CAST, {'SelectSources': (['o', 'a{sv}'], ['o'])}, dispatch)
    register('/org/cua/WinRects', RECTS, {'GetRects': ([], ['s']), 'Activate': (['u'], ['b'])}, dispatch)
    register('/org/gnome/ScreenSaver', SAVER, {'GetActive': ([], ['b'])}, dispatch)
    register('/org/gnome/Mutter/DisplayConfig', DISPLAY, {
        'GetCurrentState': ([], ['u', 'a((ssss)a(siiddada{sv})a{sv})', 'a(iiduba(ssss)a{sv})', 'a{sv}']),
    }, dispatch)
    for name in (PORTAL, RECTS, SAVER, DISPLAY):
        bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                      'RequestName', V('(su)', (name, 4)), GLib.VariantType('(u)'), Gio.DBusCallFlags.NONE, 1000, None)
    print('ready', flush=True)
    loop.run()


def run(data, directory):
    options = data['options']
    os.environ.update(GSETTINGS_BACKEND='keyfile', XDG_CONFIG_HOME=directory)
    settings = Gio.Settings.new(SOURCES)
    sources = [('xkb', 'us'), ('xkb', 'ara')]
    settings.set_value('sources', V('a(ss)', sources))
    recent = sources[::-1] if options.get('arabic') else sources
    settings.set_value('mru-sources', V('a(ss)', options.get('recent', recent)))
    Gio.Settings.new('org.gnome.desktop.wm.keybindings').set_strv('switch-input-source', ['<Super>space'])
    Gio.Settings.sync()
    log = Path(directory) / 'events'
    with subprocess.Popen([sys.executable, '-I', __file__, json.dumps(options), str(log)],
                          stdout=subprocess.PIPE, text=True) as portal:
        try:
            assert portal.stdout.readline().strip() == 'ready'
            with subprocess.Popen([sys.executable, '-I', '-c', data['script'] or ''],
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, text=True) as helper:
                lines = []

                def send(message):
                    helper.stdin.write(json.dumps(message) + '\n')
                    helper.stdin.flush()
                    while True:
                        line = helper.stdout.readline()
                        if not line:
                            raise RuntimeError('portal helper exited before replying')
                        result = json.loads(line)
                        lines.append(result)
                        if 'ready' in result or 'id' in result:
                            return

                try:
                    send({'token': 'secret-old'})
                    for index, cmd in enumerate(data['commands']):
                        send({'id': index, **cmd})
                    stop = options.get('stop')
                    if stop:
                        helper.stdin.write(json.dumps({
                            'id': len(data['commands']), 'op': 'drag', 'window': 7, 'glideMs': 0,
                            'fromX': 100, 'fromY': 50, 'toX': 120, 'toY': 50,
                        }) + '\n')
                        helper.stdin.flush()
                        deadline = time.monotonic() + 1
                        while not log.exists() or not any(json.loads(line)[1:] == ['button', 272, 1] for line in log.read_text().splitlines()):
                            assert time.monotonic() < deadline, 'drag did not press the button'
                            time.sleep(0.002)
                    if stop == 'sigterm':
                        helper.terminate()
                    else:
                        helper.stdin.close()
                    assert helper.wait(timeout=1) == 0
                    lines.extend(map(json.loads, helper.stdout))
                    stderr = helper.stderr.read()
                finally:
                    if helper.poll() is None:
                        helper.kill()
        finally:
            portal.terminate()
    events = list(map(json.loads, log.read_text().splitlines())) if log.exists() else []
    inputs = [event for event in events if event[1] != 'close']
    return {'lines': lines, 'input': [event[1:] for event in inputs], 'times': [event[0] * 1000 for event in inputs],
            'closes': len(events) - len(inputs), 'stderr': stderr}


if __name__ == '__main__':
    if len(sys.argv) > 1:
        serve(json.loads(sys.argv[1]), Path(sys.argv[2]))
    else:
        if not os.environ.get('DBUS_SESSION_BUS_ADDRESS'):
            raise RuntimeError('a private bus is required')
        with tempfile.TemporaryDirectory(prefix='zumibot-fake-portal-') as directory:
            print(json.dumps(run(json.load(sys.stdin), directory)))
