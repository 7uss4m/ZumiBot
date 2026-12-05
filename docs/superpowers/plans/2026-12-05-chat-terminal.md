# Terminal per chat and room — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each chat and room gets server-owned terminal tabs (a real PTY in the chat's `cwd`/worktree) shown in the side panel, that survive leaving the chat, reloads and dropped sockets.

**Architecture:** `node-pty` spawns the shell; each terminal's output also feeds a server-side `@xterm/headless` screen, serialized on attach so full-screen programs come back exactly. Control and output travel over the existing `/ws` hub: connection-aware handlers attach a socket, `hub.sendTo` delivers output only to watchers. The frontend draws each tab with `@xterm/xterm` in a new `'terminal'` side panel view.

**Tech Stack:** TypeScript, Node 22, `node-pty` 1.1.0 (N-API), `@xterm/headless` + `@xterm/addon-serialize` (server), `@xterm/xterm` + `@xterm/addon-fit` + `@xterm/addon-web-links` (frontend), React 19, vitest.

**Spec:** `docs/superpowers/specs/2026-12-05-chat-terminal-design.md`

## Global Constraints

- No commits unless the user asks (user's global rule). Each task ends at a checkpoint: tests green, changes left in the working tree.
- Dependencies pinned to exact versions; every workspace shares one version (CLAUDE.md).
- Terminal input and output never reach logs, error messages, the chat store, sync, backups or a broadcast push. Memory only.
- The client never names a folder: `cwd` always comes from the chat's meta.
- Never `--dangerously-skip-permissions` / `bypassPermissions`; the shell gets no vault keys and none of the per-turn ZumiBot capability env (same rule as background processes).
- Caps (constants in `shared/src/terminals.ts`): 6 running tabs per chat, idle end after 12 h with no typing **and** no watcher, ended tabs dropped 24 h after ending, headless scrollback about 5 000 lines.
- A machine where `node-pty` can't load runs as before with terminals reported unavailable.
- Each area's doc is updated in the same change; new area gets `docs/architecture/terminals.md`, an index line in `CLAUDE.md` (file must stay under 16 KB, `shared/tests/repoDocs.test.ts`), and a folder pointer `CLAUDE.md`.
- Frontend logic lives in `src/state/` / `src/net/` (tested, `node` env); components stay thin.

## Review Focus

1. **A flood of output** (`cat` a large file, `yes`): the server must batch, cap per-socket buffering, and not grow memory without bound; the shell stays responsive to Ctrl-C. → test in Task 3 (`output to a slow watcher is dropped and the watcher is told to reattach`).
2. **Two browsers on one terminal, one closes**: the other keeps getting output; idle clock starts only when the last watcher leaves. → test in Task 3 (`idle counts only unwatched time`).
3. **Archive while a shell runs inside the worktree**: shells end before `releaseInBackground`, so the release doesn't meet a busy folder. → test in Task 5 (`archive ends terminals before the worktree release`).
4. **Socket drops mid-`vim`, client reconnects**: reattach draws the serialized snapshot (alternate screen intact), not a half frame. → test in Task 2 (`snapshot restores the alternate screen`) and Task 6 (`reconnect re-attaches every visible tab`).
5. **Input with control bytes / huge paste**: input is passed through byte-exact (Ctrl-C = `\x03`) but a single call over the cap is refused with a TypeError, never echoed in the error. → test in Task 1 (`terminalInput accepts control bytes and refuses oversize`).

---

### Task 0: Spike — `node-pty` loads everywhere it must ship

The rest of the plan depends on this. Report findings to the user before Task 2 if any target can't get a working binary.

**Files:**
- Modify: `zumi-bot-server/backend/package.json` (add `node-pty` `1.1.0`, `@xterm/headless`, `@xterm/addon-serialize`, exact versions)
- Modify: `zumi-bot-server/backend/vite.config.ts` (`external` + `ssr.external` add `'node-pty'`; `ship()` copies `node-pty` into `dist/node_modules/node-pty` like `playwright-core`, only the runtime files: `package.json`, `lib/`, the built `.node` and on macOS `spawn-helper`)
- Modify: `zumi-bot-desktop/electron-builder.yml` (a `from: ../zumi-bot-server/backend/dist/node_modules/node-pty` entry beside `playwright-core`'s; `asarUnpack` not needed since it lives under `server/`)
- Modify: `Dockerfile` (build stage gets `python3 make g++` if `node-pty` builds from source on Linux)
- Create: `zumi-bot-server/e2e/terminalProbe.mjs`; root `package.json` script `"probe:terminal": "npm run build:server && node zumi-bot-server/e2e/terminalProbe.mjs"`

- [ ] **Step 1:** `npm install node-pty@1.1.0 -w @zumibot/backend --save-exact` and the two `@xterm` server packages; note whether the install compiled (node-gyp) or used a prebuild on this Linux box.
- [ ] **Step 2: Write `terminalProbe.mjs`.** It imports `node-pty` from `zumi-bot-server/backend/dist/node_modules/node-pty`, spawns `bash -lc 'tput cols; printf ok'` at 97×30, then `resize(120, 40)` and a second `tput cols`. Exit 0 only when output contains `97`, `ok`, and `120`. It runs itself twice: once with `process.execPath` (Node) and once with the desktop's Electron binary (`zumi-bot-desktop/node_modules/.bin/electron`) under `ELECTRON_RUN_AS_NODE=1`.
- [ ] **Step 3:** Run `npm run probe:terminal`. Expected: `node: ok`, `electron: ok`.
- [ ] **Step 4:** Check the other targets and write the answers into the spec's Builder's notes: Docker (`docker build` reaches the probe inside the image), the Mac server (`release.yml`: is `dist` built per platform, or one Linux `dist` shipped everywhere? if one, the Mac needs its own `.node` — record how), WSL (same Linux binary), downloaded server bundle (`serverPick.ts`).
- [ ] **Step 5: Checkpoint.** `npm run build:server` and `npm test` pass; `dist/node_modules/node-pty` exists. Tell the user what each target needs.

---

### Task 1: Shared types and pure rules

**Files:**
- Create: `zumi-bot-server/shared/src/terminals.ts`
- Test: `zumi-bot-server/shared/tests/terminals.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type TerminalState = 'running' | 'ended'
  export type TerminalEndedBy = 'user' | 'exit' | 'archive' | 'remove' | 'idle' | 'shutdown' | 'off'
  export interface TerminalInfo {
    id: string; chatId: string; title: string; cwd: string
    startedAt: number; endedAt: number | null
    state: TerminalState; exitCode: number | null; endedBy: TerminalEndedBy | null
    cols: number; rows: number
  }
  export interface TerminalAttach { info: TerminalInfo; snapshot: string }
  export interface TerminalsAvailability { available: boolean; enabled: boolean; reason: string | null }
  export const TERMINAL_MAX_RUNNING = 6
  export const TERMINAL_IDLE_MS = 12 * 60 * 60 * 1000
  export const TERMINAL_ENDED_KEEP_MS = 24 * 60 * 60 * 1000
  export const TERMINAL_SCROLLBACK = 5000
  export const TERMINAL_INPUT_MAX = 64 * 1024        // chars per terminal:input call
  export const TERMINAL_COLS = { min: 2, max: 500 }, TERMINAL_ROWS = { min: 1, max: 300 }
  export function isTerminalId(v: unknown): v is string   // /^t_[0-9a-f]{10}$/
  export function terminalSize(cols: unknown, rows: unknown): { cols: number; rows: number } // TypeError outside the bounds or non-integer
  export function terminalInput(v: unknown): string     // TypeError 'input must be a string' / 'input too long'; never quotes the value
  export function terminalTitle(raw: string, index: number): string // strips control chars, trims to 40, falls back to `shell ${index}`
  export function sortTerminals(list: TerminalInfo[]): TerminalInfo[] // by startedAt ascending (tab order)
  ```

- [ ] **Step 1: Write failing tests** in `terminals.test.ts`:
  - `isTerminalId` true for `t_0123456789`, false for `t_123`, `p_0123456789`, `42`.
  - `terminalSize(80, 24)` → `{cols:80, rows:24}`; `terminalSize(1, 24)`, `terminalSize(80.5, 24)`, `terminalSize('80', 24)` throw `TypeError`.
  - `terminalInput accepts control bytes and refuses oversize`: `terminalInput('\x03\x1b[A')` returns it unchanged; `'x'.repeat(TERMINAL_INPUT_MAX + 1)` throws with message `input too long` (assert message does not contain `xxx`).
  - `terminalTitle('\x1b]0;vim\x07', 1)` → `vim`; `terminalTitle('', 2)` → `shell 2`; a 60-char title → 40 chars.
- [ ] **Step 2:** `npx vitest run zumi-bot-server/shared/tests/terminals.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Implement in `shared/src/terminals.ts` (no `node:` imports; the frontend imports it).
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5: Checkpoint.**

---

### Task 2: Headless screen per terminal

**Files:**
- Create: `zumi-bot-server/backend/src/core/terminals/terminalScreen.ts`
- Test: `zumi-bot-server/backend/tests/core/terminals/terminalScreen.test.ts`

**Interfaces:**
- Consumes: `TERMINAL_SCROLLBACK` (Task 1)
- Produces:
  ```ts
  export interface TerminalScreen {
    write(data: string): void
    resize(cols: number, rows: number): void
    snapshot(): Promise<string>   // waits for pending writes, then SerializeAddon.serialize()
    dispose(): void
  }
  export function createTerminalScreen(cols: number, rows: number): TerminalScreen
  ```

- [ ] **Step 1: Write failing tests:**
  - `snapshot contains written text`: write `hello\r\n`, snapshot includes `hello`.
  - `snapshot restores the alternate screen`: write `\x1b[?1049h` then `VIMTEXT`; feed the snapshot into a fresh `createTerminalScreen` and check its active buffer type is `alternate` and contains `VIMTEXT` (expose a test-only `bufferType()` or read through the headless `Terminal` via a second factory export `createTerminalScreenForTest`).
  - `scrollback is capped`: write 6 000 numbered lines; snapshot does not contain `line 1\r` but contains `line 6000`.
- [ ] **Step 2:** `npx vitest run zumi-bot-server/backend/tests/core/terminals/terminalScreen.test.ts` → FAIL.
- [ ] **Step 3:** Implement with `@xterm/headless` `Terminal({ cols, rows, scrollback: TERMINAL_SCROLLBACK, allowProposedApi: true })` and `SerializeAddon`. `write` passes a callback-less write; `snapshot` uses `terminal.write('', resolve)` to flush first.
- [ ] **Step 4:** → PASS.
- [ ] **Step 5: Checkpoint.**

---

### Task 3: `TerminalService`

**Files:**
- Create: `zumi-bot-server/backend/src/core/terminals/terminalService.ts`
- Create: `zumi-bot-server/backend/src/core/terminals/ptyLoader.ts` (lazy `import('node-pty')`, returns `{ spawn } | { error: string }`, cached)
- Test: `zumi-bot-server/backend/tests/core/terminals/terminalService.test.ts` (fake pty: an object with `onData`, `onExit`, `write`, `resize`, `kill`, `pid`, recording calls)

**Interfaces:**
- Consumes: Task 1 types/constants, `createTerminalScreen` (Task 2)
- Produces:
  ```ts
  export interface PtyLike {
    onData(cb: (d: string) => void): void; onExit(cb: (e: { exitCode: number; signal?: number }) => void): void
    write(d: string): void; resize(c: number, r: number): void; kill(sig?: string): void
  }
  export type PtySpawn = (file: string, args: string[], o: { cwd: string; env: NodeJS.ProcessEnv; cols: number; rows: number; name: string }) => PtyLike
  export interface TerminalChat { cwd: string; archived: boolean; refused: string | null } // refused: 'workflow' | 'zumi-bot' reason text, else null
  export interface TerminalServiceDeps {
    spawn: () => Promise<PtySpawn | { error: string }>
    chat(chatId: string): Promise<TerminalChat | null>
    prepare(chatId: string): Promise<void>      // unarchive if archived, then WorktreeService.ensureChat(id) (no forTurn)
    env(): Promise<NodeJS.ProcessEnv>          // runEnv env minus vault/capability keys
    shell(): { file: string; args: string[] }  // $SHELL || /bin/bash, ['-l']
    send(connId: string, event: string, payload: unknown): boolean   // hub.sendTo
    changed(chatId: string, info: TerminalInfo): void                 // broadcast terminal:changed
    enabled(): boolean
    now(): number
    newId(): string
  }
  export class TerminalService {
    constructor(d: TerminalServiceDeps)
    availability(): Promise<TerminalsAvailability>
    list(chatId: string): TerminalInfo[]
    open(connId: string, chatId: string, cols: number, rows: number): Promise<TerminalAttach>
    attach(connId: string, id: string): Promise<TerminalAttach>
    detach(connId: string, id: string): void
    dropConnection(connId: string): void
    input(id: string, data: string): void
    resize(id: string, cols: number, rows: number): void
    close(id: string): void                    // running: kill (SIGHUP, SIGKILL after 2 s), endedBy 'user', then forget; ended: forget
    endChat(chatId: string, by: 'archive' | 'remove'): number   // ends running, forgets ended; returns how many were running
    endAll(by: 'shutdown' | 'off'): number
    sweep(): void                              // idle end + ended-record expiry; called every minute by wiring
    runningCount(): number
    runningByChat(): Record<string, number>
  }
  ```
  Events sent: `terminal:output` `{ id, data }` (to watchers), `terminal:reattach` `{ id }` (to a watcher whose socket backed up), `terminal:changed` via `changed()`.

- [ ] **Step 1: Write failing tests** (fake clock via `now`, fake `send` recording `(connId, event, payload)`):
  - `open spawns the login shell in the chat cwd`: spawn called with `cwd` from `chat()`, `args ['-l']`, `name 'xterm-256color'`, given size; `prepare` awaited before spawn; returned `info.state === 'running'`.
  - `open refuses`: when `enabled()` false (`Terminals are turned off`), when spawn loader returns `{error}` (`Terminals are unavailable on this server`), when `chat()` is null (`Chat not found`), when `refused` is set (its text), when 6 are running (`At most 6 terminals per chat`). Ended ones don't count toward 6.
  - `output goes only to watchers, batched`: two conns attach to one id, a third doesn't; pty emits `a`,`b` within the batch window; each watcher gets one `terminal:output` with `ab`; third gets nothing.
  - `output to a slow watcher is dropped and the watcher is told to reattach`: `send` returns false for conn A → A removed from watchers and (once it's back) gets `terminal:reattach`; other watchers unaffected. Pending bytes per watcher are capped at 1 MiB; over it, the same reattach path.
  - `attach returns the screen snapshot`: after output `hi`, `attach` → `snapshot` contains `hi`.
  - `dropConnection removes the conn from every watch set`.
  - `idle counts only unwatched time`: running terminal with a watcher, no input for 13 h, `sweep()` → still running. Watcher detaches at T, input none, `sweep()` at T+11 h → running; at T+12 h+1 → ended with `endedBy 'idle'`. Output during that time doesn't reset it; `input()` does.
  - `ended records expire after 24 h`: pty exits → state `ended`, `endedBy 'exit'`, `exitCode`; listed; after 24 h `sweep()` drops it.
  - `endChat ends running and forgets ended`: returns count; pty `kill` called; list empty afterward.
  - `input and resize`: `input` writes through byte-exact; `resize` calls pty and screen resize and stores size; both on an unknown or ended id throw `Terminal not found`.
  - `nothing is logged`: spy on `console.log/error/warn` across a session with output `SECRET`; no call contains `SECRET`.
- [ ] **Step 2:** `npx vitest run zumi-bot-server/backend/tests/core/terminals/terminalService.test.ts` → FAIL.
- [ ] **Step 3:** Implement. Batching: per terminal, collect output for 8 ms (`setTimeout`) then send per watcher; title from the screen's `onTitleChange` through `terminalTitle`, which fires `changed()`.
- [ ] **Step 4:** → PASS.
- [ ] **Step 5: Checkpoint.**

---

### Task 4: Per-machine switch

**Files:**
- Create: `zumi-bot-server/backend/src/core/terminals/terminalSwitch.ts`
- Modify: `zumi-bot-server/deploy/sync.mjs` (`'/terminals.json'` in `PULL_EXCLUDES`, beside `'/protocol-launch.json'`, with a comment: per-machine switch)
- Test: `zumi-bot-server/backend/tests/core/terminals/terminalSwitch.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export class TerminalSwitch {
    constructor(file: string)          // <dataDir>/terminals.json, { "enabled": boolean }, 0600
    load(): Promise<void>              // missing or unreadable file → enabled true
    enabled(): boolean
    set(on: boolean): Promise<void>    // atomic write (tmp + rename)
  }
  ```

- [ ] **Step 1: Failing tests:** default true with no file; `set(false)` then a new instance `load()` → false; a garbage file → true; file mode `0o600`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Add `'/terminals.json'` to `PULL_EXCLUDES` in `sync.mjs` (`LOCAL_ONLY_EXCLUDES` holds folders only); if a sync test lists the excludes, extend it.
- [ ] **Step 6: Checkpoint.**

---

### Task 5: RPC, wiring and lifecycle hooks

**Files:**
- Create: `zumi-bot-server/backend/src/rpc/handlers/terminalHandlers.ts`
- Create: `zumi-bot-server/backend/src/wiring/terminals.ts`
- Modify: `zumi-bot-server/backend/src/app.ts` (call `wireTerminals` after `wireWorktrees`; merge conn handlers and disconnect at `createHub` ~line 1071; control `terminals: () => terminals.runningCount()` beside `processes` ~line 1238; stop sequence calls `terminals.endAll('shutdown')`)
- Modify: `zumi-bot-server/backend/src/rpc/handlers/context.ts` (`endProcesses` → also `d.terminals?.endChat(id, 'archive')`, before `releaseInBackground`)
- Modify: `zumi-bot-server/backend/src/rpc/handlers/deps.ts` (`terminals?: Pick<TerminalService, 'availability' | 'list' | 'endChat'>`, `terminalSwitch?`)
- Modify: `zumi-bot-server/backend/src/wiring/processes.ts` (the `chats.setRemovedListener` callback also calls `terminals.endChat(id, 'remove')` — pass it in as a late need, since terminals are wired after)
- Modify: `zumi-bot-server/shared/src/types.ts` (`ZumiBotApi.terminals`, below)
- Test: `zumi-bot-server/backend/tests/http/terminals.test.ts` (uses `tests/http/helpers.ts`, fake pty spawn injected through the wiring's test seam)

**Interfaces:**
- Consumes: `TerminalService` (Task 3), `TerminalSwitch` (Task 4), `WorktreeService.ensureChat`, `archivePatch(cur, false, now)` from `@zumibot/shared/archive`, `hub.sendTo`.
- Produces RPC (conn handlers unless noted; args checked with `rpc/args.ts` + Task 1 validators):
  - `terminal:list(chatId)` → `TerminalInfo[]` (plain handler)
  - `terminal:open(chatId, cols, rows)` → `TerminalAttach`
  - `terminal:attach(id)` → `TerminalAttach`; `terminal:detach(id)` → `void`
  - `terminal:input(id, data)`, `terminal:resize(id, cols, rows)`, `terminal:close(id)` → `void`
  - `terminal:availability()` → `TerminalsAvailability`; `terminal:setEnabled(on)` → `TerminalsAvailability` (off: `endAll('off')`)
  - `terminal:counts()` → `Record<string, number>` (running by chat; sidebar mark)
  - Events: `terminal:output {id,data}`, `terminal:reattach {id}` (per-conn), `terminal:changed {chatId, info}` (broadcast, never output).
- `ZumiBotApi.terminals`:
  ```ts
  terminals: {
    availability(): Promise<TerminalsAvailability>
    setEnabled(on: boolean): Promise<TerminalsAvailability>
    list(chatId: string): Promise<TerminalInfo[]>
    counts(): Promise<Record<string, number>>
    open(chatId: string, cols: number, rows: number): Promise<TerminalAttach>
    attach(id: string): Promise<TerminalAttach>
    detach(id: string): Promise<void>
    input(id: string, data: string): Promise<void>
    resize(id: string, cols: number, rows: number): Promise<void>
    close(id: string): Promise<void>
    onOutput(cb: (p: { id: string; data: string }) => void): () => void
    onReattach(cb: (p: { id: string }) => void): () => void
    onChanged(cb: (p: { chatId: string; info: TerminalInfo }) => void): () => void
  }
  ```
- `wiring/terminals.ts`: `wireTerminals(ctx: Pick<WiringContext,'dataDir'|'broadcast'|'undo'>, needs: { chats: ChatStore; worktrees: Pick<WorktreeService,'ensureChat'>; runEnv: RunEnv; push: (e) => void; hub: () => Pick<Hub,'sendTo'> })` → `{ terminals, terminalSwitch, terminalConnHandlers }`. `chat()` maps meta: `refused` = `'No terminal in a workflow chat'` when `meta.workflow`, `'No terminal in Zumi Bot's chat'` when the agent is `ZUMI_BOT_NAME`. `prepare()` unarchives through `chats.patchInPlace(id, cur => archivePatch(cur, false, now))` + `push` meta when archived, then `ensureChat(id)`. `env()` strips the vault and `ZUMIBOT_*` capability keys (reuse the process service's env filter if it exports one; otherwise export it from there rather than copying). A `setInterval(sweep, 60_000).unref()` cleared in `undo`.

- [ ] **Step 1: Failing HTTP tests:**
  - `open then output reaches only the opening socket`: two WS clients; A opens; fake pty emits `hi`; A gets `terminal:output`; B gets `terminal:changed` but no output.
  - `archive ends terminals before the worktree release`: open a terminal in a worktree chat, `chats:archive(id,true)`; fake pty `kill` recorded before the release spy runs; list is empty.
  - `delete ends terminals`: `chats:remove` → pty killed.
  - `open on an archived chat unarchives it`: meta pushed with `unarchivedAt`, terminal running.
  - `setEnabled(false) ends all and refuses open`.
  - `bad args are TypeErrors`: `terminal:resize(id, 0, 0)`, `terminal:input('nope', 'x')`.
  - `disconnect drops the watcher`: A closes socket; service `dropConnection` called (fake pty output after that is not sent anywhere, no throw).
- [ ] **Step 2:** `npx vitest run zumi-bot-server/backend/tests/http/terminals.test.ts` → FAIL.
- [ ] **Step 3:** Implement the handler file, wiring, `app.ts` merges (`connHandlers: { ...notifyHandlers, ...terminalConnHandlers }`, `onDisconnect: id => { presence.drop(id); terminals.dropConnection(id) }`), the `context.ts` and `processes.ts` hooks, and the `types.ts` contract.
- [ ] **Step 4:** → PASS. Then `npm run typecheck` and `npm test` → all pass.
- [ ] **Step 5:** Update/restart warnings: wherever the control `processes` count is read to warn ("N processes will stop"), add terminals the same way (grep `processes: () =>` consumers in `core/update/` and `deploy/`).
- [ ] **Step 6: Checkpoint.**

---

### Task 6: Frontend API mapping and pure tab state

**Files:**
- Modify: `zumi-bot-server/frontend/src/net/api.ts` (the `terminals` block, mirroring `processes` at ~line 441)
- Create: `zumi-bot-server/frontend/src/state/terminals.ts`
- Test: `zumi-bot-server/frontend/tests/terminals.test.ts`
- Modify: `zumi-bot-server/frontend/package.json` (`@xterm/xterm`, `@xterm/addon-fit`, `@xterm/addon-web-links`, exact)

**Interfaces:**
- Consumes: `ZumiBotApi.terminals` (Task 5), Task 1 types.
- Produces:
  ```ts
  export interface TerminalTabs { chatId: string; tabs: TerminalInfo[]; activeId: string | null }
  export function tabsFromList(chatId: string, list: TerminalInfo[], prevActive: string | null): TerminalTabs
  export function tabsAfterChanged(t: TerminalTabs, info: TerminalInfo): TerminalTabs  // upsert, keep order; ignores other chats
  export function tabsAfterClose(t: TerminalTabs, id: string): TerminalTabs            // active moves to the right neighbour, else left
  export function shouldAutoOpen(t: TerminalTabs, loaded: boolean): boolean            // panel opened, list loaded, no tabs
  export function reattachIds(t: TerminalTabs, mounted: ReadonlySet<string>): string[] // running or ended tabs mounted in the panel
  export function terminalBadge(counts: Record<string, number>, chatId: string): boolean
  ```

- [ ] **Step 1: Failing tests:** each function — order by `startedAt`; `tabsAfterChanged` for an unknown id appends, for another chat is a no-op; `tabsAfterClose` neighbour rule incl. last tab → null; `shouldAutoOpen` false before load and when tabs exist; `reconnect re-attaches every visible tab` (`reattachIds` returns all mounted ids in tab order); `terminalBadge` true only for count > 0.
- [ ] **Step 2:** `npx vitest run --project frontend zumi-bot-server/frontend/tests/terminals.test.ts` → FAIL.
- [ ] **Step 3:** Implement `state/terminals.ts` and the `api.ts` mapping (`call('terminal:…')`, `rpc.on('terminal:output'|'terminal:reattach'|'terminal:changed')`).
- [ ] **Step 4:** → PASS; `npm run typecheck` → PASS.
- [ ] **Step 5: Checkpoint.**

---

### Task 7: Terminal panel UI, header button, sidebar mark, Settings

**Files:**
- Create: `zumi-bot-server/frontend/src/components/TerminalPanel.tsx`, `zumi-bot-server/frontend/src/useTerminals.ts` (availability, counts, `terminal:changed` subscription)
- Modify: `zumi-bot-server/frontend/src/state/sidePanel.ts` (`'terminal'` in `SideView` and `chatViews`; `toggleTerminal(shown, live)` like `toggleChanges`)
- Modify: `zumi-bot-server/frontend/tests/sidePanel.test.ts` (toggleTerminal cases)
- Modify: `zumi-bot-server/frontend/src/components/ChatView.tsx` (a `>_` button after `GitChip` ~line 437, hidden when `!availability.available || !availability.enabled`, pressed while the view shows)
- Modify: `zumi-bot-server/frontend/src/components/SidePanelMenu.tsx` (a Terminal entry)
- Modify: `zumi-bot-server/frontend/src/App.tsx` (render branch beside `shownSideView === 'processes'` ~line 3955)
- Modify: `zumi-bot-server/frontend/src/components/Sidebar.tsx` (small `>_` mark when `terminalBadge`)
- Modify: `zumi-bot-server/frontend/src/components/Settings.tsx` (switch with the spec's copy: "A full shell as the server's user, the same access agents have. Anyone who can sign in can use it."; hidden when unavailable, with the reason shown instead)

**Interfaces:**
- Consumes: Task 6 state and api; Task 5 events.
- `TerminalPanel` props: `{ chat: ChatMeta; connected: boolean; onBack(): void; onClose(): void }`. Keyed by chat id. Tab strip `[>_ title ●] … [+]` with `✕` per tab (● while running; ended tabs greyed with "ended (exit N)" / "ended: idle"). One `@xterm/xterm` `Terminal` per mounted tab with `FitAddon` + `WebLinksAddon`; a `ResizeObserver` calls `fit()` then `terminals.resize`. Attach: `terminal.reset()` then `write(snapshot)`, then live `onOutput` for that id. `onReattach` or a reconnect (`connected` false→true) → `attach` again with the same reset+write. `onData` → `terminals.input`. Unmount → `detach` for every mounted tab. Theme from the app's CSS variables (light/dark).

- [ ] **Step 1: Failing test** for `toggleTerminal` in `frontend/tests/sidePanel.test.ts` (opens `'terminal'`, second call returns the live view or null). Run → FAIL. Implement → PASS.
- [ ] **Step 2:** Build the components and wiring above.
- [ ] **Step 3: Verify in the browser preview** (dev server via `.claude/launch.json`, `npm run dev` per CLAUDE.md, or the server alone): open a chat in a worktree folder → `>_` → a tab opens with the prompt in the worktree path (`pwd`); run `vim`, type text, switch chats, come back → vim screen intact; reload the page → still intact; `+` adds a second tab; `✕` closes; open the same chat in a second browser tab → both show output; archive the chat → tabs end; Settings switch off → button gone, shells ended. Check `read_console_messages` for errors. Screenshot for the user.
- [ ] **Step 4:** `npm test`, `npm run typecheck`, `npm run lint` → pass.
- [ ] **Step 5: Checkpoint.**

---

### Task 8: Docs and e2e

**Files:**
- Create: `docs/architecture/terminals.md` (what, code map, RPC, lifecycle and caps, security line, honest limits: a full shell as the server's user)
- Create: `zumi-bot-server/backend/src/core/terminals/CLAUDE.md` (pointer to the doc, like other area folders)
- Modify: `CLAUDE.md` (one index line: `- [Terminals](docs/architecture/terminals.md): core/terminals/, shared/src/terminals.ts, TerminalPanel.tsx, useTerminals.ts, state/terminals.ts`)
- Modify: `docs/architecture/data.md` (`terminals.json`: the per-machine switch, not synced; terminal output is never written)
- Modify: `docs/architecture/deploy-and-sync.md` (`terminals.json` stays per machine)
- Modify: `docs/architecture/ui.md` (side panel views list gains Terminal)
- Modify: `docs/architecture/worktrees.md` (spawn-site audit: terminals go through `ensureChat`)
- Create: `zumi-bot-docs/src/content/docs/chatting/terminal.mdx` (user page: open, tabs, what survives, the switch)
- Create: `zumi-bot-server/e2e/terminal.e2e.mjs` and a root script `"e2e:terminal"` (built server, real `node-pty`: open, `printf`, resize + `tput cols`, reconnect and attach gets the snapshot, archive ends it)

- [ ] **Step 1:** Write the docs. Run `npx vitest run zumi-bot-server/shared/tests/repoDocs.test.ts` → PASS (CLAUDE.md under 16 KB, links resolve).
- [ ] **Step 2:** Write `terminal.e2e.mjs` following an existing `*.e2e.mjs` for server start/teardown. Run `npm run e2e:terminal` → PASS.
- [ ] **Step 3:** Full `npm test`, `npm run typecheck`, `npm run lint`, `npm run probe:terminal` → pass.
- [ ] **Step 4: Checkpoint.** Report to the user; they decide on commit.
