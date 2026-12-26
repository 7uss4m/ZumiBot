# My computer on Wayland Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Agents can use the user's own screen in a GNOME Wayland session, with the same tools, approval cards and drawn cursor as on X11.

**Architecture:** A live session check picks an `x11` or `gnome-wayland` backend. On Wayland, `cua-driver` looks through its GNOME extension, and one shared Python helper sends input through the RemoteDesktop portal, speaking the JSON lines `HostPointer` already speaks. The shell runs today's `agentCursor.ts` unchanged in a second process under XWayland.

**Tech Stack:** TypeScript, Node 22, Electron, Python 3 with `gi` (Gio), `libxkbcommon` through ctypes, xdg-desktop-portal, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-25-my-computer-wayland-design.md`

## Global Constraints

- Keys go to the window the agent chose, or nowhere. Check focus before **every** character.
- X11 behaviour, and every existing X11 test, stays unchanged.
- The cursor looks and behaves exactly as on X11. `agentCursor.ts` keeps its HTML, sizes and timings.
- GNOME Shell 45 to 49 only. Extension UUID `winrects@cua`, D-Bus name `org.cua.WinRects`, API version 10 or newer.
- ZumiBot never installs the extension and never changes GNOME settings.
- `CUA_DRIVER_RS_ENABLE_WAYLAND=1` and Wayland variables reach the host surface only, never the agent's private desktop.
- The restore token lives only in `<data>/host-desktops/portal.json`, mode 0600. It never reaches argv, logs, errors, sync or backups.
- Every host action keeps its approval card.
- No new npm dependency. Comments are short and say why.
- **Do not commit.** The user commits. Each task ends with its tests passing and the changes left in the working tree.

## Review Focus

1. The server outlives a sign-out and the next sign-in is the other session type: the next turn uses the new session. (Task 1)
2. Ctrl+S while Arabic is active: the shortcut works and the layout comes back. (Task 2)
3. The user takes 24 seconds or more in GNOME's dialog: the action waits, up to 2 minutes. (Task 4)
4. The user ends the share from GNOME's top bar in mid-action: held keys and buttons are not left down, and the next action asks again. (Task 3)
5. XWayland or the cursor process dies: actions still work, without a cursor. (Task 5)

## File Structure

| File | Responsibility |
|---|---|
| `backend/src/core/desktop/hostSession.ts` (new) | Reads the live session, probes GNOME and the extension, picks the backend |
| `backend/src/core/desktop/portalScript.ts` (new) | The Python source: `PORTAL_LIB` (pure functions) and `PORTAL_MAIN` (D-Bus and the command loop) |
| `backend/src/core/desktop/portalHands.ts` (new) | One shared portal helper for all agents: permission, token, idle close |
| `backend/src/core/desktop/hostDesktop.ts` | Uses the backend; X11 path as today |
| `zumi-bot-desktop/src/main/boot.ts` (new) | Entry: the normal shell or the cursor process |
| `zumi-bot-desktop/src/main/cursorProcess.ts` (new) | Runs `createAgentCursors` from JSON lines |
| `zumi-bot-desktop/src/main/cursorHost.ts` (new) | Same interface as `createAgentCursors`, in this process or through the child |

`backend/` and `shared/` below mean `zumi-bot-server/backend/` and `zumi-bot-server/shared/`.

---

### Task 1: Live session and backend choice

**Files:**
- Create: `backend/src/core/desktop/hostSession.ts`
- Modify: `backend/src/core/desktop/hostDesktop.ts` (`hostMissing`), `desktopApplication.ts`, `desktopTurns.ts`, `desktopPrompt.ts` (`HOST_FIX`), `backend/src/wiring/desktops.ts`
- Test: `backend/tests/core/desktop/hostSession.test.ts`, `hostDesktop.test.ts`

**Interfaces:**
- Produces:
  - `type HostBackend = 'x11' | 'gnome-wayland'`
  - `interface HostSession { env: NodeJS.ProcessEnv; backend: HostBackend; gnome: number | null; helper: number | null; portalPython: string | null }`
  - `mergeSessionEnv(server: NodeJS.ProcessEnv, manager: string): NodeJS.ProcessEnv`
  - `readHostSession(env: NodeJS.ProcessEnv, run?: Run): Promise<HostSession>` with `type Run = (file: string, args: string[], env: NodeJS.ProcessEnv) => Promise<string>`
  - `hostMissing(session: HostSession, runtime: HostRuntime, platform?: NodeJS.Platform): string[]`
  - `DesktopApplication.missing(): Promise<readonly string[]>`, and `combineDesktopTurns(own, host, missing: () => Promise<readonly string[]>)`

- [ ] **Step 1: Write the failing tests**

```ts
const manager = 'DISPLAY=:0\nWAYLAND_DISPLAY=wayland-0\nXDG_SESSION_TYPE=wayland\nXAUTHORITY=/run/a\nSECRET=x\n'
it('takes the display variables from the live session, and drops stale ones', () => {
  const env = mergeSessionEnv({ ZUMIBOT_MODE: 'local', DISPLAY: ':1', XDG_SESSION_TYPE: 'x11', PATH: '/bin' }, manager)
  expect(env).toMatchObject({ ZUMIBOT_MODE: 'local', PATH: '/bin', DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0', XDG_SESSION_TYPE: 'wayland' })
  expect(env.SECRET).toBeUndefined()
  const back = mergeSessionEnv({ WAYLAND_DISPLAY: 'wayland-0', XDG_SESSION_TYPE: 'wayland' }, 'DISPLAY=:1\nXDG_SESSION_TYPE=x11\n')
  expect(back.WAYLAND_DISPLAY).toBeUndefined()
})
it('keeps the server env when the session cannot be read', () => {
  expect(mergeSessionEnv({ DISPLAY: ':1' }, '')).toEqual({ DISPLAY: ':1' })
})
// session(over) builds a ready gnome-wayland HostSession: gnome 46, helper 10, portalPython '/usr/bin/python3'
it.each([
  [{}, []],
  [{ helper: null }, ['the GNOME helper extension']],
  [{ helper: 9 }, ['the GNOME helper extension']],
  [{ gnome: 50, helper: null }, ['GNOME 45 to 49']],
  [{ gnome: null, helper: null }, ['GNOME 45 to 49']],
  [{ portalPython: null }, ['Python 3 with GObject (python3-gi)']]
])('names what a Wayland session lacks: %o', (over, missing) => {
  expect(hostMissing(session(over), { cuaDriver: '/c', python: '/p' }, 'linux')).toEqual(missing)
})
```

Change the existing `hostMissing` tests to pass an `x11` session, and replace the Wayland expectation there (`['an X11 session']`). A session with no `DISPLAY` and no `WAYLAND_DISPLAY` still gives `['an X11 session']`. Add a `combineDesktopTurns` case: `missing` returns `[]` on the first plan and `['cua-driver']` on the second, and the second turn's prompt names cua-driver.

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run zumi-bot-server/backend/tests/core/desktop/hostSession.test.ts zumi-bot-server/backend/tests/core/desktop/hostDesktop.test.ts`
Expected: FAIL, `hostSession` not found.

- [ ] **Step 3: Implement**

- The variables taken over: `DISPLAY`, `WAYLAND_DISPLAY`, `XAUTHORITY`, `XDG_SESSION_TYPE`, `XDG_CURRENT_DESKTOP`, `DBUS_SESSION_BUS_ADDRESS`. When the output is not empty, a display variable absent from it is removed.
- `readHostSession` runs `systemctl --user show-environment`, and on Wayland also a probe with `/usr/bin/python3 -I -c` that prints `{"gnome":46,"helper":10}` as JSON: `ShellVersion` of `org.gnome.Shell`, and `GetVersion` of `org.cua.WinRects`. An import error of `gi` means `portalPython: null`. Each command has a 3 s limit; a failure gives null, never a throw. Cache the result for 5 s.
- `plan()` and `status()` in `desktopApplication.ts` read `missing()` each time. The adapter calls `readHostSession` at each `launch`.
- New `HOST_FIX` entries:
  - `the GNOME helper extension`: `They run ~/.cua-driver/packages/current/wayland-helper/install.sh in a terminal, then sign out and in once. Tell them first that this extension lets any program running as them take screenshots and switch windows without asking.`
  - `GNOME 45 to 49`: `This Wayland session is not a GNOME version that is supported: they can choose an X11 session on the sign-in screen, such as "Ubuntu on Xorg".`
  - `Python 3 with GObject (python3-gi)`: `They install the python3-gi package.`

- [ ] **Step 4: Run the desktop tests and the backend typecheck**

Run: `npx vitest run zumi-bot-server/backend/tests/core/desktop && npm run typecheck -w @zumibot/backend`
Expected: PASS.

---

### Task 2: Typing plan for two layouts

**Files:**
- Create: `backend/src/core/desktop/portalScript.ts` (`PORTAL_LIB` only)
- Test: `backend/tests/core/desktop/portalScript.test.ts`

**Interfaces:**
- Produces, in Python inside `PORTAL_LIB`:
  - `load_layouts(sources: list[tuple[str, str]]) -> list[dict[int, bool]]`: for each GNOME source such as `('xkb', 'us')` or `('xkb', 'us+intl')`, the keysyms it can type. A non-`xkb` source gives an empty dict.
  - `plan_syms(syms: list[int], tables, active: int) -> list[tuple[int, list[int]]] | None`: runs of `(layout index, keysyms)`, or None when a keysym is in no layout.
  - `char_sym(ch: str) -> int` with `xkb_utf32_to_keysym`; `\n` is `0xff0d` and `\t` is `0xff09`.
  - `key_sym(name: str) -> int`: the same names as `NAMED` in `hostPointer.ts`, and `f1` to `f35`.
  - `NEUTRAL: set[int]`: Return, Tab, space, arrows, F keys and modifiers, which never force a switch.

- [ ] **Step 1: Write the failing test**

Run the library with `python3 -I -c` and print JSON. Skip the file only when `libxkbcommon.so.0` cannot be loaded.

```ts
// plan(text, active) returns [[layout, text], ...] or null, for sources us and ara
it('types in the active layout when it has every character', () => {
  expect(plan('Hello, {1}\n', 0)).toEqual([[0, 'Hello, {1}\n']])
  expect(plan('مرحبا', 1)).toEqual([[1, 'مرحبا']])
})
it('switches only where the active layout lacks a character', () => {
  expect(plan('abc مرحبا', 0)).toEqual([[0, 'abc '], [1, 'مرحبا']])
})
it('refuses the whole text when no layout has a character', () => {
  expect(plan('ok 🙂', 0)).toBeNull()
  expect(plan('ñ', 0)).toBeNull()
})
it('finds the layout for a shortcut', () => {
  expect(keys(['ctrl', 's'], 1)).toBe(0) // the layout to use
  expect(keys(['ctrl', 'enter'], 1)).toBe(1)
})
```

- [ ] **Step 2: Run and see it fail**

Run: `npx vitest run zumi-bot-server/backend/tests/core/desktop/portalScript.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `PORTAL_LIB`**

Build each table with `xkb_keymap_new_from_names` for one layout, and read levels 0 and 1 of group 0 of every keycode. `plan_syms` is greedy: stay in the current layout while it has the symbol, else move to the first layout that has it.

- [ ] **Step 4: Run it again.** Expected: PASS.

---

### Task 3: The portal helper

**Files:**
- Modify: `backend/src/core/desktop/portalScript.ts` (add `PORTAL_MAIN`)
- Test: `backend/tests/core/desktop/portalMain.test.ts`, `backend/tests/fixtures/fakePortal.py`

**Interfaces:**
- Consumes: `PORTAL_LIB` from Task 2.
- Produces: `PORTAL_SCRIPT: string` and this protocol, one JSON object per line:
  - First line in: `{"token": string | null}`. First line out: `{"ready": true}`. Neither opens a dialog.
  - `{"id", "op": "open"}` starts the portal session. Replies `{"id", "ok": true}`, preceded by `{"token": string}` when a new token arrived, or `{"id", "ok": false, "code": "permission_denied" | "permission_timeout"}`.
  - `{"id", "op": "close"}` ends the session and keeps the process.
  - Every `PointerCommand` of `hostPointer.ts`, plus `"last": number | null`, the window this agent clicked or focused last. A successful reply carries the new `"last"`.
  - `{"closed": true}` when GNOME ends the session.
  - Codes: those of X11, plus `not_shared`, `locked` and `outside_shared_screen`.

- [ ] **Step 1: Write the fake portal and the failing tests**

`fakePortal.py` runs on a private bus from `dbus-run-session`. It owns the portal, `org.cua.WinRects`, `org.gnome.ScreenSaver`, and logs each `Notify*` call as a JSON line. Its behaviour comes from a JSON argument: windows, focus changes after N keys, refusal, session close after N calls, locked. GNOME settings come from `GSETTINGS_BACKEND=keyfile` in a temporary `XDG_CONFIG_HOME`; the fake moves `mru-sources` when it sees Super+Space.

```ts
it('clicks at stream coordinates and lets go', async () => {
  expect(await run([{ op: 'click', x: 100, y: 50, window: 7 }])).toEqual({
    replies: [{ ok: true, last: 7 }],
    input: [['motion', 100, 50], ['button', 272, 1], ['button', 272, 0]]
  })
})
it('maps middle and right, double click and modifiers', ...)  // 274, 273; count 2 = two pairs; ctrl held around the clicks
it('stops typing on the first character after the focus moved', ...) // focus leaves after 3 keys: 3 characters sent, code 'focus_lost'
it('types nothing without a target window', ...)                    // last null: code 'no_target', input []
it('types nothing when a character is in no layout', ...)           // 'ok 🙂': code 'untypable', input []
it('switches layout for a shortcut and switches back', ...)         // ctrl+s with Arabic active: Super+Space, ctrl s, Super+Space
it('switches back after focus was lost in the second layout', ...)
it('releases what is held when the session ends in mid-drag', ...)  // then {"closed": true}, next command 'not_shared'
it('refuses input while the screen is locked', ...)                 // code 'locked', input []
it('refuses a point outside the shared monitor', ...)               // stream 1920x1080 at (0,0), x 2000: 'outside_shared_screen'
it('reports a refusal and never prints the token anywhere but its own line', ...)
```

Write each `...` test in the shape of the first: the commands in, and the exact `replies` and `input` stated in its comment.

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run zumi-bot-server/backend/tests/core/desktop/portalMain.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `PORTAL_MAIN`**

- D-Bus order: `CreateSession`; `SelectDevices` with `types` 3, `persist_mode` 2 and the token; ScreenCast `SelectSources` with `types` 1 and `cursor_mode` 1; `Start`. Subscribe to each `Response` before its call. Do not pass `persist_mode` to `SelectSources`.
- A point maps to `(x - stream.position.x, y - stream.position.y)` for the stream that contains it.
- Before each action, ask `org.gnome.ScreenSaver.GetActive`.
- `type` and `key`: find `last` in `GetRects`; when it is not focused call `Activate(last)` once and wait up to 300 ms, else `focus_lost`. Then read `GetRects` before every character. A letter takes 8 ms.
- Layout switch: read the shortcut from `org.gnome.desktop.wm.keybindings switch-input-source`. Press it, then wait up to 500 ms for `mru-sources[0]` to change; repeat at most once per layout. If the wanted layout does not come, return `untypable`. Restore the first layout in `finally`, only while the agent's window still has focus.
- `scroll` uses `NotifyPointerAxisDiscrete`. `drag` moves over 450 ms, as on X11. `glideMs` waits after the move, as on X11.
- Keep a set of held keys and buttons; release them in `finally`, on SIGTERM and at the end of stdin.

- [ ] **Step 4: Run it again.** Expected: PASS, and the file takes under a minute.

---

### Task 4: Shared hands, permission and the adapter

**Files:**
- Create: `backend/src/core/desktop/portalHands.ts`
- Modify: `hostDesktop.ts`, `types.ts`, `desktopManager.ts:566-595`, `desktopTools.ts` (`ERROR_TEXT`), `desktopApplication.ts`, `backend/src/core/backup/backupScope.ts`
- Test: `backend/tests/core/desktop/portalHands.test.ts`, `desktopManager.test.ts`, `hostDesktop.test.ts`, and the existing backup scope test

**Interfaces:**
- Consumes: `PORTAL_SCRIPT` and its protocol (Task 3), `readHostSession` (Task 1).
- Produces:
  - `interface Hands { prepare(signal: AbortSignal): Promise<PointerReply>; request(c: PointerCommand, signal: AbortSignal): Promise<PointerReply>; onExit(cb: () => void): void; close(): Promise<void> }`. `HostPointer` gets a `prepare` that resolves `{ ok: true }`.
  - `createPortalHands(o: { file: string; spawn?: typeof spawn; idleMs?: number }): { forAgent(python: string, env: NodeJS.ProcessEnv): Hands; close(): Promise<void> }`
  - `DesktopInstance.prepareInput?(signal: AbortSignal): Promise<CuaResult>`

- [ ] **Step 1: Write the failing tests**

```ts
it('opens one session for two agents and keeps their last windows apart', ...)
  // A clicks window 7, B clicks window 8, A types: the type command carries last 7; one 'open' in total
it('stores each new token with mode 0600 and sends it on the next start', ...)
it('asks again without a token when the file is broken', ...)
it('closes the session after idleMs without input and reopens on the next action', ...) // default idleMs 120000
it('does not ask twice in one turn after a refusal', ...)  // second prepare in the same turn: permission_denied, no 'open'
```

In `desktopManager.test.ts`, with fake timers: a `click` whose `prepareInput` takes 60 s succeeds although `commandMs` is 30 s; a `screenshot` never calls `prepareInput`; a refusal returns `{ ok: false, code: 'permission_denied' }` and sends no pointer call. In `hostDesktop.test.ts`: on `gnome-wayland` the cua child gets `CUA_DRIVER_RS_ENABLE_WAYLAND=1` and `WAYLAND_DISPLAY`; on `x11` it gets neither. In `desktopProcess.test.ts`: the private desktop's cua never gets either. In the backup test: `host-desktops/portal.json` is excluded.

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run zumi-bot-server/backend/tests/core/desktop zumi-bot-server/backend/tests/core/backup`
Expected: FAIL on the new cases only.

- [ ] **Step 3: Implement**

- The manager calls `prepareInput` after `lock.take` and before `execute`, only for ops in `CURSOR_ACTION`, with its own limit `PERMISSION_WAIT_MS = 120_000`. The bridge already sends progress every 30 s.
- A refusal is remembered per profile and turn, and forgotten at the turn's end.
- Write the token to a temporary file with mode 0600, then rename it.
- New `ERROR_TEXT`:
  - `permission_denied`: `The user did not allow control of their screen; do not ask again in this turn`
  - `permission_timeout`: `The user has not answered GNOME's permission dialog; ask them in chat, then try again`
  - `not_shared`: `The user stopped sharing their screen; take a new screenshot before trying again`
  - `locked`: `The screen is locked; ask the user to unlock it`
  - `outside_shared_screen`: `That point is on a monitor the user did not share`
- Looking is refused while locked too: check `org.gnome.ScreenSaver` before `get_desktop_state`.
- Add `host-desktops` to `KEPT_HERE`.

- [ ] **Step 4: Run them again, and the typecheck.** Expected: PASS.

---

### Task 5: The same cursor on Wayland

**Files:**
- Create: `zumi-bot-desktop/src/main/boot.ts`, `cursorProcess.ts`, `cursorHost.ts`
- Modify: `zumi-bot-desktop/electron.vite.config.ts` (input `index: 'src/main/boot.ts'`), `zumi-bot-desktop/src/main/index.ts:176`
- Test: `zumi-bot-desktop/tests/cursorHost.test.ts`

**Interfaces:**
- Consumes: `createAgentCursors({ onStop }): { show, closeView, closeAll }`, unchanged.
- Produces: `createCursorHost(o: { onStop(viewId: string, chatId: string): void; env: NodeJS.ProcessEnv; platform: NodeJS.Platform; spawn?: typeof spawn; userData: string })` with the same three methods.
- Lines to the child: `{"show": {"viewId", "cursor"}}`, `{"closeView": string}`, `{"closeAll": true}`. Lines back: `{"ready": true}`, `{"stop": {"viewId", "chatId"}}`.

- [ ] **Step 1: Write the failing tests**

```ts
it('draws in this process on X11', ...)            // no spawn; createAgentCursors gets the event
it('starts one child on the first event on Wayland', ...)
  // args: ['--zumibot-cursor', '--ozone-platform=x11', '--user-data-dir=<userData>/cursor'] (plus the app path when not packaged)
  // child env has DISPLAY and no WAYLAND_DISPLAY
it('sends events that came before ready, in order', ...)
it('passes Stop back with its view and chat', ...)
it('draws nothing and never throws without DISPLAY, or after the child died twice', ...)
it('ignores a line that is not valid', ...)
```

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run --project zumibot -t cursor`
Expected: FAIL, `cursorHost` not found.

- [ ] **Step 3: Implement**

- `boot.ts` holds only this choice: with `--zumibot-cursor` in argv load `./cursorProcess`, else `./index`. It must run before `requestSingleInstanceLock`, or the child would quit or raise the main window.
- `cursorProcess.ts` validates each cursor with `parseDesktopCursor`, opens no other window, tray or socket, keeps running with no windows, and quits when stdin ends.
- The parent ends the child 60 s after the last cursor closed, and at quit. One restart after a crash, then no cursor until the app restarts.

- [ ] **Step 4: Run the desktop tests, typecheck and a build**

Run: `npx vitest run --project zumibot`, `npm run typecheck`, `npm run build`
Expected: PASS. Start the built app once and check that its window, tray and single-instance behaviour are unchanged.

---

### Task 6: Setup line in Agent Studio

**Files:**
- Modify: `shared/src/desktop.ts` (`DesktopStatus`, `boundDesktopStatus`), `backend/src/wiring/desktops.ts`, `zumi-bot-server/frontend/src/components/AgentDesktop.tsx`
- Create: `zumi-bot-server/frontend/src/state/myComputer.ts`
- Test: `zumi-bot-server/frontend/tests/state/myComputer.test.ts`, the shared desktop test

**Interfaces:**
- Produces: `DesktopStatus.myComputer?: { missing: string[] }`, and `myComputerLine(m: { missing: string[] } | undefined): { text: string; command: string | null; warning: string | null } | null`

- [ ] **Step 1: Write the failing tests**

```ts
expect(myComputerLine(undefined)).toBeNull()
expect(myComputerLine({ missing: [] })!.text).toBe('My computer: ready')
expect(myComputerLine({ missing: ['cua-driver'] })!.text).toBe('My computer: unavailable (missing: cua-driver)')
expect(myComputerLine({ missing: ['the GNOME helper extension'] })).toEqual({
  text: 'My computer: needs the GNOME helper extension. Run this, then sign out and in once.',
  command: '~/.cua-driver/packages/current/wayland-helper/install.sh',
  warning: 'This extension lets any program running as you take screenshots and switch windows without asking.'
})
```

`boundDesktopStatus` keeps at most 10 names of 64 characters each. A server not in Local mode sends no `myComputer`.

- [ ] **Step 2: Run and see them fail.** Run: `npx vitest run -t "myComputer"`
- [ ] **Step 3: Implement.** The line sits under the existing one, with the warning above the command and a copy button.
- [ ] **Step 4: Run them again, and the typecheck.** Expected: PASS.

---

### Task 7: Docs and the hand test

**Files:**
- Modify: `docs/architecture/my-computer.md` (max 16 KB), `docs/architecture/desktop-shell.md`, `docs/architecture/data.md`, `zumi-bot-docs/src/content/docs/computer/my-computer.md`, `CHANGELOG.md` (the existing draft block)

- [ ] **Step 1: Write the docs.** The user docs state the setup, the security warning, that the real pointer moves, stays and remains visible, the supported GNOME versions, and that emoji and characters in none of the user's layouts cannot be typed.
- [ ] **Step 2: Run everything**

Run in parallel: `npm test`, `npm run typecheck`, `npm run lint`
Expected: PASS.

- [ ] **Step 3: Hand test on GNOME 46 Wayland, in the real app, with the user**
  - The first click opens one dialog; the next app start opens none; after a reboot, none.
  - Right click, double click, drag, scroll, Ctrl+click and Ctrl+S, the last also with Arabic active.
  - A real mouse click on another window stops the typing.
  - Ending the share from the top bar stops the action.
  - The cursor looks as on X11, glides, shows the name, and Stop stops the chat.
  - With display scaling at 125%, clicks and the cursor meet. If not, refuse scales other than 100% with a clear reason.
- [ ] **Step 4: Hand test once on Xorg.** Nothing changed.
