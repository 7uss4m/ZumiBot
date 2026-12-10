# Scoped Invites Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the owner send an invite link that lets a guest chat in one chat, one room, or with one agent, and reach nothing else on the server.

**Architecture:** An invite store like the share links' (`core/share/`), a `/invite/<token>` route before the gate that sets a `cb_guest` cookie, and a second `createHub` on `/guest/ws` whose handler map is a small `guest:*` allowlist. Every guest handler and the event filter go through one pure `inScope` check, and items through one pure `forGuest` strip. The guest page is a second Vite entry.

**Tech Stack:** Node 22, TypeScript, `ws`, vitest, React 19, Vite.

**Spec:** `docs/superpowers/specs/2026-12-09-scoped-invites-design.md`

## Global Constraints

- No commits unless the user asks (user rule). Each task ends with a green test run, not a commit.
- The main `/ws`, `createGate` and every owner route stay as they are: `cb_guest` is never accepted there.
- Token: 32 random bytes, base64url (43 chars). Store only `sha256(token)` hex. The token appears in exactly two places: the `/invite/<token>` path and the `cb_guest` cookie. Never in logs, errors or RPC results other than `invites:create`'s one-time return.
- TTLs: `1h`, `1d`, `7d`, `30d` (reuse `ShareTtl`, `isShareTtl`, `SHARE_TTL_MS` from `shared/src/share.ts`). No "never".
- `INVITE_MAX = 50` live invites. `GUEST_CHATS_MAX = 20` chats per agent invite. Guest name 1–40 chars after trim, no control characters.
- Default spend cap in the dialog: `5` (USD). Empty = no cap.
- Cookie: `cb_guest=<token>; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=<seconds to expiresAt>`.
- 404 body for any bad/expired/revoked invite path or guest page: `This link has expired or was revoked.` (same as share links).
- Guest close on revoke/expiry: `CLOSE_SIGNED_OUT` (`shared/src/rpc.ts`).
- VPS mode only: in `local` mode `invites:create` throws `Invites need a server reachable from the internet (VPS mode)`.
- Run tests from the repo root: `npx vitest run <file>`; at the end `npm test`, `npm run typecheck`, `npm run lint`.
- Worktree: link `@zumibot/*` packages first (see memory note "Worktree node_modules") or tests run main's code.

## Spec changes this plan makes

Three spec points are simplified; Task 11 updates the spec to match:
- **Spend cap** is enforced inside `InviteService` from `TurnCost` events (by chat id), not as a new `CapScope` in `core/caps/`. Reaching it stops the running turn and refuses `guest:send` with `This invite reached its spend cap`.
- **Audit**: guest actions are not added to the tool audit log (`AuditRecord` is per tool call). Each stored guest user item carries `guest: {name, invite}`, which is the record.
- **Sidebar**: an agent invite's chats get the guest badge and the `Shared with <name>` chip, but are not moved into a sidebar group named after the guest (the owner can group them by hand).

## Review Focus

1. Agent-scope leak: a guest of `agent:coder` passes the id of one of the owner's own `coder` chats → refused (Task 1 `inScope` test, Task 5 handler test).
2. A deleted chat or renamed/removed agent leaves an invite working → it is revoked and the guest socket closes (Task 3 and Task 7 tests).
3. Revoke while the guest's turn is running → the socket closes at once and no further `chats:push` reaches it; the turn finishes for the owner (Task 4 test).
4. A guest types `/compact` or `/todo x` → sent as plain text, no command runs (Task 5 test).
5. Two tabs on the same invite → both get pushes; revoke closes both (Task 4 test).

---

### Task 1: Shared invite types and pure rules

**Files:**
- Create: `zumi-bot-server/shared/src/invite.ts`
- Modify: `zumi-bot-server/shared/src/types.ts` (user `ChatItem`: add `guest?: { name: string; invite: string }`; `ChatMeta`: add `invite?: string`)
- Test: `zumi-bot-server/shared/tests/invite.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type InviteScope = { kind: 'chat'; chatId: string } | { kind: 'agent'; agent: string }
  export interface Invite { id: string; tokenHash: string; scope: InviteScope; guestName: string; createdAt: number;
    expiresAt: number; spendCapUsd: number | null; spentUsd: number; allowPlans: boolean; revokedAt?: number }
  export interface InviteView extends Omit<Invite, 'tokenHash'> { title: string } // what the owner's list shows
  export interface InviteCreate { scope: InviteScope; guestName: string; ttl: ShareTtl; spendCapUsd: number | null; allowPlans: boolean }
  export interface GuestMe { guestName: string; scope: 'chat' | 'agent'; title: string; expiresAt: number; allowPlans: boolean }
  export interface GuestChat { id: string; title: string; running: boolean; paused: boolean; updatedAt: number }
  export const INVITE_MAX = 50, GUEST_CHATS_MAX = 20, GUEST_NAME_MAX = 40
  export const INVITE_ROUTE = '/invite/', GUEST_PAGE = '/guest', GUEST_WS = '/guest/ws', GUEST_COOKIE = 'cb_guest'
  export const INVITE_GONE_TEXT = 'This link has expired or was revoked.'
  export function isInvite(v: unknown): v is Invite
  export function parseInvitePath(pathname: string): string | null // token or null; same shape rule as parseSharePath
  export function guestName(v: unknown): string // trimmed, throws TypeError('guestName must be 1-40 characters') otherwise
  export function isLive(inv: Invite, now: number): boolean // !revokedAt && expiresAt > now
  export function inScope(inv: Invite, chat: { id: string; invite?: string }): boolean
  export function forGuest(item: ChatItem): ChatItem | null
  export function guestPush(p: ChatPush): GuestPush | null // see step 4
  ```

- [ ] **Step 1: Write failing tests** in `shared/tests/invite.test.ts`:
  - `inScope`: chat scope matches only its `chatId`; agent scope matches `{id:'x', invite: inv.id}` and refuses `{id:'x'}` and `{id:'x', invite:'other'}` (Review Focus 1).
  - `isLive`: false when `revokedAt` set, false at `expiresAt === now`, true before.
  - `guestName`: `'  Ali '` → `'Ali'`; `''`, `'a'.repeat(41)`, `'A\u0007'` throw.
  - `parseInvitePath('/invite/' + 'a'.repeat(43))` → token; `'/invite/x'`, `'/invite/' + 'a'.repeat(43) + '/x'` → null.
  - `forGuest`: user and assistant items kept; a user item keeps `guest`; a tool row → kept with input/output removed (assert `JSON.stringify(out)` contains neither the tool's input string nor its output string); approval card → `{type:'notice', text:'Waiting for the owner to approve a step', ...}` with no command/path; question and plan cards kept; vault card, files/restore, dispatch, side question, to-do, x-ray, process/terminal items, hidden `run` user items → `null`. Build one fixture per `ChatItem` variant in `types.ts` and assert every variant is either in the kept list or returns null, so a new variant added later fails the test until classified.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/shared/tests/invite.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement** `shared/src/invite.ts` with the interfaces above. `forGuest` is a `switch` on `item.type` with an exhaustive `never` default (so typecheck fails on a new variant). The waiting notice reuses whatever notice item shape `types.ts` already has; pick the existing variant, don't add one.
- [ ] **Step 4: Implement `guestPush`** with `export type GuestPush = { chatId: string; kind: 'delta'; text: string; thought?: true } | { chatId: string; kind: 'items'; items: ChatItem[]; clearStreaming: boolean } | { chatId: string; kind: 'waiting'; waiting: boolean } | { chatId: string; kind: 'chat'; chat: GuestChat }`. Mapping: `delta` → same (drop `agent`); `items` → items through `forGuest`, nulls dropped; `approvals` → `waiting: pending > 0`; `meta` → `chat` built from title/running/paused/updatedAt only; `peerAsk` → null. Add tests for each mapping, including that `meta`'s `cwd`/session ids never appear in the output.
- [ ] **Step 5: Run** the test file and `npm run typecheck` → PASS.

### Task 2: Invite store

**Files:**
- Create: `zumi-bot-server/backend/src/core/invites/inviteStore.ts`
- Test: `zumi-bot-server/backend/tests/core/invites/inviteStore.test.ts`

**Interfaces:**
- Consumes: `Invite`, `isInvite`, `isLive`, `INVITE_MAX` (Task 1); `writeFileAtomic` (`core/fsutil`).
- Produces:
  ```ts
  export const INVITES_FILE = 'invites.json'
  export class InviteStore {
    constructor(dataDir: string, o?: { now?: () => number; log?: (line: string) => void })
    load(): Promise<void>
    create(i: Omit<Invite, 'id' | 'tokenHash' | 'createdAt' | 'spentUsd'>): Promise<{ invite: Invite; token: string }>
    byToken(token: string): Invite | null      // live only; sha256 compare
    get(id: string): Invite | null              // live only
    list(): Invite[]                            // live, newest first
    revoke(id: string): Promise<boolean>
    revokeWhere(pred: (i: Invite) => boolean): Promise<string[]> // ids revoked
    addSpend(id: string, usd: number): Promise<Invite | null>
    sweep(): Promise<void>                      // drops expired, and revoked older than 24h
  }
  ```

- [ ] **Step 1: Write failing tests** (temp dir, fake `now`): create returns a 43-char token and the file holds only `tokenHash` (assert the raw file text does not contain the token); file mode `0o600`; `byToken` works and fails for a wrong token and after expiry; revoke makes `byToken`/`get` null; 51st create throws `Too many live invites (50)`; unreadable file → `list()` empty and log line `invites: file was not readable, every invite is off`; `sweep` drops expired; `addSpend` accumulates.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement**, mirroring `ShareStore` (in-memory map, write queue, `writeFileAtomic`). `byToken` hashes with `createHash('sha256')` and looks up by hash (map keyed by hash as a second index).
- [ ] **Step 4: Run** → PASS.

### Task 3: Invite service

**Files:**
- Create: `zumi-bot-server/backend/src/core/invites/inviteService.ts`
- Test: `zumi-bot-server/backend/tests/core/invites/inviteService.test.ts`

**Interfaces:**
- Consumes: `InviteStore` (Task 2).
- Produces:
  ```ts
  export interface InviteDeps {
    store: InviteStore
    mode: 'vps' | 'local'
    chatTitle(chatId: string): Promise<string | null>   // null = no such chat
    agentExists(name: string): boolean
    closeGuest(inviteId: string): void                  // guest hub closeSession
    stopChat(chatId: string): Promise<void>
    chatsOf(inviteId: string): Promise<string[]>         // chat ids with meta.invite === id
  }
  export class InviteService {
    constructor(d: InviteDeps)
    create(o: InviteCreate): Promise<{ invite: InviteView; token: string }>
    list(filter?: InviteScope): Promise<InviteView[]>
    revoke(id: string): Promise<void>
    chatRemoved(chatId: string): Promise<void>
    agentGone(name: string): Promise<void>               // removed or renamed away
    turnCost(c: TurnCost, prevUsd: number): Promise<void> // adds the delta to the owning invite; at cap → stopChat
    overCap(inv: Invite): boolean
    owning(chat: { id: string; invite?: string }): Invite | null // the live invite whose scope covers this chat, if any
  }
  ```

- [ ] **Step 1: Write failing tests:** create in `local` throws the Global Constraints text; create for a missing chat throws `This chat no longer exists`, for a missing agent `No agent named <name>`; `revoke` calls `closeGuest(id)`; `chatRemoved(c)` revokes chat-scope invites for `c` and calls `closeGuest`; `agentGone('coder')` revokes `agent:coder` invites (Review Focus 2); `turnCost` with cap 1 adds deltas (`usd - prevUsd`) only for chats the invite owns and calls `stopChat` once spent ≥ cap; `overCap` false with `spendCapUsd: null`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.

### Task 4: Guest hub with filtered events

**Files:**
- Create: `zumi-bot-server/backend/src/rpc/guestHub.ts`
- Test: `zumi-bot-server/backend/tests/http/guestHub.test.ts` (use `tests/http/helpers.ts` sockets like `hub.test.ts`)

**Interfaces:**
- Consumes: `createHub`, `ConnHandlers` (`rpc/hub.ts`); `guestPush`, `inScope` (Task 1); `createItemsFeed` (`rpc/itemsFeed.ts`).
- Produces:
  ```ts
  export interface GuestHub {
    attach(ws: WebSocket, inviteId: string): void
    publishChat(p: ChatPush): Promise<void> // tap on the raw push, before the owner's feed.wire numbers it
    closeSession(inviteId: string): void
    feed: ItemsFeed                        // the guests' own items feed (filtered lists)
    dispose(): void
  }
  export function createGuestHub(o: {
    handlers: ConnHandlers                 // Task 5's map
    isValid(inviteId: string): Promise<boolean>
    invite(id: string): Invite | null
    chatOf(chatId: string): Promise<{ id: string; invite?: string } | null>
  }): GuestHub
  ```
  Session key on the inner hub = invite id. Guests get no broadcast at all: the only way in is `publishChat`, called from `push()` in `wiring/notify.ts` (line ~127) with the raw `ChatPush`, not from `ctx.broadcast` (whose `chats:push` payload is already numbered against the owner's full list). It maps through `guestPush`; an `items` result goes through the guest `feed.wire`; the result is sent as event `guest:push` (`hub.sendTo`) to each connection whose invite `inScope`s the chat. Track connections per invite in a `Map<inviteId, Set<connId>>` filled from `attach` and cleared by `onDisconnect`.

- [ ] **Step 1: Write failing tests:** `publishChat` for an in-scope chat reaches the guest as `guest:push`; one for another chat does not; a `meta` push arrives without `cwd`; the main hub's `broadcast` of `vault:changed` or `chats:push` never reaches a guest socket; an `owner` method name like `chats:list` answers `Unknown method: chats:list`; `closeSession(id)` closes both of two sockets on that invite with `CLOSE_SIGNED_OUT` and a later push reaches neither (Review Focus 3, 5); `isValid` false → closed at the next ping (`pingMs: 20`).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.

### Task 5: Guest handlers (the allowlist) and the guest send path

**Files:**
- Create: `zumi-bot-server/backend/src/rpc/handlers/guestHandlers.ts`
- Modify: `zumi-bot-server/backend/src/rpc/handlers/chatsHandlers.ts` (extract the text-only part of `chats:send` at line ~311 into an exported `sendGuestText` dep, see step 3)
- Modify: the prompt builder that turns a stored user item into the turn's text (find where `from` is prefixed for A→B asks; add the guest prefix next to it)
- Test: `zumi-bot-server/backend/tests/rpc/guestHandlers.test.ts`

**Interfaces:**
- Consumes: `InviteService`, `InviteStore` (Tasks 2–3); `inScope`, `forGuest`, `GuestMe`, `GuestChat`, `GUEST_CHATS_MAX` (Task 1); `GuestHub.feed` (Task 4).
- Produces: `createGuestHandlers(d: GuestHandlerDeps): ConnHandlers` with exactly these keys:
  `guest:me`, `guest:chats`, `guest:newChat`, `guest:items(chatId, before?, until?)`, `guest:send(chatId, text)`, `guest:stop(chatId)`, `guest:answerQuestions(chatId, requestId, answers)`, `guest:answerPlan(chatId, requestId, approve, feedback?)`.
  ```ts
  export interface GuestHandlerDeps {
    invites: InviteService; store: InviteStore; feed: ItemsFeed
    chat(id: string): Promise<ChatMeta | null>
    loadItems(id: string): Promise<ChatItem[]>
    listChats(): Promise<ChatMeta[]>
    createChat(agent: string, invite: string): Promise<ChatMeta>  // scratch folder, meta.invite set
    sendGuestText(chatId: string, text: string, guest: { name: string; invite: string }): Promise<void>
    stop(chatId: string): Promise<void>
    answerQuestions(chatId: string, requestId: string, answers: unknown): Promise<void>
    answerPlan(chatId: string, requestId: string, approve: boolean, feedback?: string): Promise<void>
  }
  ```
  Every handler starts with `const inv = d.store.get(conn.sessionKey)` (null → throw `This invite has ended`) and, for chat-id methods, `inScope(inv, meta)` (else throw `Not found`, the same text as a missing chat, so a guest can't probe ids).

- [ ] **Step 1: Write failing tests** with fake deps:
  - out-of-scope chat id on each chat method → `Not found` (Review Focus 1).
  - `guest:send` text `/compact` and `/todo buy milk` → `sendGuestText` called with the text unchanged and nothing else (Review Focus 4).
  - `guest:send` over cap → `This invite reached its spend cap`; empty text → `text must not be empty`; > 20 000 chars → `text is too long`.
  - `guest:newChat` on a chat invite → `Not allowed`; on agent invite the 21st → `This invite can start at most 20 chats`.
  - `guest:answerPlan` with `allowPlans: false` → `The owner approves plans in this chat`.
  - `guest:items` returns only `forGuest` items (fixture with a tool row's secret input → absent).
  - `guest:me` returns no ids besides what `GuestMe` declares.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement `sendGuestText`** in `chatsHandlers.ts`: same path as `chats:send` for a plain message (`writable`, then the TaskQueue send) but no attachments, picks, steer, reply, command lookup or `splitTodo`, and the stored user item gets `guest`. Keep `chats:send` calling the shared inner function so the two paths can't drift. In the prompt builder, a user item with `guest` is sent to the agent as `[<name>, a guest] <text>`.
- [ ] **Step 4: Implement** `guestHandlers.ts`. **Step 5: Run** the test file and `npx vitest run --project backend -t chats:send` → PASS.

### Task 6: HTTP routes, cookie and the guest upgrade

**Files:**
- Create: `zumi-bot-server/backend/src/http/guest.ts`
- Modify: `zumi-bot-server/backend/src/http/server.ts` (option `guests?: GuestRoutes`; route `/invite/` and `/guest*` before the gate, next to the share branch at line ~102; accept `/guest/ws` in `upgrade` at line ~176)
- Test: `zumi-bot-server/backend/tests/http/guest.test.ts`

**Interfaces:**
- Consumes: `InviteStore.byToken`, `GuestHub.attach`, `createLimiter` (`auth/rateLimit.ts`), `parseCookies`, `clientIp` (`auth/guard.ts`), `GUEST_*`, `INVITE_*` (Task 1).
- Produces:
  ```ts
  export interface GuestRoutes {
    invite(token: string): Invite | null
    hub: Pick<GuestHub, 'attach'>
    webDir: string                       // dist/web: serves guest.html and assets
    originOk(req: IncomingMessage): Promise<boolean>
  }
  export function serveGuest(req, res, r: GuestRoutes, pathname: string): Promise<boolean> // true = handled
  export function guestUpgrade(req, socket, head, r: GuestRoutes, wss: WebSocketServer): Promise<void>
  ```

- [ ] **Step 1: Write failing tests** (`startRig` with `allowGate(false)`):
  - `GET /invite/<good>` → 302 `Location: /guest`, `Set-Cookie` matches every Global Constraints attribute, `Cache-Control: no-store, private`, `Referrer-Policy: no-referrer`.
  - `GET /invite/<bad>` and `/invite/x/y` → 404 with `INVITE_GONE_TEXT`, never a 302 to `/login`.
  - 30 bad tokens from one IP → 429 after the limiter's threshold.
  - `GET /guest` with a good cookie → 200 HTML; without or with a revoked one → 404.
  - `cb_guest` alone on `/` → 302 `/login`; on `/api/attachments/stage` → 401; `/ws` upgrade → closed `CLOSE_SIGNED_OUT`.
  - `/guest/ws` with good cookie and our `Origin` → attached; wrong `Origin` or no cookie → closed `CLOSE_SIGNED_OUT`.
  - Writes (`POST /guest`) → 405.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** Static files: serve only `guest.html` and files under `assets/` that `guest.html` references, through the existing static helper the main page uses, with the main app's CSP. **Step 4: Run** → PASS.

### Task 7: Wiring and owner RPC

**Files:**
- Create: `zumi-bot-server/backend/src/wiring/invites.ts`, `zumi-bot-server/backend/src/rpc/handlers/invitesHandlers.ts`
- Modify: `zumi-bot-server/backend/src/app.ts` (one `wireInvites` call after chats and usage are wired; pass `guests` to the server; `wiring/notify.ts` `push()` also calls `guestHub.publishChat(payload)`; `chatRemoved` hook; `TurnCosts` emit also calls `invites.turnCost`), `rpc/handlers.ts` + `rpc/handlers/deps.ts` (register `invites:*`), `wiring/agentsSync.ts` / `agents:save` rename path (call `invites.agentGone(oldName)` after routines, caught and logged), `shared/src/types.ts` (`ZumiBotApi.invites`), `frontend/src/net/api.ts`
- Test: `zumi-bot-server/backend/tests/rpc/invitesHandlers.test.ts`, and an app-level test in `backend/tests/http/` that deletes a chat and asserts its invite's guest socket closes (Review Focus 2)

**Interfaces:**
- Produces on the main hub: `invites:create(o: InviteCreate) → { invite: InviteView; url: string }` (url = `ZUMIBOT_ORIGIN` + `/invite/` + token; shown once), `invites:list(scope?: InviteScope) → InviteView[]`, `invites:revoke(id) → void`. Event `invites:changed` (payload null) to owner tabs on create/revoke/spend.
- `ZumiBotApi.invites: { create(o: InviteCreate): Promise<{ invite: InviteView; url: string }>; list(scope?: InviteScope): Promise<InviteView[]>; revoke(id: string): Promise<void>; onChanged(cb: () => void): () => void }`
- Wiring keeps the `TurnCost` previous value per `chatId+agent+startedAt` so `turnCost(c, prev)` gets the delta.

- [ ] **Step 1: Write failing tests:** arg validation (`guestName`, ttl via `isShareTtl`, cap `0 < n ≤ SPEND_CAP_MAX` or null, `allowPlans` boolean, scope shape) with the exact `TypeError` texts; create returns a url starting with the configured origin; list hides `tokenHash`; deleting a chat closes its guest socket.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** the handler, wiring (store load, hourly sweep like `wireShares`, `ctx.undo.push('invites', …)`), and app hooks. **Step 4: Run** the new tests and `npm run typecheck` → PASS.

### Task 8: Guest page (frontend entry)

**Files:**
- Create: `zumi-bot-server/frontend/guest.html`, `frontend/src/guest/main.tsx`, `frontend/src/guest/GuestApp.tsx`, `frontend/src/net/guestApi.ts`, `frontend/src/state/guest.ts`
- Modify: `frontend/vite.config.ts` (`build.rollupOptions.input: { main: 'index.html', guest: 'guest.html' }`)
- Test: `zumi-bot-server/frontend/tests/state/guest.test.ts`, `frontend/tests/net/guestApi.test.ts` (with `tests/net/fakeSocket.ts`)

**Interfaces:**
- Consumes: `GuestMe`, `GuestChat`, `GuestPush` (Task 1); `net/rpc.ts`; `state/itemSync.ts`, `resync.ts`; the existing message list, Markdown, question card, plan card and composer components.
- Produces: `createGuestApi(url = '/guest/ws')` with `me()`, `chats()`, `newChat()`, `items(chatId, before?, until?)`, `send(chatId, text)`, `stop(chatId)`, `answerQuestions(...)`, `answerPlan(...)`, `onPush(cb)`, `onEnded(cb)` (fires on `CLOSE_SIGNED_OUT`, no reconnect after it). Pure `state/guest.ts`: `guestReducer(state, push | loaded | ended)` and `expiresLabel(expiresAt, now)` → `'expires in 6 days'` / `'expires in 3 hours'` / `'expires in 12 minutes'`.

- [ ] **Step 1: Write failing tests:** `guestApi` sends `guest:*` method names only; `onEnded` fires once on `CLOSE_SIGNED_OUT` and no reconnect follows; `guestReducer` applies `items` deltas via `itemSync`, sets `waiting` from `waiting` pushes, replaces a chat on `chat`; `expiresLabel` cases above.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** the pure modules, then `GuestApp.tsx`: header `You are chatting as <name> · <expiresLabel>`, chat scope = one chat full width; agent scope = slim chat list with **New chat** + the chat; composer text-only (no attach, no `/` menu, no `#` refs, no mic); a waiting line when `waiting`; plan card's Approve hidden when `!allowPlans`; ended → full page `This invite has ended.` Light/dark, RTL and phone width through the app's existing CSS variables.
- [ ] **Step 4: Run** tests, `npm run build:server` (asserts `dist/web/guest.html` exists) → PASS.
- [ ] **Step 5: Look at it:** start the dev server through the preview tool, open an invite in a second browser context, check light/dark and 375px width.

### Task 9: Owner UI

**Files:**
- Create: `zumi-bot-server/frontend/src/components/InviteDialog.tsx`, `frontend/src/components/InvitesSettings.tsx`, `frontend/src/state/invites.ts`
- Modify: chat/room row menu and chat header menu (where **Export…** is added today), Agent Studio's agent menu, `Settings.tsx` (new **Invites** section), the user message bubble (guest badge `<name> (guest)`), the chat header (chip `Shared with <name>` when a live invite covers the chat or the chat has `meta.invite`)
- Test: `zumi-bot-server/frontend/tests/state/invites.test.ts`

**Interfaces:**
- Consumes: `ZumiBotApi.invites` (Task 7), `InviteView`, `InviteCreate` (Task 1).
- Produces: pure `state/invites.ts`: `inviteForm(input) → { ok: true; value: InviteCreate } | { ok: false; error: string }` (name rules, cap parse: `''` → null, `'5'` → 5, `'0'`/`'abc'` → error `Spend cap must be a number above 0`), `invitesFor(list, scope)`, `spentLabel(view)` → `'$1.20 of $5.00'` / `'$1.20, no cap'`.

- [ ] **Step 1: Write failing tests** for the three pure functions.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** them, then the dialog: guest name, **Expires after** (1 hour, 1 day, 7 days, 30 days; default 7 days), **Spend cap (USD)** default `5`, checkbox **Let the guest approve plans** (off), note *Tool approvals come to you. Steps you already set to "always allow" for this agent run without asking.*, **Create invite**; then the url with **Copy** and *This link is shown once.*; below, live invites for this scope with `spentLabel`, expiry and **Revoke**. In Local mode the dialog shows the Global Constraints text and no form. Settings › Invites: every live invite with scope title and **Revoke all**.
- [ ] **Step 4: Run** tests → PASS. **Step 5:** check the dialog in the preview (light/dark).

### Task 10: E2E

**Files:**
- Create: `zumi-bot-server/e2e/invites.spec.ts` (follow the existing suites and fake CLIs in `backend/tests/fixtures/`, see `docs/architecture/e2e.md`)

- [ ] **Step 1: Write the test:** owner creates a chat invite (fake agent), a second browser context opens the url, sees the chat, sends `hello`, sees the fake reply and its own message as "You"; owner's view shows `Guest (guest)` badge on that message; guest goes to `/` → login page; owner revokes → guest page shows `This invite has ended.`; reopening the url → `This link has expired or was revoked.`
- [ ] **Step 2: Add an agent-scope case:** guest clicks **New chat**, sends, owner sees the chat in the sidebar with the guest badge.
- [ ] **Step 3: Run** the e2e command from `docs/architecture/e2e.md` for this file → PASS.

### Task 11: Docs

**Files:**
- Create: `docs/architecture/invites.md`; folder pointers `zumi-bot-server/backend/src/core/invites/CLAUDE.md` (same form as other `core/*/CLAUDE.md`)
- Modify: `CLAUDE.md` (one index line: `- [Invites](docs/architecture/invites.md): core/invites/, shared/src/invite.ts, guestHub.ts, guestHandlers.ts, http/guest.ts, src/guest/, Invite*.tsx`), `docs/architecture/auth.md` (second cookie and socket, one paragraph), `docs/architecture/data.md` (`invites.json`), `docs/architecture/chat-export.md` (one line pointing from share links to invites), `docs/superpowers/specs/2026-12-09-scoped-invites-design.md` (the two simplifications above), a user page in `zumi-bot-docs` (how to invite, what a guest can and can't do, the safety note)

- [ ] **Step 1:** Write the docs.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/shared/tests/repoDocs.test.ts` (CLAUDE.md under 16 KB) → PASS.

### Task 12: Full check

- [ ] **Step 1: Run** `npm test`, `npm run typecheck`, `npm run lint` → all PASS; paste the counts.
- [ ] **Step 2:** Independent review of the whole branch (change-reviewer) with the spec and this plan; fix what it finds.
- [ ] **Step 3:** Stop the dev server and any browser automation processes.
