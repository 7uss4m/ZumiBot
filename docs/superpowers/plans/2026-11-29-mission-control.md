# Mission Control Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A full-screen grid (`/mission`, plus a pop-out window) of every running agent turn: latest line, current tool, live cost, pulsing when waiting, click opens the chat.

**Architecture:** Tiles are built in the browser from the pushes every tab already gets, by a pure module reusing `liveTurns` / `toolLabel`. One new server service, `TurnCosts`, keeps each chat-and-agent's current or last turn cost (live estimates replaced by exact costs) and pushes it as `chats:turnCost`. The pop-out is a page mode at `/mission/popout`, like the island; the desktop shell opens it as its own window.

**Tech Stack:** TypeScript, React 19, Vite, vitest (node env), Node backend (WebSocket RPC), Electron.

**Spec:** `docs/superpowers/specs/2026-11-29-mission-control-design.md` (read it first; this plan argues from it).

## Global Constraints

- Never commit. The user commits by hand: every task ends with "leave changes uncommitted", not a commit.
- `LINGER_MS = 30_000`. Turn cost push throttle: at most one push per chat-and-agent per `TURN_COST_THROTTLE_MS = 500`, latest value wins; a turn's end always pushes its final value at once.
- Tile key: `${chatId}\u0000${agent}`. Agent = a single chat's `agentName`; a room member's name (the server's `spec.author ?? spec.agentName`).
- Cost text: `—` while `usd` is 0 or absent, else `formatUsd` (`frontend/src/state/usageReport.ts`).
- End labels, exact copy: `Done`, `Stopped`, `Error`, `Paused`, `Paused at spend cap`, `Usage limit · resumes <time>`, `Waiting for Continue`. Running extras: `Pausing…`, `Thinking…`, `Working…`. Pop-out browser toast: `Opened in your ZumiBot tab`. Empty state: `No agents running`. Palette and window title: `Mission Control` / `ZumiBot Mission Control`.
- Latest line and tool text are plain text, `visibleText`-escaped; never markdown or HTML.
- Pulse respects `prefers-reduced-motion` (static highlight instead).
- A new API method touches `ZumiBotApi` (`shared/src/types.ts`), `backend/src/rpc/handlers.ts`, `frontend/src/net/api.ts`; handlers check their own args.
- Comments short, say why. Deps exact versions; none should be needed.
- `CLAUDE.md` must stay under 16 KB (`shared/tests/repoDocs.test.ts`).

## Review Focus

1. **Page opened mid-turn / after reconnect:** tiles and costs must appear from `chats.turnCosts()` and a fresh items load, not only from pushes seen since load. (Task 5 test: tiles from loaded state with no prior pushes; Task 1 test: snapshot after live growth.)
2. **Retry inside one turn (two CLI attempts):** cost sums both attempts, never resets mid-turn, never counts an attempt's estimate and exact together. (Task 1 test `sums attempts of one turn`.)
3. **Same chat starts a new turn while its tile lingers:** tile keeps its grid slot, cost restarts at 0. (Task 4 test `new turn takes over lingering tile in place`.)
4. **Desktop notifications while pop-out is open:** must still reach the main window. (Task 6 test on presence/delivery.)
5. **Chat removed or archived while its tile shows:** tile goes at once (no linger for a chat that no longer exists), cost entry forgotten. (Task 1 test `forget`, Task 4 test `removed chat drops tile`.)

---

### Task 1: TurnCosts service (server)

**Files:**
- Create: `zumi-bot-server/shared/src/missionControl.ts`
- Create: `zumi-bot-server/backend/src/core/usage/turnCosts.ts`
- Test: `zumi-bot-server/backend/tests/core/usage/turnCosts.test.ts`

**Interfaces:**
- Produces (shared):
  ```ts
  export interface TurnCost { chatId: string; agent: string; usd: number; startedAt: number; endedAt?: number }
  export const TURN_COST_THROTTLE_MS = 500
  export const turnKey = (chatId: string, agent: string): string => `${chatId}\u0000${agent}`
  ```
- Produces (backend):
  ```ts
  export interface TurnCostsDeps { emit(c: TurnCost): void; now(): number; setTimer(fn: () => void, ms: number): { clear(): void } }
  export class TurnCosts {
    constructor(d: TurnCostsDeps)
    start(chatId: string, agent: string): void        // resets the entry, startedAt = now, emits
    live(attempt: string, chatId: string, agent: string, usd: number): void  // usd = growth; throttled emit
    exact(attempt: string, chatId: string, agent: string, usd: number): void // replaces that attempt's estimate; throttled emit
    end(chatId: string, agent: string): void          // endedAt = now; emits at once (cancels a pending throttle)
    list(): TurnCost[]
    forget(chatId: string): void                       // drops every entry of the chat, no emit
  }
  ```
  Internals: per key `{ startedAt, endedAt?, settled: number, open: Map<attempt, number> }`; `usd = settled + Σ open`. `exact` deletes `open[attempt]` and adds to `settled`. An attempt never given `exact` keeps its estimate. `live`/`exact` for a key with no entry (start missed) create one with `startedAt = now`.

- [ ] **Step 1: Write failing tests** in `turnCosts.test.ts` with a fake timer and `emitted: TurnCost[]`:
  - `start emits zero`: `start('c','a')` → last emit `{chatId:'c',agent:'a',usd:0,startedAt:1000}`.
  - `live grows and throttles`: `live('c:1','c','a',0.1)` ×3 within 500 ms → one emit after timer fires with `usd ≈ 0.3`.
  - `exact replaces estimate`: live 0.12 on `c:1`, then `exact('c:1',…,0.10)` → `list()[0].usd ≈ 0.10`.
  - `sums attempts of one turn`: live 0.05 `c:1`, exact 0.04 `c:1`, live 0.02 `c:2` → 0.06; no reset between attempts.
  - `start resets`: after the above, `start('c','a')` → usd 0, `endedAt` absent.
  - `end emits final at once`: pending throttle + `end` → immediate emit with `endedAt`, timer emit cancelled (no duplicate).
  - `forget`: two agents in chat `c`, `forget('c')` → `list()` empty, no emit.
- [ ] **Step 2:** Run `npx vitest run zumi-bot-server/backend/tests/core/usage/turnCosts.test.ts` — expect FAIL (module missing).
- [ ] **Step 3:** Implement shared types and `TurnCosts` as above.
- [ ] **Step 4:** Run the same command — PASS.
- [ ] **Step 5:** Leave changes uncommitted.

### Task 2: Feed TurnCosts from ChatService and expose it over RPC

**Files:**
- Modify: `zumi-bot-server/backend/src/core/chat/chatService.ts` (deps interface near `spend?:` ~line 313; `agentTurn` ~1962; `spend` case ~2944; `result` case `report` ~2912; `onTurnEnd` block ~4026)
- Modify: `zumi-bot-server/backend/src/app.ts` (build `TurnCosts`, pass to ChatService; `forget` where chats are removed)
- Modify: `zumi-bot-server/backend/src/rpc/handlers.ts` (`'chats:turnCosts'`)
- Modify: `zumi-bot-server/shared/src/types.ts` (`ZumiBotApi.chats`)
- Modify: `zumi-bot-server/frontend/src/net/api.ts`
- Test: `zumi-bot-server/backend/tests/core/chatService.test.ts`, `zumi-bot-server/backend/tests/rpc/handlers.test.ts`

**Interfaces:**
- Consumes: `TurnCosts`, `TurnCost` (Task 1).
- Produces:
  - ChatService dep: `turnCost?: Pick<TurnCosts, 'start' | 'live' | 'exact' | 'end'>`. Agent arg everywhere: `spec.author ?? spec.agentName`. `start` at the top of a non-Compact `agentTurn`; `live` beside `this.d.spend?.live` with the same growth and `spendKey`; `exact` inside `report(cost)` with `cost.totalUsd` (the already baselined figure) and `spendKey` captured at result time; `end` once per non-Compact turn where `onTurnEnd` fires (also on throw paths that skip it). Each call wrapped like the spend calls: a throw never reaches the turn.
  - Event: `hub.broadcast({ event: 'chats:turnCost', payload: TurnCost })`.
  - API: `chats.turnCosts(): Promise<TurnCost[]>` and `chats.onTurnCost(cb: (c: TurnCost) => void): () => void`.
  - app.ts: chat removal calls `turnCosts.forget(chatId)` next to `feed.forget`.

- [ ] **Step 1: Write failing tests:**
  - chatService.test.ts `reports turn cost: start, live, exact, end` — using an existing recorded fixture with `spend` lines and a `result` with cost, a fake `turnCost` records calls; assert order `start` first, ≥1 `live`, one `exact` with the result's baselined usd, `end` last, all with the chat's agent.
  - chatService.test.ts `no turn cost for Compact` — Compact run records no calls.
  - handlers.test.ts `chats:turnCosts returns the service list`.
- [ ] **Step 2:** Run `npx vitest run --project backend -t "turn cost"` — FAIL.
- [ ] **Step 3:** Implement the wiring above.
- [ ] **Step 4:** Run the same, then `npm run typecheck` — PASS.
- [ ] **Step 5:** Leave changes uncommitted.

### Task 3: Routes

**Files:**
- Modify: `zumi-bot-server/shared/src/appPaths.ts`, `zumi-bot-server/frontend/src/state/route.ts`
- Test: existing appPaths / route tests (`zumi-bot-server/shared/tests/`, `zumi-bot-server/frontend/tests/state/route.test.ts`)

**Interfaces:**
- Produces: `MISSION = '/mission'`, `MISSION_POPOUT = '/mission/popout'`; `missionFromPath(pathname: string): { popout: boolean } | null` (exact matches only; trailing slash or other segments → null). Re-exported from `state/route.ts`.

- [ ] **Step 1:** Tests: `/mission` → `{popout:false}`; `/mission/popout` → `{popout:true}`; `/mission/`, `/mission/x`, `/missions` → null.
- [ ] **Step 2:** Run `npx vitest run -t missionFromPath` — FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run — PASS.
- [ ] **Step 5:** Leave changes uncommitted.

### Task 4: Tile logic (pure)

**Files:**
- Create: `zumi-bot-server/frontend/src/state/missionControl.ts`
- Modify: `zumi-bot-server/frontend/src/state/groupChat.ts` (export `liveState` and `isAgentItem` for reuse; no behavior change)
- Test: `zumi-bot-server/frontend/tests/state/missionControl.test.ts`

**Interfaces:**
- Consumes: `liveTurns`, `liveState`, `LiveState` (groupChat.ts), `toolLabel` (toolLabel.ts), `visibleText`, `TurnCost`, `turnKey`, `ChatMeta`, `ChatItem`.
- Produces:
  ```ts
  export const LINGER_MS = 30_000
  export type TileEnd = 'done' | 'stopped' | 'error' | 'paused' | 'cap' | 'limit' | 'hopcap'
  export interface MissionTile {
    key: string; chatId: string; agent: string; title: string; room: boolean
    state: LiveState | 'ended'; pausing: boolean; compacting: boolean
    line: string            // plain, escaped, ≤ 2 lines
    tool: { title: string; detail: string | null; running: boolean } | null
    startedAt: number; usd: number
    end?: TileEnd; endedAt?: number; resumesAt?: number
  }
  export interface ChatLive { items: readonly ChatItem[]; streaming: string; streamingBy: Record<string, string> } // a chat view's fields
  export function runningTiles(o: { chats: readonly ChatMeta[]; views: Record<string, ChatLive | undefined>; costs: ReadonlyMap<string, TurnCost>; now: number }): MissionTile[]
  export function stepTiles(prev: readonly MissionTile[], running: readonly MissionTile[], chats: readonly ChatMeta[], now: number): MissionTile[]
  export function endLabel(t: MissionTile, formatTime: (ms: number) => string): string   // exact copy from Global Constraints
  export function costText(usd: number): string                                           // '—' or formatUsd
  export function waitingCount(tiles: readonly MissionTile[]): number                     // approval + asked, running only
  export function totalUsd(tiles: readonly MissionTile[]): number
  ```
  Rules: single chat running = `inFlight && !group` (turn items = after last `user` item); room tiles from `liveTurns(...).filter(t => t.active)`. Line: streamed text (`streamingBy[agent]` for rooms) → newest assistant text → `Thinking…` if newest is thinking → `Working…`. Tool: newest tool item without a result (`running: true`) else last tool (`running: false`). `startedAt`/`usd` from `costs` by key (fallback `startedAt = now`, usd 0). `pausing` from `meta.pause` while still running. `stepTiles`: keeps prev order; a running key already present replaces in place (a lingering one revived, cost from the new data); new keys appended; a prev key no longer running becomes ended (`state:'ended'`, frozen line/tool, `endedAt = now`, `end` from the chat: newest error item → `error`, stop notice → `stopped`, `pauseCap` → `cap`, `meta.pause` paused → `paused`, `meta.resume` → `limit` + `resumesAt`, `pausedAtEnd(items)` → `hopcap`, else `done`); ended ones older than `LINGER_MS` dropped; tiles of chats no longer in `chats` (or archived) dropped at once. `stepTiles` needs the chat's items for the end reason: pass them via the frozen tile or a `views` arg — implementer's choice, keep it pure.

- [ ] **Step 1: Write failing tests:**
  - `single running chat makes one tile` (title, agent, `Working…`, no tool).
  - `room makes one tile per active member` with `room: true` and the room's title.
  - `line prefers streamed text, then assistant text, then Thinking…`; multi-line streamed text keeps only the last 2 lines, collapsed whitespace, escapes a `‮` char.
  - `tool shows running tool, else last tool dimmed` using a `Bash` item with `description`.
  - `approval and asked states` (pending `approval` item; `AskUserQuestion` approval → `asked`); `waitingCount` = 2 for one of each.
  - `cost from turn costs by key`; `costText(0) === '—'`, `costText(0.4213)` equals `formatUsd(0.4213)`.
  - `ended tile lingers then drops`: step at t, chat stops at t+1 → `state:'ended', end:'done'`; at t+1+30_000 still there; at t+1+30_001 gone.
  - `end reasons`: error item → `error`; `pauseCap` → `cap` and `endLabel` → `Paused at spend cap`; `meta.resume` → `Usage limit · resumes 3:40 PM` with a fixed formatter.
  - `new turn takes over lingering tile in place`: tiles A,B; A ends; C starts; A restarts → order A,B,C, A not ended, usd from new cost.
  - `removed chat drops tile` immediately (no linger).
- [ ] **Step 2:** Run `npx vitest run zumi-bot-server/frontend/tests/state/missionControl.test.ts` — FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run — PASS; `npx vitest run --project frontend` still green (groupChat exports).
- [ ] **Step 5:** Leave changes uncommitted.

### Task 5: Mission Control view in the main app

**Files:**
- Create: `zumi-bot-server/frontend/src/components/MissionControl.tsx`, `zumi-bot-server/frontend/src/styles/mission.css` (import it where the other styles are imported, `styles/index.css`)
- Create: `zumi-bot-server/frontend/src/net/useTurnCosts.ts`
- Modify: `zumi-bot-server/frontend/src/App.tsx` (route, render, loads), `components/Rail.tsx` (button `rail-mission`), `state/commandPalette.ts` (`PaletteView` gains `'mission'`, Go to item `Mission Control`) and its tests
- Test: `zumi-bot-server/frontend/tests/state/commandPalette.test.ts`

**Interfaces:**
- Consumes: Task 2 API, Task 3 `missionFromPath`/`MISSION`, Task 4 functions.
- Produces:
  - `useTurnCosts(connected: boolean): ReadonlyMap<string, TurnCost>` — loads `chats.turnCosts()` on each connect (replacing the map), applies `onTurnCost` by `turnKey`.
  - `<MissionControl chats views costs agents popout onOpen(chatId) onClose onPopOut />` — keeps `stepTiles` state, a 1 s clock while mounted, header (`n running · n waiting · total`), buttons Pop out (hidden when `popout`), Full screen (`document.documentElement.requestFullscreen`), Close; Esc closes when not full screen. Fixed-height tiles, grid `repeat(auto-fill, minmax(320px, 1fr))`, agent avatar via existing `botShapes` / bubble color helpers, `data-testid`s: `mission`, `mission-tile`, `mission-tile-<state>`, `mission-empty`.
  - App: `/mission` renders only `MissionControl` (like the island's early return, but notifications etc. unchanged). While it is shown, call the existing `loadAsked` path for every chat with a running tile (and for each newly running chat). Close: `history.back()` if the app pushed this entry, else navigate `/`. Tile click: `openChat(chatId)`. Pop out: Task 6/7 handler.

- [ ] **Step 1:** Palette test: `goto` section includes `{ label: 'Mission Control', target: { kind: 'view', view: 'mission' } }` (match the file's existing target shape).
- [ ] **Step 2:** Run `npx vitest run -t "Mission Control"` — FAIL.
- [ ] **Step 3:** Implement the hook, component, CSS, App/Rail/palette wiring.
- [ ] **Step 4:** Run tests, `npm run typecheck` — PASS.
- [ ] **Step 5:** Verify in the browser preview with the fake claude (`ZUMIBOT_PERMISSION_MODE=manual` for an approval): open `/mission` with one chat running → one tile, latest line updates, tool shows; an approval pulses; turn ends → dims with `Done · $…` and leaves after 30 s; click opens the chat. Screenshot light and dark.
- [ ] **Step 6:** Leave changes uncommitted.

### Task 6: Pop-out page mode and browser pop-out

**Files:**
- Modify: `zumi-bot-server/frontend/src/App.tsx` (page mode at `/mission/popout`)
- Create: `zumi-bot-server/frontend/src/net/missionWindow.ts`
- Modify (only if Step 1 finds the hole): `zumi-bot-server/backend/src/core/notify/presence*.ts` / `notifyService.ts`, `frontend/src/useNotifications.ts`, `shared` presence types, and the island page the same way
- Test: `zumi-bot-server/backend/tests/core/notify/` (new case), `zumi-bot-server/frontend/tests/net/missionWindow.test.ts`

**Interfaces:**
- Produces:
  - `popOutMission(desktop: DesktopBridge | null, open: typeof window.open): void` — `desktop?.openMission` → call it; desktop without it → navigate to `/mission`; browser → `open('/mission/popout', 'zumibot-mission', 'popup')`.
  - `openFromPopout(chatId: string, env: { desktop: DesktopBridge | null; opener: Window | null; origin: string; toast(t: string): void; openHere(chatId: string): void }): void` — desktop `missionOpenChat` → call; browser opener same-origin and not closed → `opener.postMessage({ kind: 'zumibot:openChat', chatId }, origin)`, `opener.focus()`, `toast('Opened in your ZumiBot tab')`; else `openHere`.
  - Main app listens for that `message` (same-origin check, `chatId` string) and calls `openChat`.
  - Page mode flag `missionPopout` (from `missionFromPath(location.pathname)?.popout`): renders only `MissionControl popout`; `useNotifications({ presenceOnly: true, viewChatId: null })`; every hook gated on `islandBridge === null` is also gated off for `missionPopout`; no history walking; Close → `window.close()`, then if still open navigate `/mission`.

- [ ] **Step 1: Investigate the notification hole.** Read `presence` + `notifyService.deliverTo` + how the island window reports presence (same device id? separate Electron partition?). Write a failing backend test reproducing it if it exists: two sockets of one device, the newer one presence-only → `notify:show` must go to the older (device) socket. If the island already avoids it (e.g. distinct partition or a non-device report), write the test pinning that and mirror the mechanism for the pop-out.
- [ ] **Step 2:** Tests for `missionWindow.ts`: desktop with `openMission` calls it; browser calls `open` with `'/mission/popout'`; `openFromPopout` with live opener posts `{kind:'zumibot:openChat',chatId}` to the origin and toasts the exact text; closed opener → `openHere`.
- [ ] **Step 3:** Run the new tests — FAIL.
- [ ] **Step 4:** Implement (presence fix if needed: e.g. presence reports carry `device: false` for page modes and `connsOf` skips them — implementer picks once Step 1 shows the cause; fix the island too).
- [ ] **Step 5:** Run tests, `npm run typecheck` — PASS. In the browser preview: Pop out opens `/mission/popout`, click focuses/opens the chat in the main tab, toast shows.
- [ ] **Step 6:** Leave changes uncommitted.

### Task 7: Desktop pop-out window

**Files:**
- Create: `zumi-bot-desktop/src/main/mission.ts`
- Modify: `zumi-bot-server/shared/src/desktop.ts` (`DesktopBridge`), `zumi-bot-desktop/src/preload/index.ts`, `zumi-bot-desktop/src/main/index.ts`, `zumi-bot-desktop/src/main/window.ts` if `lockToOrigin` needs exporting changes
- Test: `zumi-bot-desktop/tests/mission.test.ts`

**Interfaces:**
- Produces:
  - `DesktopBridge.openMission?(): void`, `DesktopBridge.missionOpenChat?(chatId: string): void`.
  - IPC: `mission:open` (send), `mission:openChat` (send, string). Main validates `chatId` (string, ≤ 200 chars, same check the island uses) and that `mission:openChat` comes from the mission window.
  - `createMissionHost(o: { preload: string; boundsFile: string; origin(): string; openChat(chatId: string): void }): { open(): void; close(): void }` — one window; `open` focuses an existing one; loads `<origin>/mission/popout`; `lockToOrigin`; bounds saved/restored via `windowState.ts` to `mission-window.json` in userData; title `ZumiBot Mission Control`; plain close (no close flow, not hidden to tray); `close()` on server switch and quit.
  - index.ts `openChat`: `showMain('bring')` then `shell.win.webContents.send('desktop:islandOpen', { chatId })` with the same origin check the island's `openMain` does.

- [ ] **Step 1:** Tests (pure parts, like `islandHost.test.ts`): chatId validation accepts a uuid, rejects non-string / too long / with `/`; the popout URL is `origin + '/mission/popout'`; sender check rejects a non-mission webContents id.
- [ ] **Step 2:** Run `npx vitest run --project zumibot -t mission` — FAIL.
- [ ] **Step 3:** Implement host, preload bridge, IPC, index wiring.
- [ ] **Step 4:** Tests + `npm run typecheck` + `npm run build` — PASS. Run `npm run dev`: Pop out opens a second window, reopen focuses it, bounds remembered after restart, tile click raises main window on the chat, closing it leaves the app running, desktop notification still arrives in main window while it is open.
- [ ] **Step 5:** Leave changes uncommitted.

### Task 8: Docs and full check

**Files:**
- Create: `docs/architecture/mission-control.md`
- Modify: `CLAUDE.md` (one index line: `- [Mission Control](docs/architecture/mission-control.md): MissionControl.tsx, state/missionControl.ts, core/usage/turnCosts.ts, desktop mission.ts`), `docs/architecture/desktop-shell.md` (pop-out window paragraph), `docs/architecture/usage.md` (one line on TurnCosts), `docs/architecture/notifications.md` if Task 6 changed presence
- Create: user docs page `zumi-bot-docs/src/content/docs/chatting/mission-control.md(x)` (match neighbors' frontmatter and sidebar order)

- [ ] **Step 1:** Write the docs (what it shows, linger, pop-out, cost is an estimate until the turn ends, unpriced ACP/remote agents show `—`).
- [ ] **Step 2:** Run `npm test` and `npm run typecheck` — all PASS (incl. `repoDocs.test.ts` size check).
- [ ] **Step 3:** Decide the optional e2e case (spec leaves it to builder); if added, run it.
- [ ] **Step 4:** Leave changes uncommitted; report what was verified and what was not.
