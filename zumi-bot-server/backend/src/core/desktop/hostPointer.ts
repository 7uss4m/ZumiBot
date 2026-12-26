// The agent's hands on the user's X11 screen ("My computer"). It borrows the user's own pointer and keyboard (XTest core
// events) for the moment of each action and puts the pointer back where it was, with the real cursor hidden meanwhile:
// the user sees only the agent's colored cursor, which the shell draws. A second X pointer (MPX) was tried first and
// dropped: Mutter moved the user's keyboard focus to no window on the agent's clicks, X drew both cursors in software
// (flicker), and GTK lost the agent's keys or crashed when its keyboard went away. Typing only goes to the window the
// agent clicked or focused last, never to whatever the user has focused. A small Python helper does the X calls
// through ctypes (libX11, libXtst and libXfixes ship with every X11 desktop), so nothing is compiled or installed.
import { spawn, type ChildProcessByStdio } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'

/** JSON lines in, JSON lines out. The cursor is hidden only while an action runs; X shows it again if the helper dies. */
export const POINTER_SCRIPT = String.raw`
import ctypes, json, signal, sys, time
from ctypes import c_int, c_uint, c_ulong, c_long, c_char_p, c_void_p, c_ubyte, POINTER, Structure, byref, CFUNCTYPE
X = ctypes.CDLL('libX11.so.6'); Xt = ctypes.CDLL('libXtst.so.6'); Xf = ctypes.CDLL('libXfixes.so.3')
X.XOpenDisplay.restype = c_void_p; X.XOpenDisplay.argtypes = [c_char_p]
X.XDefaultRootWindow.restype = c_ulong; X.XDefaultRootWindow.argtypes = [c_void_p]
X.XSync.argtypes = [c_void_p, c_int]
X.XStringToKeysym.argtypes = [c_char_p]; X.XStringToKeysym.restype = c_ulong
X.XDisplayKeycodes.argtypes = [c_void_p, POINTER(c_int), POINTER(c_int)]
X.XkbKeycodeToKeysym.argtypes = [c_void_p, c_ubyte, c_int, c_int]; X.XkbKeycodeToKeysym.restype = c_ulong
X.XChangeKeyboardMapping.argtypes = [c_void_p, c_int, c_int, POINTER(c_ulong), c_int]
X.XkbGetState.argtypes = [c_void_p, c_uint, c_void_p]
X.XFree.argtypes = [c_void_p]
X.XQueryPointer.argtypes = [c_void_p, c_ulong, POINTER(c_ulong), POINTER(c_ulong), POINTER(c_int), POINTER(c_int), POINTER(c_int), POINTER(c_int), POINTER(c_uint)]
X.XQueryTree.argtypes = [c_void_p, c_ulong, POINTER(c_ulong), POINTER(c_ulong), POINTER(c_void_p), POINTER(c_uint)]
X.XGetInputFocus.argtypes = [c_void_p, POINTER(c_ulong), POINTER(c_int)]
X.XInternAtom.argtypes = [c_void_p, c_char_p, c_int]; X.XInternAtom.restype = c_ulong
X.XSendEvent.argtypes = [c_void_p, c_ulong, c_int, c_long, c_void_p]
Xt.XTestFakeMotionEvent.argtypes = [c_void_p, c_int, c_int, c_int, c_ulong]
Xt.XTestFakeButtonEvent.argtypes = [c_void_p, c_uint, c_int, c_ulong]
Xt.XTestFakeKeyEvent.argtypes = [c_void_p, c_uint, c_int, c_ulong]
Xf.XFixesHideCursor.argtypes = [c_void_p, c_ulong]; Xf.XFixesShowCursor.argtypes = [c_void_p, c_ulong]
class ClientMessage(Structure):
    _fields_ = [('type', c_int), ('serial', c_ulong), ('send_event', c_int), ('display', c_void_p), ('window', c_ulong),
                ('message_type', c_ulong), ('format', c_int), ('data', c_long * 5), ('pad', c_long * 12)]
ERRORS = []
HANDLER = CFUNCTYPE(c_int, c_void_p, c_void_p)(lambda d, e: ERRORS.append(1) or 0)
X.XSetErrorHandler.argtypes = [c_void_p]; X.XSetErrorHandler(HANDLER)
d = X.XOpenDisplay(None)
if not d:
    print(json.dumps({'ready': False, 'code': 'no_display'}), flush=True); sys.exit(1)
root = X.XDefaultRootWindow(d)
hidden = [False]
def hide():
    if not hidden[0]: Xf.XFixesHideCursor(d, root); X.XSync(d, 0); hidden[0] = True
def show():
    if hidden[0]: Xf.XFixesShowCursor(d, root); X.XSync(d, 0); hidden[0] = False
def bye(*_):
    try: show()
    finally: sys.exit(0)
signal.signal(signal.SIGTERM, bye)
def pointer():
    r, c = c_ulong(0), c_ulong(0); x, y, wx, wy = c_int(0), c_int(0), c_int(0), c_int(0); m = c_uint(0)
    X.XQueryPointer(d, root, byref(r), byref(c), byref(x), byref(y), byref(wx), byref(wy), byref(m)); return x.value, y.value
def motion(x, y):
    Xt.XTestFakeMotionEvent(d, -1, int(round(x)), int(round(y)), 0); X.XSync(d, 0)
def path(x0, y0, x1, y1, ms):
    steps = max(1, int(ms / 15))
    for i in range(1, steps + 1):
        t = i / steps; motion(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t); time.sleep(ms / 1000 / steps)
def button(b, down):
    Xt.XTestFakeButtonEvent(d, b, 1 if down else 0, 0); X.XSync(d, 0)
CORE_KBD = 0x100
def group():
    state = (c_ubyte * 32)(); X.XkbGetState(d, CORE_KBD, state); return state[0]
def keycode_map():
    # The active layout (XKB group) only, as the user's own keys would type: sym -> (code, level). A key with no
    # symbol at all is kept as the spare that types whatever the layout lacks.
    lo, hi = c_int(0), c_int(0); X.XDisplayKeycodes(d, byref(lo), byref(hi)); g = group(); out = {}; spare = 0
    for code in range(lo.value, hi.value + 1):
        if not any(X.XkbKeycodeToKeysym(d, code, gg, lv) for gg in range(4) for lv in (0, 1)):
            spare = spare or code; continue
        for level in (0, 1):
            sym = X.XkbKeycodeToKeysym(d, code, g, level)
            if sym and sym not in out: out[sym] = (code, level)
    return out, spare
def bind(code, sym):
    syms = (c_ulong * 4)(sym, sym, sym, sym); X.XChangeKeyboardMapping(d, code, 4, syms, 1); X.XSync(d, 0)
    # Clients reload the keymap on MappingNotify; the key must not arrive before they have.
    time.sleep(0.03)
def unbind(code):
    syms = (c_ulong * 4)(0, 0, 0, 0); X.XChangeKeyboardMapping(d, code, 4, syms, 1); X.XSync(d, 0)
def plan_keys(syms):
    # Each sym -> (code, level), or (None, sym) for one the layout lacks, typed on the spare key; None when impossible.
    table, spare = keycode_map(); shift = table.get(X.XStringToKeysym(b'Shift_L')); steps = []
    for sym in syms:
        hit = table.get(sym)
        if hit and (hit[1] == 0 or shift): steps.append(hit)
        elif spare and sym: steps.append((None, sym))
        else: return None, 0, 0
    return steps, spare, shift[0] if shift else 0
NAMED = {'enter': 'Return', 'return': 'Return', 'tab': 'Tab', 'escape': 'Escape', 'backspace': 'BackSpace', 'delete': 'Delete',
         'space': 'space', 'up': 'Up', 'down': 'Down', 'left': 'Left', 'right': 'Right', 'home': 'Home', 'end': 'End',
         'pageup': 'Prior', 'pagedown': 'Next', 'insert': 'Insert', 'ctrl': 'Control_L', 'alt': 'Alt_L', 'shift': 'Shift_L',
         'super': 'Super_L', 'menu': 'Menu', 'capslock': 'Caps_Lock', 'print': 'Print'}
def char_sym(ch):
    cp = ord(ch)
    if ch == '\n' or ch == '\r': return 0xff0d
    if ch == '\t': return 0xff09
    if 0x20 <= cp <= 0x7e or 0xa0 <= cp <= 0xff: return cp
    return 0x01000000 | cp
def key_sym(name):
    if len(name) == 1: return char_sym(name)
    if name.startswith('f') and name[1:].isdigit(): return X.XStringToKeysym(('F' + name[1:]).encode())
    named = NAMED.get(name)
    if named: return X.XStringToKeysym(named.encode())
    return X.XStringToKeysym(name.encode()) or X.XStringToKeysym(name.capitalize().encode())
def key(code, down):
    Xt.XTestFakeKeyEvent(d, code, 1 if down else 0, 0); X.XSync(d, 0)
def mods(names, down, table):
    codes = [table[key_sym(n)][0] for n in names if key_sym(n) in table]
    for c in (codes if down else reversed(codes)): key(c, down)
def top(w):
    # The window's child of the root (the frame, under a reparenting window manager).
    for _ in range(64):
        if w in (0, 1, root): return w
        r, p, kids, n = c_ulong(0), c_ulong(0), c_void_p(0), c_uint(0)
        if not X.XQueryTree(d, w, byref(r), byref(p), byref(kids), byref(n)): return 0
        if kids.value: X.XFree(kids)
        if p.value == root or p.value == 0: return w
        w = p.value
    return 0
def focused():
    w, r = c_ulong(0), c_int(0); X.XGetInputFocus(d, byref(w), byref(r)); return w.value
last = [0]
def activate(window):
    ev = ClientMessage(); ev.type = 33; ev.send_event = 1; ev.window = window
    ev.message_type = X.XInternAtom(d, b'_NET_ACTIVE_WINDOW', 0); ev.format = 32; ev.data[0] = 2
    X.XSendEvent(d, root, 0, (1 << 19) | (1 << 20), byref(ev)); X.XSync(d, 0)
def own_focus():
    # Keys go to the agent's window or nowhere: never to a window the user moved to.
    if not last[0]: return 'no_target'
    want = top(last[0])
    if not want: return 'unknown_window'
    if top(focused()) == want: return None
    activate(last[0])
    for _ in range(10):
        time.sleep(0.03)
        if top(focused()) == want: return None
    return 'focus_lost'
def reach_at(x, y, wait=0.2):
    # The app's drawn cursor glides there meanwhile (200 ms); act once it has arrived. A batch's later steps wait less.
    hide(); motion(x, y); time.sleep(wait)
def run(m):
    op = m['op']
    if op in ('type', 'key'):
        code = own_focus()
        if code: return code
        return act(m)
    if op == 'focus':
        last[0] = m['window']; return None
    if op not in ('move', 'click', 'drag', 'scroll'): return 'invalid_arguments'
    home = pointer()
    try: return act(m)
    finally:
        motion(*home); show()
def act(m):
    op = m['op']
    g = min(max(m.get('glideMs', 200), 0), 200) / 1000
    reach = lambda x, y: reach_at(x, y, g)
    # The follow-up screenshot's settle gives a hover time to show; no extra wait here.
    if op == 'move': reach(m['x'], m['y'])
    elif op == 'click':
        if m.get('window'): last[0] = m['window']
        table = keycode_map()[0]; reach(m['x'], m['y']); mods(m.get('modifiers', []), True, table)
        b = {'left': 1, 'middle': 2, 'right': 3}[m.get('button', 'left')]
        for _ in range(m.get('count', 1)): button(b, True); time.sleep(0.04); button(b, False); time.sleep(0.06)
        mods(m.get('modifiers', []), False, table)
    elif op == 'drag':
        if m.get('window'): last[0] = m['window']
        reach(m['fromX'], m['fromY']); button(1, True); time.sleep(0.05)
        path(m['fromX'], m['fromY'], m['toX'], m['toY'], 450); time.sleep(0.05); button(1, False)
    elif op == 'scroll':
        reach(m['x'], m['y']); b = {'up': 4, 'down': 5, 'left': 6, 'right': 7}[m['direction']]
        for _ in range(m['amount']): button(b, True); button(b, False); time.sleep(0.02)
    elif op == 'type':
        steps, spare, shift = plan_keys([char_sym(ch) for ch in m['text']])
        if steps is None: return 'untypable'
        try:
            for code, level in steps:
                if code is None: bind(spare, level); key(spare, True); key(spare, False)
                else:
                    if level == 1: key(shift, True)
                    key(code, True); key(code, False)
                    if level == 1: key(shift, False)
                time.sleep(0.008)
        finally:
            if spare: unbind(spare)
    elif op == 'key':
        steps, spare, shift = plan_keys([key_sym(n) for n in m['keys']])
        if steps is None or sum(1 for c, _ in steps if c is None) > 1: return 'unknown_key'
        codes = []
        try:
            for code, level in steps:
                if code is None: bind(spare, level); code = spare
                codes.append(code)
            for c in codes: key(c, True)
            for c in reversed(codes): key(c, False)
        finally:
            if spare: unbind(spare)
    else: return 'invalid_arguments'
    return None
print(json.dumps({'ready': True}), flush=True)
for line in sys.stdin:
    try: m = json.loads(line)
    except ValueError: continue
    ERRORS.clear()
    try: code = run(m)
    except (KeyError, TypeError, ValueError): code = 'invalid_arguments'
    except Exception: code = 'desktop_error'
    if code is None and ERRORS: code = 'x_error'
    print(json.dumps({'id': m.get('id'), 'ok': code is None, **({'code': code} if code else {})}), flush=True)
bye()
`

/** How long the helper waits for the drawn cursor to arrive before acting, 0-200 ms; 200 when absent. */
type Glide = { glideMs?: number }
export type PointerCommand =
  | ({ op: 'move'; x: number; y: number } & Glide)
  | { op: 'focus'; window: number }
  | ({
      op: 'click'
      x: number
      y: number
      window?: number
      button?: 'left' | 'middle' | 'right'
      count?: number
      modifiers?: string[]
    } & Glide)
  | ({ op: 'drag'; fromX: number; fromY: number; toX: number; toY: number; window?: number } & Glide)
  | ({ op: 'scroll'; x: number; y: number; direction: 'up' | 'down' | 'left' | 'right'; amount: number } & Glide)
  | { op: 'type'; text: string }
  | { op: 'key'; keys: string[] }
export type PointerReply = { ok: true } | { ok: false; code: string }

const START_MS = 5000

/** One helper per host desktop; `request` runs commands one at a time, in order. */
export class HostPointer {
  private readonly pending = new Map<number, (reply: PointerReply) => void>()
  private nextId = 1
  private buffer = ''
  private exitCbs: (() => void)[] = []
  private exited = false
  private constructor(private readonly child: ChildProcessByStdio<Writable, Readable, null>) {}

  /** `name` labels the X devices ("<name> pointer"); env is the display's (DISPLAY, XAUTHORITY) and nothing of ZumiBot's. */
  static async start(python: string, name: string, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<HostPointer> {
    const child = spawn(python, ['-I', '-c', POINTER_SCRIPT, name], { env, stdio: ['pipe', 'pipe', 'ignore'] }) as ChildProcessByStdio<
      Writable,
      Readable,
      null
    >
    const pointer = new HostPointer(child)
    child.stdin.on('error', () => {})
    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => fail('Pointer helper did not start in time'), START_MS)
      const fail = (message: string) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', aborted)
        child.kill('SIGKILL')
        reject(new Error(message))
      }
      const aborted = () => fail('Desktop start cancelled')
      signal.addEventListener('abort', aborted, { once: true })
      pointer.onFirstLine = (line) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', aborted)
        let ok = false
        try {
          ok = (JSON.parse(line) as { ready?: unknown }).ready === true
        } catch {
          /* not JSON: refused below */
        }
        if (ok) resolve()
        else fail('Pointer helper could not make its pointer')
      }
      child.once('exit', () => fail('Pointer helper exited during start'))
    })
    child.stdout.on('data', (chunk: Buffer) => pointer.read(chunk.toString('utf8')))
    child.once('exit', () => pointer.finish())
    await ready
    return pointer
  }

  private onFirstLine: ((line: string) => void) | null = null
  private read(text: string): void {
    this.buffer += text
    // A helper that writes one huge line is broken; drop it rather than grow without bound.
    if (this.buffer.length > 65536) this.buffer = ''
    let at: number
    while ((at = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, at)
      this.buffer = this.buffer.slice(at + 1)
      if (this.onFirstLine) {
        const first = this.onFirstLine
        this.onFirstLine = null
        first(line)
        continue
      }
      let reply: { id?: unknown; ok?: unknown; code?: unknown }
      try {
        reply = JSON.parse(line) as typeof reply
      } catch {
        continue
      }
      const done = typeof reply.id === 'number' ? this.pending.get(reply.id) : undefined
      if (!done) continue
      this.pending.delete(reply.id as number)
      const code = typeof reply.code === 'string' && /^[a-z0-9_]{1,64}$/.test(reply.code) ? reply.code : 'desktop_error'
      done(reply.ok === true ? { ok: true } : { ok: false, code })
    }
  }

  async prepare(_signal: AbortSignal): Promise<PointerReply> {
    return { ok: true }
  }

  request(command: PointerCommand, signal: AbortSignal): Promise<PointerReply> {
    if (this.exited) return Promise.reject(new Error('Desktop unavailable'))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const aborted = () => {
        this.pending.delete(id)
        reject(new Error('cancelled'))
      }
      if (signal.aborted) return aborted()
      signal.addEventListener('abort', aborted, { once: true })
      this.pending.set(id, (reply) => {
        signal.removeEventListener('abort', aborted)
        resolve(reply)
      })
      this.child.stdin.write(`${JSON.stringify({ ...command, id })}\n`)
    })
  }

  isClosed(): boolean {
    return this.exited
  }
  onExit(cb: () => void): void {
    if (this.exited) queueMicrotask(cb)
    else this.exitCbs.push(cb)
  }
  private finish(): void {
    if (this.exited) return
    this.exited = true
    for (const done of this.pending.values()) done({ ok: false, code: 'desktop_restarted' })
    this.pending.clear()
    for (const cb of this.exitCbs.splice(0)) cb()
  }

  /** Ending stdin makes the helper remove its pointer; SIGTERM does too, SIGKILL after 2 s leaves it for the next start of its name. */
  async close(): Promise<void> {
    if (this.exited) return
    const gone = new Promise<void>((resolve) => this.onExit(resolve))
    this.child.stdin.end()
    const timer = setTimeout(() => this.child.kill('SIGTERM'), 1000)
    const hard = setTimeout(() => this.child.kill('SIGKILL'), 2000)
    await gone
    clearTimeout(timer)
    clearTimeout(hard)
  }
}
