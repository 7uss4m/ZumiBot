# Website Embed Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the owner embed a Claude agent on a website with a `<script>` tag; visitors chat with it under a read-only folder, tool lock and spend caps, and the owner can read and jump into those chats.

**Architecture:** Visitor chats are ordinary stored chats tagged `ChatMeta.embed`. A cookieless, VPS-only HTTP handler (`/api/embed/*`, routed before the gate like `/api/peer/`) turns visitor messages into `ChatService.send` turns whose run options are forced by `core/embeds/embedRun.ts`. A small plain-DOM widget (`embed.js`, its own Vite build) talks to those routes over POST + SSE.

**Tech Stack:** Node 22, TypeScript, vitest, Vite, React 19 (settings and sidebar only), the `claude` CLI.

**Spec:** `docs/superpowers/specs/2026-12-09-website-embed-design.md` (read it first; this plan argues from it).

**Commits:** the owner's global rule is "never commit unless explicitly instructed". Each task ends with a *stage* step; commit only when the owner says so.

## Global Constraints

- VPS only: every `/api/embed/*` route answers 404 when `ctx.config.mode !== 'vps'`. Settings › Website shows "Needs a VPS or Tailscale-served server" on Local.
- Claude agents only (engine `claude`); any other engine refuses with "Website embeds need a Claude agent".
- Agent tools: exactly `Read`, `Grep`, `Glob`, held to the embed's folder by the file guard (read roots `[folder]`, no write roots, fail closed). No MCP, plugins, skills, hooks from the loadout, memory, `--add-dir`.
- Never `--dangerously-skip-permissions`, `bypassPermissions` or `dontAsk`. Every other tool is denied by ZumiBot without a card; audit decision `{ kind: 'deniedByZumiBot', why: 'embed' }`.
- No approval card, question card or plan card is ever pushed for an embed chat.
- Visitor text out passes `scrubOutbound` (`core/channels/channelScrub.ts`) with the server's vault values.
- Defaults: 20 messages / 10 min per IP; per visitor 30 messages and $0.50 per day; text 1..2000 chars; body ≤ 8 KB; turn ≤ 120 s; 3 embed turns at once server-wide, 20 waiting; 3 queued per chat; visitor chat expires after 30 days idle; history page 50.
- Visitor-facing copy (exact):
  - cap: `The assistant isn't available right now. Please try again later.`
  - busy: `We're busy right now, please try again in a minute.`
  - timeout: `Sorry, that took too long.`
  - error: `Sorry, something went wrong. Please try again.`
  - human asked: `We've let the team know.`
  - denied tool (to the agent): `Not available here`
- `publicKey`: `pk_` + 22 url-safe random chars. `visitorId`: 22 url-safe chars. Logs show only the first 4 chars of either.
- Origins: exact `https://host[:port]`, 1..20; `http://localhost:<port>` only when `devEnv().ZUMIBOT_TEST_EMBED_HTTP === '1'`.
- Embed spend never counts toward the agent's own `dailySpendCap:` (owner's decision).
- `embeds.json` lives in the data dir, is in Backup, is never synced.
- A cap hit mid-turn stops the turn (no `pauseCap`) and lifts by itself the next day (`AppSettings.timeZone`).
- Agent text reaches the visitor only as each turn's final text; while a turn runs the SSE sends `typing`.
- Docs: new `docs/architecture/website-embed.md` (< 16 KB), index line in `CLAUDE.md`, `embeds.json` in `data.md`, a user page in `zumi-bot-docs/`.

## Review Focus

1. **Visitor sends while a turn runs and the chat already has 3 queued** → 429 with the busy copy, nothing stored. (Task 7 test `refuses a fourth queued message`.)
2. **Embed disabled, deleted, or key rotated while a widget's SSE is open** → stream ends with `event: closed`, widget shows the cap copy and disables input; old key's `POST` is 404. (Task 8 test `closes open streams when the embed goes away`.)
3. **The embed's agent is renamed or deleted** → rename follows (agents rename pass); delete leaves the embed `enabled: false` with `agentMissing: true` and visitors get the cap copy. (Task 2 test `renameAgent moves embeds`, Task 9 test `agent deleted disables embed`.)
4. **The embed's folder was moved or deleted** → turn is refused before spawn, visitor gets the error copy, the owner's chat shows the reason. (Task 4 test `missing folder refuses the run`.)
5. **Server restarts mid-turn** → on reconnect `history` shows the visitor's message and the error copy in place of the lost reply; no tool text leaks from the error item. (Task 5 test `error items become the generic error copy`.)

---

## Phase 1 — Embeds, locked runs, public routes, widget, guards

### Task 1: Shared embed types and validation

**Files:**
- Create: `zumi-bot-server/shared/src/embeds.ts`
- Test: `zumi-bot-server/shared/tests/embeds.test.ts`

**Interfaces:**
- Produces:
  - `interface Embed` exactly as the spec's "Embed definition", plus `agentMissing?: true`.
  - `type EmbedInput = Omit<Embed, 'id' | 'publicKey' | 'createdAt' | 'agentMissing'>`
  - `parseEmbedInput(raw: unknown, o: { httpLocalhost: boolean }): EmbedInput` — throws `Error` with a field-named message.
  - `EMBED_DEFAULTS = { visitorDailyCapUsd: 0.5, visitorDailyMessages: 30, ipWindowMs: 600_000, ipMax: 20, textMax: 2000, bodyMax: 8192, turnMs: 120_000, running: 3, waiting: 20, chatQueue: 3, idleMs: 30 * 86_400_000, historyPage: 50 } as const`
  - `EMBED_COPY` with the six visitor strings from Global Constraints (keys `cap`, `busy`, `timeout`, `error`, `humanAsked`, `denied`).
  - `isPublicKey(s: unknown): s is string` (`/^pk_[A-Za-z0-9_-]{22}$/`), `isVisitorId(s: unknown): s is string` (`/^[A-Za-z0-9_-]{22}$/`), `shortId(s: string): string` (first 4 chars).
  - `interface VisitorItem { id: string; role: 'visitor' | 'agent' | 'support'; text: string; at: number }`

- [ ] **Step 1: Write failing tests** — `parseEmbedInput`: accepts a full valid input; rejects origin `http://acme.com` (message contains `origins`); accepts `http://localhost:5173` only with `httpLocalhost: true`; rejects 0 and 21 origins; rejects a path in an origin (`https://acme.com/x`); rejects a relative folder; `dailyCapUsd` follows `parseSpendCap` (0 rejected, 10001 rejected); fills `visitorDailyCapUsd` 0.5 and `visitorDailyMessages` 30 when absent; rejects `color` not `#rrggbb`. `isPublicKey('pk_' + 'a'.repeat(22))` true, with 21 chars false. `shortId('abcdef')` = `'abcd'`.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/shared/tests/embeds.test.ts` — expect FAIL (module missing).
- [ ] **Step 3: Implement** in `shared/src/embeds.ts`; reuse `parseSpendCap` from `shared/src/spendCaps.ts`; origins normalised with `new URL(o).origin === o`.
- [ ] **Step 4: Run** the same command — PASS.
- [ ] **Step 5: Stage** `git add zumi-bot-server/shared/src/embeds.ts zumi-bot-server/shared/tests/embeds.test.ts`

### Task 2: Embed store

**Files:**
- Create: `zumi-bot-server/backend/src/core/embeds/embedStore.ts`
- Test: `zumi-bot-server/backend/tests/core/embeds/embedStore.test.ts`

**Interfaces:**
- Consumes: Task 1 types.
- Produces: `class EmbedStore` with `constructor(o: { file: string; now(): number; newId(): string; randomKey(): string })`, `load(): Promise<void>`, `list(): Embed[]`, `get(id): Embed | null`, `byKey(publicKey): Embed | null`, `create(input: EmbedInput): Promise<Embed>`, `update(id, input: EmbedInput): Promise<Embed>`, `rotateKey(id): Promise<Embed>`, `remove(id): Promise<void>`, `renameAgent(from, to): Promise<number>`, `markAgentMissing(agent): Promise<number>`, `onChange(fn: (e: Embed | null, id: string) => void): () => void`.

- [ ] **Step 1: Failing tests** — create then `byKey` finds it; `rotateKey` changes the key and old `byKey` returns null; data survives a new store on the same file; `renameAgent('a','b')` returns 1 and `get(id).agent === 'b'` (`renameAgent moves embeds`); `markAgentMissing('a')` sets `enabled: false, agentMissing: true`; a corrupt file loads as empty and is not overwritten until the first write; writes are atomic (temp + rename, same helper other stores use — find with `grep -rn "writeAtomic\|atomicWrite" backend/src/core | head`); `onChange` fires on update and remove (`null`).
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/backend/tests/core/embeds/embedStore.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Stage** both files.

### Task 3: Embed chats

**Files:**
- Modify: `zumi-bot-server/shared/src/types.ts` (`ChatMeta`, after `task?`): `embed?: { embedId: string; visitorId: string; human?: { since: number } } // a website visitor's chat (website-embed.md); absent = a plain chat`
- Create: `zumi-bot-server/backend/src/core/embeds/embedChats.ts`
- Test: `zumi-bot-server/backend/tests/core/embeds/embedChats.test.ts`

**Interfaces:**
- Consumes: `ChatStore` (create/list/get as `ChatService` uses it), `EmbedStore`.
- Produces: `isEmbedChat(meta: Pick<ChatMeta, 'embed'> | null | undefined): boolean`; `class EmbedChats` with `chatFor(embed: Embed, visitorId: string): Promise<ChatMeta>` (find newest non-archived chat for the pair whose `updatedAt` is within `idleMs`, else create one with `agentName: embed.agent`, `cwd: embed.folder`, title `` `${embed.name} · visitor ${shortId(visitorId)}` ``) and `existing(embed, visitorId): Promise<ChatMeta | null>` (same match, never creates).

- [ ] **Step 1: Failing tests** — first call creates with the title above; second call returns the same id; a chat idle 31 days gets a new one; an archived one gets a new one; two visitors get two chats; `existing` never creates.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** (keep an in-memory index `embedId:visitorId → chatId`, rebuilt from the store at load). **Step 4: Run** — PASS. **Step 5: Stage.**

### Task 4: Locked-down run options

**Files:**
- Create: `zumi-bot-server/backend/src/core/embeds/embedRun.ts`
- Modify: `zumi-bot-server/backend/src/core/chat/chatService.ts` (`ChatServiceDeps`, spawn spec assembly near the `disallowedToolsFor` calls and the `isolation.runFor` block, `permissionRequest` case)
- Create: `zumi-bot-server/e2e/embedProbe.mjs`; Modify: root `package.json` (`"probe:embed": "node zumi-bot-server/e2e/embedProbe.mjs"`)
- Test: `zumi-bot-server/backend/tests/core/embeds/embedRun.test.ts`, `zumi-bot-server/backend/tests/core/chatService.embed.test.ts`

**Interfaces:**
- Consumes: `fileGuardCommand`, `encodeRoots`, `FILE_TOOLS_MATCHER` from `core/isolation/fileGuard.ts`; Task 1 `EMBED_DEFAULTS`.
- Produces:
  - `EMBED_TOOLS = ['Read', 'Grep', 'Glob'] as const`
  - `interface EmbedRunSpec { folder: string; extraArgs: string[]; disallowedTools: string[]; appendSystemPrompt: string; turnMs: number }`
  - `embedRunSpec(e: Embed, o: { origin: string; guardCommand: (roots: GuardRoots) => string; allTools: readonly string[] }): EmbedRunSpec`
  - `ChatServiceDeps.embedRun?(chatId: string): Promise<EmbedRunSpec | null>` — when it returns a spec, the turn uses the spec's args **instead of** the agent's loadout (`disallowedToolsFor`, extensions, memory, add-dirs), runs with `cwd = spec.folder`, skips `isolation.runFor` unless the agent's level is `container` (then container as usual, plus the spec), stops the turn after `turnMs` with the timeout copy as its error, refuses before spawn when `folder` does not exist (`missing folder refuses the run`).
  - In the `permissionRequest` case: an embed chat's request for any tool is answered with a deny (`EMBED_COPY.denied`) and `tap?.decided(id, { kind: 'deniedByZumiBot', why: 'embed' })`; nothing is pushed. `AskUserQuestion` and `ExitPlanMode` likewise. Add `'embed'` to the decision `why` union in `shared/src/audit*.ts`.

- [ ] **Step 1: Failing unit tests (`embedRun.test.ts`)** — `extraArgs` contains `--allowedTools` followed by `Read`, `Grep`, `Glob`; contains `--strict-mcp-config` and `--mcp-config` with `{"mcpServers":{}}`; `disallowedTools` equals `allTools` minus the three; `extraArgs` includes one `--settings` whose JSON has a `PreToolUse` hook on `FILE_TOOLS_MATCHER` running `guardCommand({ read: [folder], write: [] })`; `appendSystemPrompt` contains the origin.
- [ ] **Step 2: Failing service tests (`chatService.embed.test.ts`, fake runner from `backend/tests/fixtures/`)** — run args for an embed chat contain no agent extension args; a `permissionRequest` for `Bash` is answered deny with no `chats:push` card; an `AskUserQuestion` request is denied without a question card; a non-embed chat in the same service still gets its card; folder missing → turn error, no spawn; a run past `turnMs` (fake clock) is stopped with `EMBED_COPY.timeout`.
- [ ] **Step 3: Run** both — FAIL. **Step 4: Implement.** Take `allTools` from the CLI tool list ZumiBot already keeps (`grep -rn "BUILTIN_TOOLS\|builtinTools" backend/src shared/src`); if none exists, add it to `embedRun.ts` and let the probe keep it honest. **Step 5: Run** — PASS.
- [ ] **Step 6: Probe** — `embedProbe.mjs` runs the real CLI with `embedRunSpec` args in a temp folder holding `a.md`, asks it to (1) read `a.md`, (2) run `ls` with Bash, (3) read `/etc/hostname`, (4) fetch a URL; exits non-zero unless (1) succeeds and (2)-(4) are blocked (denied request or guard exit 2). Run `npm run probe:embed`; expected `embed probe: ok`. Add a line to `docs/architecture/e2e.md` (run after each Claude Code update).
- [ ] **Step 7: Stage.**

### Task 5: Visitor view

**Files:**
- Create: `zumi-bot-server/backend/src/core/embeds/visitorView.ts`
- Test: `zumi-bot-server/backend/tests/core/embeds/visitorView.test.ts`

**Interfaces:**
- Produces: `visitorItems(items: ChatItem[], scrub: (t: string) => string): VisitorItem[]` and `turnRunning(meta: ChatMeta): boolean`.

- [ ] **Step 1: Failing tests** — user items become `visitor`; `by: 'support'` user items become `support`; of an agent turn with text → tool → text, only the last text appears (`hides narration`); tool rows, thoughts, cards, cost and system items never appear; an error item becomes `EMBED_COPY.error` (`error items become the generic error copy`); a turn still running contributes nothing; scrub is applied to agent and support text; order kept.
- [ ] **Step 2–4:** run FAIL → implement (find item kinds in `shared/src/types.ts` `ChatItem`) → PASS. **Step 5: Stage.**

### Task 6: Limits and the server-wide gate

**Files:**
- Create: `zumi-bot-server/backend/src/core/embeds/embedLimits.ts`
- Test: `zumi-bot-server/backend/tests/core/embeds/embedLimits.test.ts`

**Interfaces:**
- Consumes: `createLimiter` (`auth/rateLimit.ts`), `dayOf` (spend caps), Task 1 defaults.
- Produces:
  - `type LimitRefusal = { status: 400 | 404 | 429; copy: string; until?: number }`
  - `class EmbedLimits` with `check(o: { embed: Embed; visitorId: string; ip: string | null; text: string; now: number }): LimitRefusal | null` (order: length → IP → visitor messages → visitor $ → embed tripped), `counted(embedId, visitorId, now)`, `spent(embedId, visitorId, usd, now)`, `trip(embedId, now)`, `tripped(embedId, now): boolean`, `visitorSpend(embedId, visitorId, now): number`, `embedSpend(embedId, now): number`.
  - `class EmbedGate` with `run<T>(fn: () => Promise<T>): Promise<T> | 'busy'` (3 running, 20 FIFO waiting, else `'busy'`).

- [ ] **Step 1: Failing tests** — 2001 chars → 400; 21st message from one IP inside 10 min → 429 with `until`; `ip: null` skips the IP check; 31st visitor message that day → 429 cap copy; visitor spend ≥ 0.5 → 429; tripped embed → 429 until next day start in the given time zone, then clear; the gate runs 3 at once, queues the 4th..23rd in order, returns `'busy'` for the 24th.
- [ ] **Step 2–4:** FAIL → implement → PASS. **Step 5: Stage.**

### Task 7: Embed service (send, history, stream, caps)

**Files:**
- Create: `zumi-bot-server/backend/src/core/embeds/embedService.ts`
- Modify: `zumi-bot-server/backend/src/core/caps/spendCaps.ts` and `core/usage/usageService.ts` (skip embed chats in `agentSpend` and in an agent's live estimates; route an embed chat's live spend to `EmbedService.onSpend`)
- Test: `zumi-bot-server/backend/tests/core/embeds/embedService.test.ts`, extend `backend/tests/core/caps/spendCaps.test.ts`

**Interfaces:**
- Consumes: Tasks 2, 3, 5, 6; `ChatService.send`, `ChatService.stop`, `ChatStore.items`, `chats:push` events.
- Produces: `class EmbedService` with
  - `post(o: { key: string; visitorId: string; text: string; clientId: string; ip: string | null; origin: string }): Promise<{ status: 202; messageId: string } | LimitRefusal>`
  - `history(key, visitorId, origin): Promise<VisitorItem[] | null>`
  - `subscribe(key, visitorId, origin, send: (ev: { type: 'item'; item: VisitorItem } | { type: 'typing' | 'idle' | 'closed' }) => void): (() => void) | null`
  - `askHuman(key, visitorId, origin): Promise<boolean>`
  - `onSpend(chatId, usd)`: adds to visitor and embed totals; at the embed's `dailyCapUsd` trips it and stops every running turn of that embed; at a visitor's cap stops that visitor's turn; the stopped turn's error item reads `EMBED_COPY.cap`.
  - Every method first resolves `byKey(key)`, checks `enabled` and `origin ∈ origins`, else returns 404/null.

- [ ] **Step 1: Failing tests** — `post` stores the message and calls `send` inside the gate; a fourth message while a turn runs and 3 wait → 429 busy (`refuses a fourth queued message`); wrong origin → 404; disabled → 404; `subscribe` gets `typing` at turn start, one `item` with the final text at the end, `idle` after; a scrubbed vault value never appears in an `item`; `onSpend` crossing `dailyCapUsd` stops the turn and trips the embed (next `post` → 429 cap copy); spendCaps test: `agentSpend` leaves out a chat with `embed`, so a $5 embed turn does not trip an agent with `dailySpendCap: 1`.
- [ ] **Step 2–4:** FAIL → implement → PASS. **Step 5: Stage.**

### Task 8: Public HTTP routes

**Files:**
- Create: `zumi-bot-server/backend/src/http/embed.ts`
- Modify: `zumi-bot-server/backend/src/http/server.ts` (`AppServerOptions.embed?`, route `/embed.js` and `/api/embed/` before the gate, next to `PEER_PREFIX`)
- Test: `zumi-bot-server/backend/tests/http/embed.test.ts`

**Interfaces:**
- Consumes: Task 7 `EmbedService`; `tests/http/helpers.ts`.
- Produces: `createEmbedHandler(o: { service: EmbedService; mode: 'vps' | 'local'; clientIp(req): string | null; webDir: string }): (req, res, path: string) => Promise<void>`; routes exactly as the spec table (`config`, `messages`, `history`, `stream`, `human`), plus `OPTIONS` preflight; CORS `Access-Control-Allow-Origin: <origin>`, `Vary: Origin`, `Access-Control-Allow-Methods: GET, POST`, `Access-Control-Allow-Headers: Content-Type`, no credentials header; SSE with `Content-Type: text/event-stream`, a `: ping` every 25 s. `GET /embed.js` served from `webDir` with `Cache-Control: public, max-age=300` and `Cross-Origin-Resource-Policy: cross-origin`.

- [ ] **Step 1: Failing tests** — `mode: 'local'` → every route 404; allowed origin gets CORS headers echoing it; other origin → 404 with no CORS header; no cookie needed; body > 8 KB → 413; bad `visitorId` → 400; `stream` emits `event: item` and ends with `event: closed` when the embed is disabled or its key rotated (`closes open streams when the embed goes away`); `/embed.js` served without a session; a session cookie sent along is ignored (not read).
- [ ] **Step 2–4:** FAIL → implement (reuse `clientIp` the way sign-in reads `X-Forwarded-For`; find in `auth/guard.ts`) → PASS. **Step 5: Stage.**

### Task 9: Wiring, RPC and API

**Files:**
- Create: `zumi-bot-server/backend/src/wiring/embeds.ts`, `zumi-bot-server/backend/src/rpc/handlers/embedsHandlers.ts`
- Modify: `backend/src/app.ts` (one `wireEmbeds` call; pass `embed` to `createAppServer`; `embedRun` dep to ChatService), `backend/src/core/agents/agentsSync.ts` (rename → `EmbedStore.renameAgent`; delete → `markAgentMissing`), `shared/src/types.ts` (`ZumiBotApi.embeds`), `frontend/src/net/api.ts`, backup file list (`core/backup/`), `docs/architecture/wiring.md`
- Test: `backend/tests/rpc/embedsHandlers.test.ts`, `backend/tests/wiring/embeds.test.ts`

**Interfaces:**
- Produces: `ZumiBotApi.embeds: { list(): Promise<EmbedView[]>; save(id: string | null, input: EmbedInput): Promise<EmbedView>; remove(id: string): Promise<void>; rotateKey(id: string): Promise<EmbedView>; status(): Promise<EmbedHostStatus> }` where `EmbedView = Embed & { scriptTag: string; spentTodayUsd: number; trippedToday: boolean }` and `EmbedHostStatus = { mode: 'vps' | 'local'; origin: string | null; warnings: Array<'tailnet' | 'internalTls' | 'noProxyIp'> }` (in `shared/src/embeds.ts`). RPC names `embeds:list|save|remove|rotateKey|status`. `scriptTag` = `<script src="${origin}/embed.js" data-embed="${publicKey}" async></script>`.
- `wireEmbeds(ctx, needs: { chats: ChatService; store: ChatStore; vaultScrub(): (t: string) => string; agents: Pick<AgentStore, 'get'>; notify: NotifyService })` returns `{ handler, service, embedRun, store }`.

- [ ] **Step 1: Failing tests** — `save` rejects a non-Claude agent with `Website embeds need a Claude agent`; `save` on Local throws `Needs a VPS or Tailscale-served server`; `status` warns `tailnet` for `https://box.tail1234.ts.net:8443`; deleting the agent through agentsSync disables the embed (`agent deleted disables embed`); `embeds.json` is in the backup list and not in the sync list.
- [ ] **Step 2–4:** FAIL → implement → PASS. Run `npm run typecheck`. **Step 5: Stage.**

### Task 10: Owner-only guard

**Files:**
- Create: `zumi-bot-server/backend/src/rpc/embedGuard.ts`
- Modify: where handlers are assembled for the hub (`backend/src/rpc/handlers/deps.ts` or `app.ts` — the map passed to `createHub`); automations, Jev, recall, autopilot, Night Shift, routines, workflows, coach inputs; Mission Control, Fleet, `#` refs, sidebar lists (server side filters)
- Test: `zumi-bot-server/backend/tests/rpc/embedGuard.test.ts`

**Interfaces:**
- Produces: `EMBED_ALLOWED = new Set(['chats:send', 'chats:archive', 'chats:unarchive', 'chats:markRead', 'chats:markUnread', 'chats:mute', 'chats:rename', 'chats:delete', 'chats:get', 'chats:items', 'chats:stop'])` (adjust names to the real ones; same intent) and `guardEmbedChats(handlers: Record<string, Fn>, isEmbed: (chatId: string) => boolean): Record<string, Fn>` — wraps every method whose first argument is a chat id and refuses with `Not available in a website chat` unless allowed. `chats:send` on an embed chat is allowed only to enter human mode (Task 13); until Task 13 lands it refuses.

- [ ] **Step 1: Failing test** — builds the real handler map, lists every method whose first parameter is named `chatId` (read the handler sources' args checks in `rpc/args.ts`), and asserts each one either is in `EMBED_ALLOWED` or throws `Not available in a website chat` for an embed chat id; a plain chat id passes through unchanged. Further tests: an embed chat never appears in `recall` results, Jev inputs, Mission Control, Fleet, the `#` list or the automations feed.
- [ ] **Step 2–4:** FAIL → implement → PASS. **Step 5: Stage.**

### Task 11: The widget (`embed.js`)

**Files:**
- Create: `zumi-bot-server/frontend/vite.embed.config.ts` (like `vite.sw.config.ts`: `lib` iife, `fileName: () => 'embed.js'`), `frontend/src/embed/main.ts` (DOM, closed shadow root), `frontend/src/embed/renderText.ts`, `frontend/src/embed/stream.ts`, `frontend/src/embed/visitor.ts`
- Modify: `frontend/package.json` build script (add the third build), `backend` static serving list if `/embed.js` needs it
- Test: `zumi-bot-server/frontend/tests/embed/renderText.test.ts`, `stream.test.ts`, `visitor.test.ts`

**Interfaces:**
- Produces: `renderText(text: string): Node[]`-free pure form `toParts(text: string): Array<{ kind: 'text' | 'link' | 'code' | 'block'; value: string }>` (links http/https only); `nextDelay(attempt: number): number` (1 s doubling to 30 s, ±20% jitter given a random fn); `visitorIdFrom(storage: Pick<Storage, 'getItem' | 'setItem'>, random: () => string): string`.
- Widget behaviour per spec: bubble bottom-right, header title, greeting bubble (client only), history on open, POST then SSE, typing dots, "Talk to a person", "Powered by ZumiBot" → `https://zumibot.run`, light/dark from `prefers-color-scheme`, accent from config, input disabled with the cap copy on a 429 (`until`) or `event: closed`.

- [ ] **Step 1: Failing tests** — `toParts('<img src=x onerror=1>')` returns one `text` part with the raw string (it is set via `textContent`, never `innerHTML`); `javascript:` links stay text; fenced code becomes `block`; `nextDelay(10)` ≤ 36 000; `visitorIdFrom` reuses a stored valid id and replaces an invalid one.
- [ ] **Step 2–4:** FAIL → implement → PASS. **Step 5:** `npm run build:server`; check `zumi-bot-server/backend/dist/web/embed.js` exists and is under 40 KB. **Step 6: Stage.**

### Task 12: Settings › Website and the sidebar section

**Files:**
- Create: `frontend/src/components/WebsiteSettings.tsx`, `frontend/src/state/embeds.ts`
- Modify: `frontend/src/components/Settings.tsx` (new pane), `frontend/src/components/Sidebar.tsx` (a **Website** section; embed chats out of every other list), `docs/architecture/ui.md`
- Test: `frontend/tests/state/embeds.test.ts`

**Interfaces:**
- Consumes: `api.embeds` (Task 9).
- Produces: `splitEmbedChats(chats: ChatSummary[]): { plain: ChatSummary[]; website: ChatSummary[] }` (website newest activity first); `embedFormErrors(input: Partial<EmbedInput>): Record<string, string>` (client mirror of `parseEmbedInput` messages).
- Pane: list of embeds (name, agent, today's spend / cap, on/off), editor (agent picker limited to Claude agents, folder picker, origins list, caps, greeting, title, color), copy-tag button, rotate key (confirm), delete (confirm), host warnings from `status()`, the one-line notes "Runs on this server's Claude login; visitors share its usage limits" and "Don't point it at anything secret: visitors can ask the agent to read any file in this folder."

- [ ] **Step 1: Failing tests** for the two state functions. **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Verify in the browser preview (VPS-mode dev server, `ZUMIBOT_TEST_EMBED_HTTP=1`): create an embed, copy its tag, load a local test page with the tag, send a message, see the chat under **Website**. Screenshot.
- [ ] **Step 6: Stage.**

---

## Phase 2 — Jump-in

### Task 13: Human mode and hand back

**Files:**
- Create: `zumi-bot-server/backend/src/core/embeds/humanMode.ts`
- Modify: `embedService.ts`, `embedGuard.ts` (`chats:send` on an embed chat → human send), chat view composer banner (`frontend/src/components/` composer file; find with `grep -l "Composer" frontend/src/components`), `shared/src/types.ts` (`ChatItem` user item `by?: 'support'`), RPC `chats:handBack`
- Test: `backend/tests/core/embeds/humanMode.test.ts`, extend `embedService.test.ts`

**Interfaces:**
- Produces: `handBackContext(items: ChatItem[], since: number): string | null` — the exchange since `since` as `Earlier, the support team said: …` lines (visitor and support lines, in order), null when empty; `HumanMode.ownerSend(chatId, text)` (stop a running turn, set `embed.human = { since: now }`, store a user item `by: 'support'`, push to the visitor's SSE); `HumanMode.handBack(chatId)` (clears `human`); `EmbedService.post` in human mode stores the message, notifies, runs no turn; the first agent turn after hand back gets `handBackContext` prepended to the visitor's text.

- [ ] **Step 1: Failing tests** — owner send stops a running turn and no agent turn starts; visitor message in human mode starts no turn; the visitor's SSE gets a `support` item; after `handBack`, the next turn's stdin starts with `Earlier, the support team said:`; the context is added only once; `handBackContext` with no messages returns null.
- [ ] **Step 2–4:** FAIL → implement → PASS. **Step 5:** browser check: reply from the owner shows as "Support team" in the widget; Hand back restores agent replies. **Step 6: Stage.**

---

## Phase 3 — Notifications, Usage, docs

### Task 14: Notifications and Usage breakdown

**Files:**
- Modify: `backend/src/core/notify/notifyService.ts` (events `embedNew`, `embedHuman`, `embedCap`), `embedService.ts`, `core/usage/usageService.ts` + `frontend/src/components/UsageView.tsx` ("Website" breakdown by embed per day), `docs/architecture/notifications.md`, `docs/architecture/usage.md`
- Test: extend `backend/tests/core/notify/notifyService.test.ts`, `backend/tests/core/usage/usageService.test.ts`

- [ ] **Step 1: Failing tests** — first visitor message notifies once (`New website chat: <embed name>`); a second message does not; `askHuman` notifies (`A visitor asked for a person: <embed name>`); a cap trip notifies once per embed per day; a muted chat sends no push; Usage returns per-embed daily cost and those costs are absent from the agent's own row.
- [ ] **Step 2–4:** FAIL → implement → PASS. **Step 5: Stage.**

### Task 15: E2E and documentation

**Files:**
- Create: `zumi-bot-server/e2e/embed.e2e.mjs`, `docs/architecture/website-embed.md`, `zumi-bot-docs/src/content/docs/<section>/website-embed.md` (match the docs site's layout)
- Modify: `CLAUDE.md` (index line: `- [Website embed](docs/architecture/website-embed.md): core/embeds/, http/embed.ts, embed.js, WebsiteSettings.tsx`), `docs/architecture/data.md` (`embeds.json`), `docs/architecture/e2e.md`, root `package.json` (`"e2e:embed"`), `CHANGELOG.md` unreleased section

- [ ] **Step 1:** `embed.e2e.mjs` — starts a VPS-mode test server with a fake claude from `backend/tests/fixtures/`, creates an embed by RPC, posts as a visitor from an allowed origin, reads the reply over SSE, checks a wrong origin is 404, posts 31 messages and sees the cap copy, owner sends and the visitor sees `support`.
- [ ] **Step 2: Run** `npm run e2e:embed` — PASS. Run `npm test`, `npm run typecheck`, `npm run lint` — all clean; `repoDocs.test.ts` passes (doc < 16 KB).
- [ ] **Step 3: Stage.** Ask the owner whether to commit.
