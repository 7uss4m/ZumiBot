# Fleet View Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep every ZumiBot server (Local, VPS, Mac) loaded in one desktop window with a server rail, and let the home server's Inbox show and answer every other server's waiting items.

**Architecture:** The desktop `BrowserWindow` becomes a frame whose own page is a small rail; each server gets a `WebContentsView` (one preload origin per view, as today's one-window-per-origin rule needs). Server pages report their waiting items to the shell's main process over IPC; the shell keeps them in memory and relays the other servers' items to the home view's page only, and relays answers back to the owning page, which answers through its own existing code. Pure logic lives in small tested modules (`shared/src/fleet.ts`, `frontend/src/state/fleet.ts`, desktop `fleetRelay.ts`, `fleetAnswer.ts`, `railState.ts`); Electron wiring is checked by the desktop e2e suites.

**Tech Stack:** Electron 45 (`BrowserWindow`, `WebContentsView`, `contentView.addChildView`), TypeScript, React 19, vitest, Playwright `_electron` e2e.

**Spec:** `docs/superpowers/specs/2026-11-28-fleet-view-design.md` (read it before any task; this plan argues from it).

## Global Constraints

- **No commits.** The user commits (their global rule beats the skill). Each task ends with its tests and `npm run typecheck` passing; leave the changes in the working tree.
- Node >= 22, Electron `45.0.0`; add no dependency. If one ever seems needed, stop and ask.
- Run everything from the repo root. Unit: `npx vitest run <file>`; all: `npm test`; types: `npm run typecheck`.
- One server in the list: no rail, no Ctrl/Cmd+digit capture, Settings button text stays `Switch server…`, and the window looks and behaves as today (spec anti-goal).
- Relayed data (reports, entries, answers) lives in main-process memory only: never on disk, never logged, never in a URL or notification text. Secrets never go into logs, URLs or error messages.
- Every `fleet:*`, `rail:*` and `pages:*` IPC handler finds the sending view and checks it is that view's main frame on the expected origin (or `file:` page) before anything else, and re-validates every argument.
- Never add `--dangerously-skip-permissions` or `bypassPermissions`. Never edit `/home/mhdaljuboori/Developments/Desktop/ClaudeBot`.
- Comments are short and say *why* (ordering, race, security), in the repo's style.
- Caps (spec defaults): 9 servers; labels 1 to 24 chars; 100 entries and 2,000,000 bytes of JSON per report; 256,000 bytes per entry; 64,000 bytes per answer; keys at most 300 chars; report debounce 300 ms; answer timeout 15 s; user-input window 3 s; retry backoff 10 s doubling to a 300 s cap; rail width 56 px.
- Exact copy (use verbatim):
  - Local default label `This PC`; VPS default label = the URL host's first label (`zumibot-mac`).
  - Errors: `Only one Local server can be added.` · `At most 9 servers.` · `That server is already in the list.` · `Enter a name of 1 to 24 characters.` · `Already answered or gone` · `This answer does not fit its card` · `No answer from <label>` · `Not allowed.` · `Unknown server.` · `Invalid answer.`
  - Foreign line: `<n> waiting on <label>` with button `Open on <label> →`.
  - Manager: top entry marked `Home`; note under the list: `Home shows every server's waiting items. Keep the server you trust most at the top.`
  - Settings button with 2+ servers: `Servers…`.
  - Notification title with 2+ servers: `<label> · <title>`.
  - Remove-Local dialog button: `Stop & Remove` (with replies running) or `Remove`.
- Docs land with the code: Task 15 updates them; `CLAUDE.md` must stay under 16 KB (`shared/tests/repoDocs.test.ts`).

## Review Focus

1. **Home leaves its app page and comes back** (sign-in expiry, a server restart): foreign cards must vanish from no-longer-live pages and come back the moment home's page subscribes again. Test: Task 5 `resends the full list when home's page loads again`.
2. **An answer reaches the owner after its card was answered there** (the user answered on the Mac a second earlier): the owner must refuse, never act on stale data. Test: Task 2 `ownerAnswer refuses a key it no longer has`.
3. **A server is removed (or its view dies) while an answer to it is on its way:** the card must come back with a reason at once, not after 15 s. Test: Task 6 `dropServer settles pending answers at once`.
4. **Report flood:** every streamed token changes chat state, so pages re-report often; home must not re-render on identical data. Tests: Task 5 `sends nothing for an identical report`, Task 3's 300 ms debounce.
5. **Quit with unsaved edits in two server views:** each dirty view is asked in turn, the one asked is selected, and a failed save keeps the app open. Test: Task 8 `saveEachDirty stops at the first failure`.

---

### Task 1: Shared fleet contract

**Files:**
- Create: `zumi-bot-server/shared/src/fleet.ts`
- Modify: `zumi-bot-server/shared/src/desktop.ts` (add `fleet?: FleetBridge` to `DesktopBridge`, with an "optional like the rest" comment)
- Test: `zumi-bot-server/shared/tests/fleet.test.ts`

**Interfaces:**
- Consumes: `IslandOpenTarget`, `parseIslandOpenTarget` from `shared/src/island.ts`.
- Produces (all exported from `@zumibot/shared/fleet`):

```ts
export const FLEET_V = 1
export const FLEET_CAPS = { entries: 100, reportBytes: 2_000_000, entryBytes: 256_000, answerBytes: 64_000, keyChars: 300 } as const
export type Json = null | boolean | number | string | Json[] | { [k: string]: Json }
export interface FleetCounts { waiting: number; unread: boolean; running: boolean; newMessages: boolean }
export interface FleetReport { v: number; counts: FleetCounts; waiting: Json[]; chats: Json[]; agents: Json[] }
export interface FleetServerItems { serverId: string; label: string; v: number; count: number; entries: Json[]; chats: Json[]; agents: Json[] }
export interface FleetServerUnusable { serverId: string; label: string; v: number; count: number; unusable: 'size' }
export type FleetWaiting = FleetServerItems | FleetServerUnusable
export type FleetAnswerResult = { ok: true } | { ok: false; error: string }
export type FleetOpenTarget =
  | { kind: 'chat'; target: IslandOpenTarget }
  | { kind: 'run'; workflowId: string; runId: string }
  | { kind: 'todo'; todoId: string }
  | { kind: 'inbox' }            // an "Open on <label> →" line: the owner opens its own Inbox
export interface FleetBridge {
  report(r: FleetReport): void
  onWaiting(cb: (others: FleetWaiting[]) => void): () => void
  answer(serverId: string, key: string, answer: Json): Promise<FleetAnswerResult>
  onAnswer(cb: (key: string, answer: unknown) => Promise<FleetAnswerResult>): () => void
  open(serverId: string, target: FleetOpenTarget): void
  onOpen(cb: (target: FleetOpenTarget) => void): () => void
  /** The page needs it for the Settings label rule; not in the spec's list, added for it. */
  onServerCount(cb: (n: number) => void): () => void
}
/** Bytes of JSON.stringify, or null when the value is not plain JSON (non-finite number, cycle, Date, Map, class instance, function). */
export function jsonBytes(v: unknown): number | null
/** Envelope only: entries, chats and agents stay opaque. oversize: past any cap, relayed as `unusable: 'size'`. */
export function checkFleetReport(raw: unknown): { report: FleetReport; oversize: boolean } | null
export function checkFleetKey(raw: unknown): string | null
export function checkFleetAnswer(raw: unknown): Json | null
export function parseFleetOpenTarget(raw: unknown): FleetOpenTarget | null
```

- [ ] **Step 1: Write the failing tests** in `shared/tests/fleet.test.ts`:

```ts
const counts = { waiting: 0, unread: false, running: false, newMessages: false }
const ok = { v: 1, counts, waiting: [], chats: [], agents: [] }

it('checkFleetReport accepts a minimal report', () => {
  expect(checkFleetReport(ok)).toEqual({ report: ok, oversize: false })
})
it('checkFleetReport refuses a bad envelope', () => {
  for (const bad of [
    { ...ok, v: 1.5 }, { ...ok, v: '1' }, { ...ok, extra: 1 }, { ...ok, waiting: {} },
    { ...ok, counts: { ...counts, waiting: -1 } }, { ...ok, counts: { waiting: 0, unread: false, running: false } },
    { ...ok, waiting: [{ at: new Date() }] }, { ...ok, waiting: [{ n: NaN }] }, null, []
  ]) expect(checkFleetReport(bad)).toBeNull()
})
it('checkFleetReport flags each cap as oversize', () => {
  const entry = (n: number) => ({ key: `k${n}`, since: n })
  expect(checkFleetReport({ ...ok, waiting: Array.from({ length: 101 }, (_, i) => entry(i)) })?.oversize).toBe(true)
  expect(checkFleetReport({ ...ok, waiting: [{ big: 'x'.repeat(256_001) }] })?.oversize).toBe(true)
  expect(checkFleetReport({ ...ok, chats: Array.from({ length: 9 }, () => ({ t: 'x'.repeat(250_000) })) })?.oversize).toBe(true)
})
it('jsonBytes measures plain JSON only', () => {
  expect(jsonBytes({ a: 'x' })).toBe(9)
  const cyc: Record<string, unknown> = {}; cyc.self = cyc
  for (const v of [{ a: NaN }, cyc, new Date(), new Map(), () => 1]) expect(jsonBytes(v)).toBeNull()
})
it('checkFleetKey bounds keys', () => {
  expect(checkFleetKey('c1:i1')).toBe('c1:i1')
  for (const v of ['', 'x'.repeat(301), 'a\0b', 7]) expect(checkFleetKey(v)).toBeNull()
})
it('checkFleetAnswer caps size and plainness', () => {
  expect(checkFleetAnswer({ kind: 'handoff', decision: 'done' })).toEqual({ kind: 'handoff', decision: 'done' })
  expect(checkFleetAnswer({ text: 'x'.repeat(64_001) })).toBeNull()
  expect(checkFleetAnswer({ at: new Date() })).toBeNull()
})
it('parseFleetOpenTarget takes the four kinds, exact keys only', () => {
  expect(parseFleetOpenTarget({ kind: 'inbox' })).toEqual({ kind: 'inbox' })
  expect(parseFleetOpenTarget({ kind: 'run', workflowId: 'w1', runId: 'r1' })).toEqual({ kind: 'run', workflowId: 'w1', runId: 'r1' })
  expect(parseFleetOpenTarget({ kind: 'todo', todoId: 't1' })).toEqual({ kind: 'todo', todoId: 't1' })
  expect(parseFleetOpenTarget({ kind: 'chat', target: { chatId: 'c1', live: null } })).toEqual({ kind: 'chat', target: { chatId: 'c1', live: null } })
  for (const bad of [{ kind: 'todo', todoId: '' }, { kind: 'run', workflowId: 'w', runId: 'r', x: 1 }, { kind: 'chat', target: { chatId: 'c1' } }])
    expect(parseFleetOpenTarget(bad)).toBeNull()
})
```

- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/shared/tests/fleet.test.ts`. Expected: FAIL, cannot resolve `../src/fleet`.
- [ ] **Step 3: Implement `shared/src/fleet.ts`** with the signatures above. `jsonBytes` walks the value (only `null`, booleans, finite numbers, strings, arrays, and objects whose prototype is `Object.prototype` or `null`; a `Set` of visited objects catches cycles), then returns `Buffer.byteLength(JSON.stringify(v))`; shared code must run in the browser too, so use `new TextEncoder().encode(s).length` instead of `Buffer`. Ids in `parseFleetOpenTarget` are non-empty strings of at most 200 chars. No imports from the frontend.
- [ ] **Step 4: Add `fleet?: FleetBridge`** to `DesktopBridge` in `shared/src/desktop.ts`.
- [ ] **Step 5: Run** the test file, then `npm run typecheck`. Expected: PASS.

---

### Task 2: Frontend fleet state (pure)

**Files:**
- Create: `zumi-bot-server/frontend/src/state/fleet.ts`
- Create: `zumi-bot-server/frontend/tests/fixtures/fleet-v1.json`
- Test: `zumi-bot-server/frontend/tests/fleet.test.ts`, `zumi-bot-server/frontend/tests/fleetVersion.test.ts`

**Interfaces:**
- Consumes: Task 1's types and `FLEET_V`, `FLEET_CAPS`, `jsonBytes`; `WaitingEntry`, `InboxAnswer` from `state/inbox.ts`; `ApprovalDecision`, `ChatMeta`, `AgentSummary` from shared types; `FEEDBACK_MAX_CHARS` from `shared/src/plans.ts`.
- Produces:

```ts
export const REPORT_DEBOUNCE_MS = 300
export type FleetChat = Pick<ChatMeta, 'id' | 'agentName' | 'title' | 'inFlight' | 'asked' | 'group' | 'workflow'>
// builtIn beyond the spec's list: the card's BotIcon reads it. Never filePath, prompts or commands.
export type FleetAgent = Pick<AgentSummary, 'name' | 'color' | 'icon' | 'builtIn' | 'provider'>
export interface ForeignOrigin { serverId: string; label: string; key: string; chats: ChatMeta[]; agents: AgentSummary[] }
export interface ForeignLine { serverId: string; label: string; count: number; reason: 'version' | 'size' }
export interface MergedInbox { entries: WaitingEntry[]; origins: ReadonlyMap<string, ForeignOrigin>; lines: ForeignLine[] }

export function buildReport(o: { entries: readonly WaitingEntry[]; chats: readonly ChatMeta[]; agents: readonly AgentSummary[]; unread: boolean; running: boolean; newMessages: boolean }): FleetReport
export function parseInboxAnswer(raw: unknown): InboxAnswer | null
export function ownerAnswer(entries: readonly WaitingEntry[], key: string, raw: unknown): { entry: WaitingEntry; answer: InboxAnswer } | { error: string }
export function mergeForeign(own: readonly WaitingEntry[], others: readonly FleetWaiting[], v?: number): MergedInbox
export function fleetLineText(l: ForeignLine): { text: string; button: string }
export function inboxCount(m: MergedInbox): number
/** null: render as plain text (a relative or same-origin link, or not http(s)); else the absolute external URL. */
export function foreignHref(href: string | undefined, origin: string): string | null
```

- [ ] **Step 1: Write the failing tests** in `frontend/tests/fleet.test.ts` (build entries with small local helpers; a `card` entry needs `{kind:'card', key:'c1:i1', chatId:'c1', item:{type:'approval', id:'i1', status:'pending', ts:10, toolName:'Bash', input:{command:'ls'}, agent:'deployer'}, since:10}`, cast as `WaitingEntry`):
  - `buildReport keeps only the chats and agents its entries name`: entries name chat `c1` and agent `deployer`; chats `[c1, c2]`, agents `[deployer, other]` → `report.chats` is `[c1 picked to FleetChat keys]`, `report.agents` is `[{name:'deployer', color, icon, builtIn, provider}]` (assert `Object.keys` exactly), `report.v === FLEET_V`, counts passed through with `waiting === entries.length`.
  - `buildReport stubs an entry over 256,000 bytes`: an entry whose input holds 256,001 chars → `report.waiting[0]` equals `{ stub: true, key: e.key, since: e.since }`.
  - `buildReport sends the 100 oldest of 105`: `report.waiting.length === 100`, `report.counts.waiting === 105`, and the newest five keys are absent.
  - `parseInboxAnswer takes each kind`: `{kind:'card', reply:'allow-once'}`, `{kind:'card', reply:{answers:null}}`, `{kind:'card', reply:{plan:{approve:false, feedback:'no'}}}`, `{kind:'handoff', decision:'cancel'}`, `{kind:'workflow', ok:true, note:'n'}`, `{kind:'todo', answers:[{id:'q1', text:'yes'}]}` each round-trip equal.
  - `parseInboxAnswer refuses the rest`: `{kind:'card', reply:'allow-forever'}`, `{kind:'workflow', ok:'yes'}`, `{kind:'todo', answers:[{id:1}]}`, a plan feedback of `FEEDBACK_MAX_CHARS + 1` chars, `{kind:'handoff', decision:'done', x:1}` → `null`.
  - `ownerAnswer refuses a key it no longer has` → `{ error: 'Already answered or gone' }`. (Review Focus 2.)
  - `ownerAnswer refuses an answer of another kind` (a handoff answer for a card entry) and a malformed answer → `{ error: 'This answer does not fit its card' }`.
  - `ownerAnswer returns the entry and parsed answer` for a matching pair.
  - `mergeForeign namespaces keys and keeps each server's chats`: others `[{serverId:'s2', label:'Mac', v:FLEET_V, count:1, entries:[cardEntry('c9','i1')], chats:[fleetChat('c9')], agents:[]}]` → merged entry key `s2/c9:i1`, `origins.get('s2/c9:i1')` has `serverId:'s2'`, `label:'Mac'`, `key:'c9:i1'`, `chats[0].id === 'c9'`; own entries keep their keys; `entries` sorted oldest first.
  - `mergeForeign turns a version mismatch into one line`: `v: FLEET_V + 1, count: 3` → no entries from it, `lines` equals `[{serverId:'s2', label:'Mac', count:3, reason:'version'}]`.
  - `mergeForeign folds stubs, overflow and unusable into one size line per server`: one stub entry plus `count` 3 with 2 entries sent → line `{count: 2, reason:'size'}` (1 stub + 1 not sent) and one real entry; an `unusable:'size'` server with `count: 4` → line count 4.
  - `mergeForeign drops a malformed foreign entry` (no `key`, or unknown `kind`) without a line.
  - `fleetLineText` → `{ text: '3 waiting on Mac', button: 'Open on Mac →' }`.
  - `inboxCount counts own, foreign and line items`: 2 own + 1 foreign + a line of 3 → 6. (*Call: the badge counts waiting items; a line stands for several.*)
  - `foreignHref`: `('/chats/x', 'http://127.0.0.1:4318')` → null; `('http://127.0.0.1:4318/a', same)` → null; `('https://github.com/a', o)` → `'https://github.com/a'`; `('javascript:alert(1)', o)` → null; `(undefined, o)` → null.
- [ ] **Step 2: Write `frontend/tests/fleetVersion.test.ts`**: one sample per `WaitingEntry` kind and per `InboxAnswer` kind, each typed with `satisfies` (so `npm run typecheck` breaks on a required-field change), all optional fields filled; `shapeOf(v)` maps each value to its keys and typeof recursively. The test reads `fixtures/fleet-v${FLEET_V}.json` and expects `shapeOf(samples)` to equal it; a missing file fails with `FLEET_V changed or the shapes changed: bump FLEET_V when an older page would render or send wrongly, then write fixtures/fleet-v<N>.json`. Generate the v1 fixture once from the samples. (*Call: lives in frontend, not shared, because `WaitingEntry` and `InboxAnswer` are frontend types.*)
- [ ] **Step 3: Run** `npx vitest run zumi-bot-server/frontend/tests/fleet.test.ts zumi-bot-server/frontend/tests/fleetVersion.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 4: Implement `state/fleet.ts`.** A foreign entry passes when it is an object with string `key`, number `since` and `kind` in `card | handoff | workflow | todo` (same version, so the rest is trusted as `WaitingEntry`). Foreign `chats` become `ChatMeta` by filling `sessionId: null, cwd: '', createdAt: 0, updatedAt: 0`; foreign agents get `filePath: '', description: '', error: null`.
- [ ] **Step 5: Run** both test files and `npm run typecheck`. Expected: PASS.

---

### Task 3: Frontend wiring (report, merged Inbox, answers, opens, label)

**Files:**
- Create: `zumi-bot-server/frontend/src/useFleet.ts`
- Modify: `zumi-bot-server/frontend/src/components/Markdown.tsx` (foreign mode), `components/InboxCard.tsx` (server chip, foreign context), `components/InboxWaiting.tsx` (origins, lines, foreign opens), `components/Settings.tsx` (label), `App.tsx` (report, merge, answer routing, opens, badge)
- Test: none new (components have no unit tests); covered by Task 14. Run `npm test` and `npm run typecheck`.

**Interfaces:**
- Consumes: Task 1 `FleetBridge`, `FleetOpenTarget`, `FleetWaiting`; Task 2 everything.
- Produces:

```ts
// useFleet.ts
export function useFleet(o: {
  fleet: FleetBridge | undefined
  report: FleetReport | null            // null until the first chat list has arrived
  ownEntries: readonly WaitingEntry[]
  send: (entry: WaitingEntry, a: InboxAnswer) => Promise<void>   // App's sendInboxAnswer
  open: (t: FleetOpenTarget) => void
}): { others: FleetWaiting[]; serverCount: number }
// Markdown.tsx
export const ForeignContent: React.Context<boolean>
```

- [ ] **Step 1: Markdown foreign mode.** Add `ForeignContent = createContext(false)`. In `Markdown`, `images && !foreign` picks the components (no-image mode, as workflow notes). In `AppAnchor`, when foreign, `foreignHref(props.href, window.location.origin)` null → render `<span className="markdown-link-off">{props.children}</span>`; else the existing outside-link `<a target="_blank">`.
- [ ] **Step 2: InboxCard.** New optional prop `server?: string` (the label). When set: render `<span className="inbox-server" data-testid="inbox-server">{server}</span>` before the agent name in the header, and wrap `<CardBody>` in `<ForeignContent.Provider value>`. Style `.inbox-server` as a small neutral chip next to the existing header styles.
- [ ] **Step 3: InboxWaiting.** New props `origins: ReadonlyMap<string, ForeignOrigin>`, `lines: readonly ForeignLine[]`, `onOpenForeign: (serverId: string, t: FleetOpenTarget) => void`. For an entry with an origin: pass `origin.chats`/`origin.agents` to `InboxCard`, `server={origin.label}`, and route Open chat/run/to-do, Show on desktop and Open Desktop/Browser to `onOpenForeign` with the origin's `serverId` and the un-namespaced ids (chat: `{kind:'chat', target:{chatId, live}}` with `live` built as the island's `{kind:'desktop', agent, point}` or handoff shape, matching `IslandLive`). After the rows, one row per line: `<div className="inbox-foreign-line" data-testid="inbox-foreign-line">{text} <button className="inbox-link" onClick={() => onOpenForeign(serverId, {kind:'inbox'})}>{button}</button></div>`, from `fleetLineText`. The empty state shows only when there are no rows and no lines.
- [ ] **Step 4: useFleet.** Send `report` at once the first time it is non-null, then trailing-debounced `REPORT_DEBOUNCE_MS`; skip a send whose `JSON.stringify` equals the last sent. Subscribe `onWaiting` → `others`, `onServerCount` → `serverCount` (default 1), `onOpen` → `o.open`, and `onAnswer` → `ownerAnswer(latestEntries, key, raw)`: an error resolves `{ok:false, error}`, else `send(entry, answer)` resolves `{ok:true}` or `{ok:false, error: errorMessage(e)}`. Keep latest entries and `send` in refs so the subscriptions are made once. All of it is a no-op when `fleet` is undefined.
- [ ] **Step 5: App.tsx.**
  - `const fleetReport = useMemo(() => chatsLoaded ? buildReport({ entries: inboxEntries, chats, agents, unread: anyUnread(listedChats(live, agents)), running: live.some((c) => c.inFlight), newMessages: anyNewMessage(inbox.data) }) : null, [...])`.
  - `const { others, serverCount } = useFleet({ fleet: api.desktop?.fleet, report: fleetReport, ownEntries: inboxEntries, send: sendInboxAnswer, open: openFromFleet })`.
  - `const merged = useMemo(() => mergeForeign(inboxEntries, others), [inboxEntries, others])`. Only home receives `others`, so other servers merge nothing.
  - `InboxWaiting` gets `entries={merged.entries}`, `origins={merged.origins}`, `lines={merged.lines}`. `onAnswer`: an entry with an origin goes to `api.desktop!.fleet!.answer(origin.serverId, origin.key, a as Json)` and throws `new Error(r.error)` when `!r.ok`; `answeredLine` gets the origin's chats; own entries keep today's path.
  - The rail badge: `countText(inboxCount(merged))`; `InboxPage waitingCount` the same number.
  - `openFromFleet(t)`: chat → `islandOpenAsk(t.target)` then `islandOpen.current(...)` (as `onIslandOpen` does); run → `openWorkflowRun`; todo → `openTodoFromInbox`; inbox → open the Inbox page the way the rail's Inbox button does.
- [ ] **Step 6: Settings.** New prop `serverCount: number`. With `serverCount >= 2`: row label `Servers`, hint `Add, remove or reorder the servers in this window.`, button `Servers…`; else today's text. (*Call on the row label and hint.*)
- [ ] **Step 7: Run** `npm run typecheck` and `npm test`. Expected: PASS, no existing test changed.

---

### Task 4: Desktop server list v2

**Files:**
- Modify: `zumi-bot-desktop/src/main/servers.ts`
- Test: `zumi-bot-desktop/tests/servers.test.ts`

**Interfaces:**
- Consumes: existing `parseServerChoice`, `ServerChoice`, `readRaw`/`writeRaw`.
- Produces (keep `loadServerChoice`/`saveServerChoice` until Task 11 removes their last caller):

```ts
export const MAX_SERVERS = 9
export const LABEL_MAX = 24
export type ServerEntry = { id: string; label: string } & ServerChoice
export interface ServerList { servers: ServerEntry[]; selected: string | null }
export const newServerId: () => string               // 8 hex chars
export function defaultLabel(c: ServerChoice): string
export function serverOrigin(e: ServerChoice): string // local → `http://127.0.0.1:${port}`
export function loadServerList(file: string, o?: { allowLoopbackHttp?: boolean }): ServerList
export function saveServerList(file: string, list: ServerList): void  // {v:2, servers, selected}, keeps lastTheme, atomic, 0600
export function addServer(list: ServerList, c: ServerChoice, id?: string): ServerList | { error: string }
export function removeServer(list: ServerList, id: string): ServerList
export function renameServer(list: ServerList, id: string, label: string): ServerList | { error: string }
export function moveServer(list: ServerList, id: string, to: number): ServerList
export function selectServer(list: ServerList, id: string): ServerList
```

- [ ] **Step 1: Write the failing tests** (temp dir per test, as the file already does):
  - `reads a v1 local file as a one-server list`: `{kind:'local', port:5000, lastTheme:'dark'}` → one entry `{id: /^[0-9a-f]{8}$/, label:'This PC', kind:'local', port:5000}`, `selected` = its id; `loadLastTheme` still `'dark'`.
  - `reads a v1 vps file with the host's first label`: `https://zumibot-mac.tail73f97a.ts.net` → label `zumibot-mac`.
  - `reads a missing or broken file as empty`: `{ servers: [], selected: null }`.
  - `round-trips v2 and keeps lastTheme`: save then load equal; raw file has `v: 2`; `lastTheme` kept; mode `0o600` on POSIX.
  - `drops invalid v2 entries`: a bad url, a second local, a duplicate origin, a tenth entry, a missing id → dropped; a label of `''` or 25 chars → `defaultLabel`; a `selected` not in the list → first id.
  - `addServer enforces the list rules`: second local → `{ error: 'Only one Local server can be added.' }`; tenth → `{ error: 'At most 9 servers.' }`; same origin → `{ error: 'That server is already in the list.' }`; success appends with the default label and the given id.
  - `renameServer trims and bounds`: `'  Mac  '` → `'Mac'`; `''`, `'   '`, 25 chars → `{ error: 'Enter a name of 1 to 24 characters.' }`.
  - `moveServer puts a server at an index`: move third to `0` → it is first (home); `to` past the end clamps.
  - `removeServer moves selected`: removing the selected one selects the first left, or `null` when empty.
  - `serverOrigin`: local 5000 → `http://127.0.0.1:5000`; vps → its url.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-desktop/tests/servers.test.ts`. Expected: new tests FAIL.
- [ ] **Step 3: Implement.** Origin duplicates compare `serverOrigin`. `loadServerList` passes `allowLoopbackHttp` to `parseServerChoice` per entry.
- [ ] **Step 4: Run** the test file and `npm run typecheck`. Expected: PASS.

---

### Task 5: Desktop fleet relay

**Files:**
- Create: `zumi-bot-desktop/src/main/fleetRelay.ts`
- Test: `zumi-bot-desktop/tests/fleetRelay.test.ts`

**Interfaces:**
- Consumes: Task 1 `checkFleetReport`, `FleetWaiting`, `FleetCounts`.
- Produces:

```ts
export interface RelayServer { id: string; label: string }
export interface FleetRelay {
  /** List order; servers[0] is home. A removed server's report goes; a rename or reorder resends. */
  setServers(servers: readonly RelayServer[]): void
  /** Accepted only while that server's view is on an app page. false: refused. */
  report(serverId: string, raw: unknown): boolean
  /** false (sign-in, error, crash, reload) drops the server's report at once. */
  setAppPage(serverId: string, onApp: boolean): void
  /** Home's page subscribed (first load or reload): send its list again even if unchanged. */
  homeLoaded(): void
  counts(serverId: string): FleetCounts | null
}
export function createFleetRelay(d: { send(targetId: string, others: FleetWaiting[]): void }): FleetRelay
```

- [ ] **Step 1: Write the failing tests** with a fake `send` that records `[target, others]` (servers `A` home `This PC`, `B` `Mac`, `C` `VPS`; every server `setAppPage(id, true)` first unless the test says otherwise):
  - `relays another server's entries to home only`: `report('B', reportWith([e1]))` → calls `[['A', [{serverId:'B', label:'Mac', v:1, count:1, entries:[e1], chats:[], agents:[]}]]]`; no call targets `B` or `C`.
  - `never relays home's own entries`: `report('A', reportWith([e1]))` → no call; `counts('A')` equals that report's counts.
  - `sends nothing for an identical report` (Review Focus 4): the same `report('B', …)` twice → one call.
  - `refuses a bad envelope`: `report('B', { v: 1 })` → `false`, no call, `counts('B')` null.
  - `relays an oversize report as unusable`: 101 entries with `counts.waiting: 101` → `[{serverId:'B', label:'Mac', v:1, count:101, unusable:'size'}]`.
  - `refuses a report while the view is off its app page`, and `setAppPage('B', false)` after a report → `send('A', [])`, `counts('B')` null.
  - `moves the list when home changes`: B and C reported, then `setServers([B, A, C])` → a call `['A', []]` and a call `['B', [A's? none unless A reported, C's]]`; with A reported too, B's list holds A's and C's items in list order.
  - `resends with a new label on rename`.
  - `drops a removed server and resends home`.
  - `resends the full list when home's page loads again` (Review Focus 1): `setAppPage('A', false)`; `report('B', …)` → no call to A; `setAppPage('A', true)`; `homeLoaded()` → `['A', [B's items]]`; a second `homeLoaded()` resends again.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-desktop/tests/fleetRelay.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Keep `lastSent` as the JSON string sent to the current home; reset it on `homeLoaded` and on home change. Entries of servers whose view is off its app page are never in a payload.
- [ ] **Step 4: Run** the test file. Expected: PASS.

---

### Task 6: Desktop answer gate and broker

**Files:**
- Create: `zumi-bot-desktop/src/main/fleetAnswer.ts`
- Test: `zumi-bot-desktop/tests/fleetAnswer.test.ts`

**Interfaces:**
- Consumes: Task 1 `checkFleetKey`, `checkFleetAnswer`, `parseFleetOpenTarget`, `FleetAnswerResult`, `Json`.
- Produces:

```ts
export const ANSWER_TIMEOUT_MS = 15_000
export const INPUT_WINDOW_MS = 3_000
/** null: allowed. Shared by answer and open (`answer` omitted for open). */
export function fleetRefusal(o: {
  senderId: string; homeId: string | null; selectedId: string | null
  lastInputAt: number | null; now: number
  serverId: unknown; known: (id: string) => boolean
  key?: unknown; answer?: unknown
}): string | null
export function createInputClock(): { touch(viewId: string, at: number): void; last(viewId: string): number | null; forget(viewId: string): void }
export function createAnswerBroker(d: {
  send(serverId: string, reqId: number, key: string, answer: Json): boolean   // false: no live view to ask
  label(serverId: string): string
  timeoutMs?: number
}): {
  ask(serverId: string, key: string, answer: Json): Promise<FleetAnswerResult>
  settle(serverId: string, reqId: unknown, raw: unknown): void
  dropServer(serverId: string): void
}
```

- [ ] **Step 1: Write the failing tests** (vitest fake timers for the broker):
  - `fleetRefusal allows home, selected, recent input`: `senderId:'A', homeId:'A', selectedId:'A', lastInputAt: now - 2999, serverId:'B', known: (id) => ['A','B'].includes(id), key:'c1:i1', answer:{kind:'handoff', decision:'done'}` → `null`.
  - `fleetRefusal refuses a non-home sender, an unselected home, stale or no input` → `'Not allowed.'` each (`senderId:'B'`; `selectedId:'B'`; `lastInputAt: now - 3001`; `lastInputAt: null`).
  - `fleetRefusal refuses unknown and own server` → `'Unknown server.'` (`serverId:'Z'`; `serverId:'A'`).
  - `fleetRefusal refuses a bad key or answer` → `'Invalid answer.'` (`key:''`; `answer: { t: 'x'.repeat(64_001) }`); with `key` and `answer` both omitted (open) → `null`.
  - `broker resolves on the owner's result`: `ask('B','k',a)` → `send` got `('B', 1, 'k', a)`; `settle('B', 1, {ok:true})` → resolves `{ok:true}`; a second settle and a settle from `'C'` change nothing.
  - `broker turns a malformed result into no answer`: `settle('B', 1, {ok:'yes'})` → `{ok:false, error:'No answer from Mac'}`; an `error` string is cut to 200 chars.
  - `broker times out after 15 s` → `{ok:false, error:'No answer from Mac'}`.
  - `dropServer settles pending answers at once` (Review Focus 3): two asks to B, `dropServer('B')` → both resolve `{ok:false, error:'No answer from Mac'}` with no timer advance; asks to C stay pending.
  - `broker fails at once when there is no view`: `send` returns `false` → resolves `{ok:false, error:'No answer from Mac'}`.
  - `input clock`: `touch('A', 5)`, `last('A') === 5`, `forget('A')`, `last('A') === null`.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-desktop/tests/fleetAnswer.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `reqId` counts up from 1; a settle needs a number that is pending for that same server.
- [ ] **Step 4: Run** the test file. Expected: PASS.

---

### Task 7: Rail state, layout, retry and shortcuts

**Files:**
- Create: `zumi-bot-desktop/src/main/railState.ts`
- Modify: `zumi-bot-desktop/src/main/switchTrigger.ts` (add `fleetShortcut`)
- Test: `zumi-bot-desktop/tests/railState.test.ts`, `zumi-bot-desktop/tests/switchTrigger.test.ts`

**Interfaces:**
- Consumes: Task 1 `FleetCounts`; existing `isSwitchShortcut`.
- Produces:

```ts
// railState.ts
export const RAIL_WIDTH = 56
export const OLDER_AFTER_MS = 5_000   // on an app page this long with no report: an older server
export type ViewState = 'connecting' | 'app' | 'signin' | 'unreachable'
export interface RailIcon {
  id: string; label: string; origin: string; letters: string
  selected: boolean; home: boolean
  state: ViewState | 'older'
  waiting: string | null; unread: boolean; newMessages: boolean; running: boolean
}
export function railLetters(label: string): string
export function badgeText(n: number): string | null      // the frontend countText rule: null at 0, '99+' past 99
export function railIcons(o: {
  servers: readonly { id: string; label: string; origin: string }[]
  selected: string | null
  views: ReadonlyMap<string, { state: ViewState; appSince: number | null }>
  counts: (id: string) => FleetCounts | null
  now: number
}): RailIcon[]
export function contentBounds(size: { width: number; height: number }, rail: boolean): { x: number; y: number; width: number; height: number }
export function retryDelay(attempt: number): number
// switchTrigger.ts
export type FleetShortcut = { kind: 'switch' } | { kind: 'select'; index: number }
export function fleetShortcut(i: KeyInput, mac: boolean, many: boolean): FleetShortcut | null
```

- [ ] **Step 1: Write the failing tests:**
  - `railLetters`: `'This PC'` → `'TP'`; `'zumibot-mac'` → `'ZM'`; `'Mac'` → `'Ma'`; `'é'` → `'É'`; an emoji label keeps whole code points (`Array.from`).
  - `badgeText`: `0` → null, `3` → `'3'`, `120` → `'99+'`.
  - `railIcons`: no view → `'connecting'`; `app` with counts → `'app'`, `waiting:'2'`, flags from counts; `app` with null counts and `appSince` `now - 5001` → `'older'` with no badges, `now - 4999` → `'connecting'`; `'signin'` and `'unreachable'` pass through with no badges; `home` true on the first only; `selected` on the selected id.
  - `contentBounds({width:1200, height:800}, true)` → `{x:56, y:0, width:1144, height:800}`; `false` → `{x:0, y:0, width:1200, height:800}`.
  - `retryDelay`: `0` → 10_000, `1` → 20_000, `4` → 160_000, `5` → 300_000, `50` → 300_000.
  - `fleetShortcut`: Ctrl+1 → `{kind:'select', index:0}`, Ctrl+9 → index 8 (with `many`); Ctrl+1 without `many` → null; Ctrl+0 → null (zoom reset owns it); Cmd+2 on mac → index 1; Ctrl+Shift+S → `{kind:'switch'}` with or without `many`; Alt held, keyUp, or auto-repeat of a digit → null.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-desktop/tests/railState.test.ts zumi-bot-desktop/tests/switchTrigger.test.ts`. Expected: new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** both files. Expected: PASS.

---

### Task 8: Notifications per server, close and remove helpers

**Files:**
- Modify: `zumi-bot-desktop/src/main/notifications.ts`, `closeFlow.ts`, `quitGuard.ts`, `switchServer.ts`
- Test: `zumi-bot-desktop/tests/notifications.test.ts`, `closeFlow.test.ts`, `quitGuard.test.ts` (create if absent), `switchServer.test.ts`

**Interfaces:**
- Produces:

```ts
// notifications.ts: every method takes the server id; tags are kept as `${server}:${tag}` so two servers never replace each other
createDesktopNotifier(o: { create(...): NotificationLike; onClick(server: string, chatId: string | null, open: string | null): void }): {
  show(server: string, n: DesktopNotification): void
  close(server: string, chatId: string, waitingOnly: boolean): void
  closeTag(server: string, tag: string): void
  closeServer(server: string): void
  closeAll(): void
}
export function notificationTitle(title: string, label: string | null): string   // null → title; else `${label} · ${title}`, cut to 200
// closeFlow.ts
export function saveEachDirty<T>(dirty: readonly T[], ask: (v: T) => Promise<boolean>): Promise<boolean>
// quitGuard.ts
export function removeMessage(n: number, p?: number): string
// switchServer.ts: replaces createSwitchServer
export function createRemoveLocal(d: Omit<SwitchDeps, 'showPicker'> & { onStopped(): void }): () => Promise<void>
```

- [ ] **Step 1: Write the failing tests:**
  - `same tag on two servers does not replace`: `show('A', n)` and `show('B', {...n})` → two notifications open.
  - `close and closeTag act within one server`: `close('A', 'c1', false)` leaves B's `c1` open; `closeTag('B', 't')` leaves A's `t`.
  - `closeServer closes only that server's`.
  - `click reports the server`: clicking B's → `onClick('B', chatId, open)`.
  - `notificationTitle`: `('deployer is waiting', 'Mac')` → `'Mac · deployer is waiting'`; label null → unchanged; a 300-char result is cut to 200.
  - `saveEachDirty stops at the first failure` (Review Focus 5): asks `[a, b, c]` in order; `b` resolves false → resolves false and `c` is never asked; all true → true; empty → true.
  - `removeMessage`: `(1, 0)` → `'1 reply still running. Stop it and remove the server?'`; `(0, 2)` → `'2 background processes will stop. Remove the server?'`; `(2, 1)` → `'2 replies still running, and 1 background process will stop. Stop them and remove the server?'`.
  - `createRemoveLocal`: the existing switchServer tests, renamed, with `onStopped` in place of `showPicker` (dirty → ask; cancel stops; busy → askRunning; confirmed → stopLocal then onStopped).
- [ ] **Step 2: Run** the four test files. Expected: new tests FAIL.
- [ ] **Step 3: Implement.** Update `index.ts`'s current notifier calls to pass a fixed server id `'main'` and replace `createSwitchServer` with `createRemoveLocal` (whose `onStopped` shows the picker) so the build stays green until Task 11 rewrites these call sites.
- [ ] **Step 4: Run** the four files, `npm run typecheck`. Expected: PASS.

---

### Task 9: Preload bridges

**Files:**
- Modify: `zumi-bot-desktop/src/preload/index.ts`
- Test: none (Electron preload); `npm run typecheck`, then Tasks 11 to 14 exercise it.

**Interfaces:**
- Consumes: Task 1 `FleetBridge`, `checkFleetReport`, `parseFleetOpenTarget`; Task 7 `RailIcon` (type only, from `../main/railState`).
- Produces (IPC channels the shell handles in Tasks 11 to 13):
  - `zumibotDesktop.fleet` on every server view's own origin:
    - `report(r)` → `send('fleet:report', r)`
    - `onWaiting(cb)` ← `'fleet:waiting'`; subscribing sends `'fleet:ready'` (the shell then resends home's list and the server count)
    - `answer(serverId, key, answer)` → `invoke('fleet:answer', serverId, key, answer)`
    - `onAnswer(cb)` ← `'fleet:answerAsk' (reqId, key, answer)`; the result goes back as `send('fleet:answerResult', reqId, result)`, and a throw sends `{ok:false, error:'This answer does not fit its card'}`
    - `open(serverId, t)` → `send('fleet:open', serverId, t)`
    - `onOpen(cb)` ← `'fleet:openTarget'`, re-checked with `parseFleetOpenTarget` before the page sees it
    - `onServerCount(cb)` ← `'fleet:serverCount'` (a non-negative integer only)
  - `zumibotRail` on a `file:` page whose `--zumibot-rail=1`:
    - `onIcons(cb: (icons: RailIcon[]) => void)` ← `'rail:icons'`
    - `ready()` → `'rail:ready'`
    - `select(id)` → `'rail:select'`
    - `openManager()` → `'rail:manager'`
  - `zumibotPages` (the manager and error pages) gains:
    - `servers()` → invoke `'pages:servers'`, returns `{ servers: { id, label, origin, kind, home: boolean }[], selected: string | null }`
    - `addServer(choice)` → `'pages:add'`
    - `removeServer(id)` → `'pages:remove'`
    - `renameServer(id, label)` → `'pages:rename'`
    - `moveServer(id, to)` → `'pages:move'`
    - `closeManager()` → `'pages:closeManager'`

    The first four return `{ ok: boolean; error?: string }`. It drops `pickServer` and `currentChoice`, and keeps `localKind`, `getError`, `retry` and `switchServer` (which now opens the manager).

- [ ] **Step 1: Add the rail branch** before the generic `file:` branch: `location.protocol === 'file:' && arg('rail') === '1'`.
- [ ] **Step 2: Add `fleet`** to the server bridge object, with each subscription returning its unsubscribe as the existing ones do; copy incoming payloads with `structuredClone` like `onIslandOpen`.
- [ ] **Step 3: Update `zumibotPages`** as listed.
- [ ] **Step 4: Run** `npm run typecheck`. Expected: PASS. (Pages calling removed members are fixed in Task 10; typecheck does not cover the plain-JS pages.)

---

### Task 10: Rail page and server manager page

**Files:**
- Create: `zumi-bot-desktop/src/pages/rail.html`, `rail.js`, `rail.css`
- Modify: `zumi-bot-desktop/src/pages/picker.html`, `picker.js` (grows into the manager; keep the file names so the build config needs no change, or update `electron.vite.config.ts` if it lists pages)
- `zumi-bot-desktop/src/pages/error.js` stays as is: its Switch server button calls `switchServer`, which now opens the manager.
- Test: `zumi-bot-desktop/tests/pickerPage.test.ts` (extend), `zumi-bot-desktop/tests/railPage.test.ts` (create)

**Interfaces:**
- Consumes: Task 9 `zumibotRail`, `zumibotPages`.

- [ ] **Step 1: Write the failing static tests** (read the HTML/JS as text, as `pickerPage.test.ts` does):
  - `railPage`: `rail.html` loads `rail.js` and `picker.css` tokens or `rail.css`; has an element `id="icons"` and a button `data-testid="rail-add"` with text `+`; `rail.js` uses only `window.zumibotRail` (no `zumibotDesktop`, no `fetch`).
  - `pickerPage` (extend): the manager has `data-testid="server-list"`, `data-testid="add-server"`, the exact note text `Home shows every server's waiting items. Keep the server you trust most at the top.`, and still no prefilled URL `value=` and no owner domain.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-desktop/tests/pickerPage.test.ts zumi-bot-desktop/tests/railPage.test.ts`. Expected: FAIL.
- [ ] **Step 3: Rail page.** A column of buttons, one per `RailIcon` (`data-testid="rail-icon"`, `data-id`, `aria-pressed` when selected, `title` = `label` and origin). Each shows its letters, an amber count (`waiting`), a blue dot (`unread`), an envelope mark (`newMessages`), a ring (`running`), a lock (`signin`), a red slash (`unreachable`), dimmed (`connecting`), and no badges with tooltip `Older server: update it to see its badges here.` (`older`). Clicks call `select(id)`; `+` calls `openManager()`. Colors follow `prefers-color-scheme` (the shell's `nativeTheme.themeSource` follows the selected view's theme, so nothing is passed), with `picker.css`'s tokens and a neutral accent.
- [ ] **Step 4: Manager page.** Rows from `servers()`: label in an input (`rename` on change; show the error under the row), origin, `Home` tag on the first, up/down buttons (`moveServer`), `Remove` (`removeServer`; an error shows under the row). Below the list: the note text, then `Add server` with today's Local/URL form (`addServer`, errors as today). A `Done` button calls `closeManager()`, hidden when the list is empty (first run). Re-read `servers()` after each change. Keep today's WSL note and the `Cmd+Shift+S` swap on a Mac.
- [ ] **Step 5: Run** both test files. Expected: PASS.

---

### Task 11: Frame window and server views

The large refactor. Today one `BrowserWindow` loads one server; after this task the window is a frame with the rail page, and each server in `server.json` v2 is a `WebContentsView`. Fleet IPC comes in Task 13; manager IPC in Task 12 (until then the manager opens but its write calls answer `{ok:false, error:'Not allowed.'}`).

**Files:**
- Create: `zumi-bot-desktop/src/main/serverView.ts`
- Modify: `zumi-bot-desktop/src/main/window.ts`, `index.ts`, `island.ts` (only its `lockToOrigin` call), `servers.ts` (remove `loadServerChoice`/`saveServerChoice` and their tests)
- Modify: `zumi-bot-desktop/e2e/local.e2e.mjs` (main-page lookups read the server view, not `BrowserWindow.webContents`)
- Test: `npm run e2e:desktop` and the unit suite

**Interfaces:**
- Consumes: Task 4 (list), Task 7 (`railIcons`, `contentBounds`, `retryDelay`, `fleetShortcut`, `RAIL_WIDTH`), Task 8 (notifier, `saveEachDirty`, `createRemoveLocal`).
- Produces:

```ts
// window.ts
export function lockToOrigin(contents: Electron.WebContents, origin: string, popupWindow: () => Electron.BaseWindow | null, onMainRedirectAway?: (url: string) => void): void
export function createWindow(o: Omit<WindowOptions, 'origin' | 'mode' | 'onFailLoad' | 'onNavigated' | 'onSwitchShortcut' | 'saveBeforeClose'> & {
  railPage: string
  onShortcut(s: FleetShortcut): void
  saveBeforeClose(): Promise<boolean>
}): ShellWindow    // win's own webContents loads railPage with --zumibot-rail=1
// serverView.ts
export interface ServerViewHandle { id: string; origin: string; view: Electron.WebContentsView; contents: Electron.WebContents; dispose(): void }
export function createServerView(o: {
  id: string; origin: string; mode: 'local' | 'vps'; preload: string
  window: () => Electron.BaseWindow | null
  zoom(): number; onZoomKey(k: ZoomKey): void
  onShortcut(s: FleetShortcut): void
  onInput(): void                       // real mouse or key input, for Task 13's gate
  onFailLoad(info: { url: string; description: string; code: number }): void
  onNavigated(url: string, serverError: boolean): void
}): ServerViewHandle
```

What `index.ts` must do after this task (one `ViewRec` per server, kept in list order; how is the builder's call):

- [ ] **Step 1: Split `window.ts`.** The frame keeps window state, show gate, theme background, close flow and hide-to-tray. Everything per-webContents moves to `createServerView`: the origin lock, `setWindowOpenHandler`, context menu, webview denial, zoom keys and `did-finish-load` zoom, `did-fail-load`, `did-navigate` with `isServerError`, `before-input-event` (zoom, `fleetShortcut`, and `onInput` on `keyDown`/`mouseDown`), plus `input-event` for mouse input. Views get `webPreferences` as today plus `backgroundThrottling: false` and `additionalArguments: [--zumibot-origin, --zumibot-mode]`. The rail webContents gets `before-input-event` for `fleetShortcut` too.
- [ ] **Step 2: Views in `index.ts`.** At start, load the list (v1 migrates on read). Make a view for every server at once and add each to `win.contentView`. Show only the selected view; hide the rest with `view.setVisible(false)`. Lay out on `resize` with `contentBounds(win.getContentSize(), servers.length > 1)`. Ctrl+digit selects only when `servers.length > 1`. Persist `selected`. Selecting never reloads anything and never closes notifications. An empty list (first run) shows the manager page in its own `file:` view filling the window.
- [ ] **Step 3: Per-view loads.**
  - Local: `host.ensure()` on the Local entry's port, then `loadURL(serverOrigin(entry))`. Set the `cb_local` cookie as today.
  - VPS: `loadURL(url)`.
  - Failures load `error.html` into that view and keep `lastError` per view; `pages:getError` and `pages:retry` find the view by sender.
  - Retry: a view on its error page retries on its own with `retryDelay(attempt)` (10 s, doubling, 5 min cap), hidden or not. The attempt resets on success. Retry never reloads a view on an app page, and the Retry button retries now and resets the attempt. A view on `/login` never retries.
  - Keep `ViewState` per view: connecting, app, signin (`isLoginUrl`), unreachable. Push `rail:icons` to the frame on every change and on `rail:ready`.
- [ ] **Step 4: Per-view parity.**
  - The permission request and check handlers look the view up by `webContents` and use its origin.
  - `desktop:*` handlers find the sending view, replacing `fromApp`/`fromAppMain` with a view lookup plus the same main-frame and origin checks.
  - Zoom: one saved factor for every view. A zoom key in the selected view sets the new factor on all views and saves it; each view applies it on `did-finish-load`.
  - `setTheme` is accepted from the selected view only.
  - `openAttachment` uses the sender view's origin.
  - `setEditorDirty`, the click relay and `islandGet`/`islandSet`/`islandRename` work per view (island prefs stay keyed by the sender's origin).
  - The notifier gets the view id.
  - The title prefix is `notificationTitle(n.title, servers.length > 1 ? label : null)`.
  - A notification click selects that view, shows the window and uses that view's click relay.
  - Removing a server calls `notifier.closeServer`; nothing calls `closeAll` on a switch.
- [ ] **Step 5: Quiet start, island, close.**
  - Quiet start: the home view drives it with today's `quietStep` rules. Other views connect in the background, and only the home view's sign-in page ends a quiet start.
  - Island: `island.setOrigin(home view on an app page and not /login ? home.origin : null)`, recomputed on each home navigation or state change and on reorder. `openMain` selects the home view, then sends `desktop:islandOpen` to it.
  - Close and quit: `getState().editorDirty` is any view dirty. `saveBeforeClose` runs `saveEachDirty` over the dirty views in list order, selecting each before asking it. Running replies and processes are counted for Local only, as today.
  - `Ctrl+Shift+S`, `--switch-server`, `desktop:switchServer`, `pages:switch` and the rail's `+` open the manager view over the content area (rail kept). They no longer stop anything.
  - Desktop sync's `isDirty`/`save` use the Local view. `pause` stays `stopLocal`, and `restore` reloads the Local view.
- [ ] **Step 6: Update `local.e2e.mjs`.** Every lookup of the main page through `BrowserWindow.getAllWindows()…webContents` reads the server view instead: the frame's `contentView.children` entry whose `webContents.getURL()` is on the server origin. Check early that `electronApp.windows()` lists `WebContentsView` pages (Playwright sees them as page targets); if not, find them via `electronApp.context().pages()`. Keep every existing assertion's meaning, including `--hidden` (the server view loaded the origin; the window stays hidden).
- [ ] **Step 7: Run** `npm test`, `npm run typecheck`, then `npm run e2e:desktop` (builds, packages `--dir`, runs on a throwaway display). Expected: unit PASS, `E2E PASS`. With one server the screenshot-level behavior matches today's (no rail).

---

### Task 12: Server manager IPC

**Files:**
- Modify: `zumi-bot-desktop/src/main/index.ts`
- Test: `npm run e2e:desktop` (manager steps added in Task 14), unit suite

**Interfaces:**
- Consumes: Task 4 list functions, Task 8 `createRemoveLocal` and `removeMessage`, Task 9 channels, Task 10 manager page.

- [ ] **Step 1: Handlers.** Each one checks that the sender is the manager view's main frame on `file:`. Each change saves `server.json`, then reconciles views (create, dispose or reorder), the relay's `setServers` (once Task 13 lands; until then a no-op hook), rail icons and the island.
  - `pages:servers` returns rows with `home` on the first.
  - `pages:add` parses with `parseServerChoice` and keeps today's error copy for a bad port or URL. It then runs `addServer`, creates the view at once and selects it.
  - `pages:rename` runs `renameServer`.
  - `pages:move` runs `moveServer`.
  - `pages:remove`:
    - A VPS-mode server drops its view, its notifications (`closeServer`) and its relay entry.
    - The Local server runs `createRemoveLocal`. The guard checks the Local view's unsaved edits (via `askUnsavedChanges`/`saveBeforeClose` on that view) and running replies or processes, with the `removeMessage` dialog: buttons `Cancel` and `Stop & Remove` (or `Remove`). It then stops Local, drops its cookie and its view.
    - Removing the last server shows the first-run manager.
  - `pages:closeManager` hides the manager view (not on an empty list).
- [ ] **Step 2: Run** `npm run typecheck`, `npm test`. Expected: PASS. Manual check is folded into Task 14's e2e.

---

### Task 13: Fleet IPC in the shell

**Files:**
- Modify: `zumi-bot-desktop/src/main/index.ts`
- Test: unit suite; behavior in Task 14

**Interfaces:**
- Consumes: Task 5 `createFleetRelay`, Task 6 `fleetRefusal`, `createInputClock`, `createAnswerBroker`, Task 9 channels.

- [ ] **Step 1: Relay wiring.**
  - Make one relay whose `send` sends `fleet:waiting` to the target view's contents.
  - Call `setServers` on every list change.
  - On did-navigate, call `setAppPage(id, state === 'app')`; on reload, crash (`render-process-gone`) or error page, call `setAppPage(id, false)`.
  - `fleet:report` from a server view's main frame: run `relay.report(id, raw)`, then refresh the rail icons, using `relay.counts`.
  - `fleet:ready` from the home view: `relay.homeLoaded()`. From any view: send `fleet:serverCount`. Also send it to every view on list changes.
- [ ] **Step 2: Answers.**
  - `onInput` from Task 11 calls `clock.touch(id, Date.now())`.
  - `fleet:answer` (invoke): run `fleetRefusal({ senderId, homeId: servers[0]?.id, selectedId, lastInputAt: clock.last(senderId), now: Date.now(), serverId, known, key, answer })`. A refusal resolves `{ok:false, error}`. Otherwise `broker.ask(serverId, key, answer)`, where `send` posts `fleet:answerAsk (reqId, key, answer)` to the owner view when it is on an app page, and returns false otherwise.
  - `fleet:answerResult` from a server view's main frame: `broker.settle(senderId, reqId, raw)`.
  - Removing a server or its view leaving its app page calls `broker.dropServer(id)`.
- [ ] **Step 3: Opens.** `fleet:open`: run `fleetRefusal` without key and answer, then `parseFleetOpenTarget`. Select the owner view, show the window, and send it `fleet:openTarget` with the target.
- [ ] **Step 4: Run** `npm run typecheck`, `npm test`. Expected: PASS.

---

### Task 14: Two-server desktop e2e

**Files:**
- Create: `zumi-bot-desktop/e2e/fleet.e2e.mjs`
- Modify: `zumi-bot-desktop/package.json` (script `e2e:fleet`: `npm --prefix .. run build && ZUMIBOT_E2E_UNPACKED=1 node e2e/fleet.e2e.mjs`), root `package.json` (script `e2e:fleet`: `npm run e2e:fleet -w zumibot`), `docs/architecture/e2e.md` (one line for the suite)

**Interfaces:**
- Consumes: everything above; `local.e2e.mjs`'s helpers (`startThrowawayDisplay`, temp dirs, `waitUntil`, cleanup), and from `zumi-bot-server/e2e/harness.mjs`: `SERVER`, `freePort`, `totpAt`, `signIn`, and its VPS auth setup (`set-password`, 2FA) for server B. A pending approval comes from a fake claude CLI in `ZUMIBOT_PERMISSION_MODE=manual`, as `zumi-bot-server/e2e/inbox.e2e.mjs` makes one.

- [ ] **Step 1: Setup.**
  - Unpacked shell, since http loopback is allowed only unpacked.
  - Temp `XDG_CONFIG_HOME`, `HOME`, `ZUMIBOT_DATA_DIR`, and `ZUMIBOT_VAULT_KEY_FILE` for every process.
  - Server B: started by the test in VPS mode on `http://127.0.0.1:<freePort>` with `ZUMIBOT_ORIGIN` set and its own data dir.
  - `server.json` v2: `[{id:'aaaaaaaa', label:'This PC', kind:'local', port}, {id:'bbbbbbbb', label:'Mac', kind:'vps', url:B}]`.
  - Sign in to B inside its view with `signIn`.
- [ ] **Step 2: Assertions** (each prints `PASS …`):
  1. The rail shows two icons, `TP` and `Ma`, and the first is selected.
  2. Ctrl+2 shows B's view; a `window.__mark = 1` set in A's page before the switch is still there after Ctrl+1 (no reload).
  3. A card made waiting on B shows in A's Inbox with `data-testid="inbox-server"` text `Mac`, and the rail icon for B shows `1`.
  4. B's own Inbox shows only its own card; A's waiting items never appear in B's page (make one on A too).
  5. Answering B's card from A's Inbox (`Allow once`) lands on B: B's card leaves, the answered line shows on A, and B's badge clears.
  6. From B's page, `window.zumibotDesktop.fleet.answer('aaaaaaaa', key, {kind:'card', reply:'allow-once'})` resolves `{ok:false, error:'Not allowed.'}`.
  7. Manager: moving Mac to the top (`pages:move` through the UI) moves the merged Inbox to B. B's Inbox shows A's card with chip `This PC`, and A's Inbox no longer shows B's.
  8. Removing Mac leaves one server: no rail, the view fills the window, and Settings reads `Switch server…`.
  9. Quit ends Electron, the Local server and nothing else; B is stopped by the test.
- [ ] **Step 3: Run** `npm run e2e:fleet`. Expected: `E2E PASS`. Then `npm run e2e:desktop` again. Expected: `E2E PASS`. Kill nothing but the processes the test started; leave no Playwright or Electron processes behind.

---

### Task 15: Docs

**Files:**
- Create: `docs/architecture/fleet.md`, `zumi-bot-docs/src/content/docs/desktop/several-servers.mdx`
- Modify:
  - `CLAUDE.md`: one index line `- [Fleet view](docs/architecture/fleet.md): fleetRelay.ts, fleetAnswer.ts, railState.ts, serverView.ts, shared/src/fleet.ts, state/fleet.ts, useFleet.ts`
  - `zumi-bot-desktop/src/main/CLAUDE.md`: a pointer to `fleet.md`
  - `docs/architecture/desktop-shell.md`: window, rail, views, quiet start, close, island on home, manager
  - `docs/architecture/inbox.md`: foreign entries, lines, home only
  - `docs/architecture/notifications.md`: per-server tags, title prefix, no close on switch
  - `docs/architecture/data.md`: if it describes `server.json`, v2
  - `CHANGELOG.md`: one user-facing line, following `docs/architecture/updates.md`'s rule for where it goes
- Test: `npx vitest run zumi-bot-server/shared/tests/repoDocs.test.ts`

- [ ] **Step 1: Write `fleet.md`.**
  - The flow: report, relay to home, answer, open.
  - The trust rule (home only, the user-input gate, memory only, foreign Markdown without images or in-app links).
  - The `FLEET_V` bump rule and its fixture.
  - Caps.
  - Older server and older shell behavior.
  - The memory note from running three views (measure resident memory with three views loaded and write the number).
- [ ] **Step 2: Write the user page.** Adding servers, the rail and its marks, home and why the most trusted server goes on top, answering from home, and Ctrl/Cmd+1..9.
- [ ] **Step 3: Update the other docs** listed above.
- [ ] **Step 4: Run** `npx vitest run zumi-bot-server/shared/tests/repoDocs.test.ts` and `npm test`. Expected: PASS (`CLAUDE.md` under 16 KB).
