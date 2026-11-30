# Point-and-tell Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pick an element in the agent's Browser panel, send it as a Target or Reference chip with a message, and after the turn compare before/after (or reference/after) in the Changes panel.

**Architecture:** The panel sends pointer points over `/ws/browser`; the browser worker hit-tests and reads the element (CDP + the audit tools' style and shot code); the manager scrubs the result and a new pick service stores the crop and record under `browser-shots/<chatId>/`. `chats:send` turns picks into frozen prompt blocks plus image attachments. On `onIdle` the pick service waits for the dev server's reload and re-shoots each target through a server-owned browser lease.

**Tech Stack:** TypeScript, Node 22, playwright-core 1.64.1 (CDP), React 19, vitest.

**Spec:** `docs/superpowers/specs/2026-11-28-point-and-tell-design.md` (read it first; this plan argues from it).

**No commits.** The user's global rule: never commit unless told. Every task ends with typecheck + tests, not a commit.

Paths below are under `zumi-bot-server/` unless they start with `docs/` or `zumi-bot-docs/`.

## Global Constraints

- Read `docs/architecture/browser.md` and `docs/architecture/vault.md` before touching `backend/src/core/browser/`; `docs/architecture/mid-turn-messages.md` and `edit-resend-fork.md` before `core/chat/`; update the area doc in the same task.
- No new dependencies. Pinned versions stay as they are.
- Secrets never in logs, URLs or error messages. Every page-derived string passes `scrubBrowserResult` then `cutBrowserResult` before leaving the server, failing closed.
- Nothing of ours is injected into the page (no DOM node, no new init script, no binding). No Chrome `Overlay.*` highlight.
- Page URL leaving the server (socket reply, chip, item, prompt, export) is origin + path only; the full URL lives only in `picks.json` (0600).
- Values: 5 picks a message; HTML snippet 2 KiB (+`SCRUB_MARGIN` worker-side), depth 2, attribute values 100 chars; selector 300 chars; frozen block 4 KiB a pick; unsent pick dropped after 24 h; hover at most every 66 ms; reload wait 60 s; network idle 500 ms then 1 s settle; lease wait 30 s; crops share `BrowserShots`' 200-file and 5 MiB caps.
- Frontend logic in pure modules under `frontend/src/state/` (tests have no DOM).
- Comments short, saying why. `CLAUDE.md` stays under 16 KB (no feature detail there).

## Review Focus

1. **Page scrolled, or element inside a scrolled container, at pick time:** the box records scroll offsets and the after-shot's box fallback scrolls back to them. Test in Task 3 (`pick on a scrolled page records scroll offsets`) and Task 7 (`box fallback scrolls to the recorded offsets`).
2. **Picking a giant element (`<body>`, a page-wide container):** the crop is clipped to the viewport and stays under 5 MiB. Test in Task 3 (`crop of an element larger than the viewport is clipped to it`).
3. **Picking a form with typed values or a password field:** input/textarea values and vault-filled values never reach the snippet. Test in Task 3 (`snippet drops input and textarea values`).
4. **Chat deleted while an after-shot waits:** nothing recreates `browser-shots/<chatId>/`. Test in Task 7 (`after-shot of a removed chat writes nothing`).
5. **The chat's 200-shot cap is full:** the pick fails with the cap's message shown in the panel's error line, and no record is written. Test in Task 5 (`pick at the shot cap returns too_many_shots and records nothing`).

---

### Task 1: Shared pick types and pure helpers

**Files:**
- Create: `shared/src/picks.ts`
- Test: `shared/tests/picks.test.ts`

**Interfaces:**
- Produces (all exported from `@zumibot/shared/picks`):
  - `type PickRole = 'target' | 'reference'`
  - constants `PICKS_PER_MESSAGE_MAX = 5`, `PICK_HTML_MAX = 2048`, `PICK_HTML_DEPTH = 2`, `PICK_ATTR_MAX = 100`, `PICK_SELECTOR_MAX = 300`, `PICK_BLOCK_MAX = 4096`, `PICK_UNSENT_MS = 86_400_000`, `PICK_HOVER_MS = 66`, `PICK_RELOAD_WAIT_MS = 60_000`, `PICK_IDLE_NET_MS = 500`, `PICK_SETTLE_MS = 1000`, `PICK_LEASE_WAIT_MS = 30_000`, `PICK_ID_RE = /^[a-z0-9]{12}$/`
  - `interface PickRect { x: number; y: number; width: number; height: number }`
  - `interface PickBox extends PickRect { scrollX: number; scrollY: number; viewportWidth: number; viewportHeight: number }`
  - `interface PickHover { rect: PickRect; label: string }`
  - `interface PickChip { id: string; role: PickRole; label: string; page: string }`
  - `interface PickMark { id: string; role: PickRole; label: string; page: string; attachmentId?: string; block?: string; noImage?: true }`
  - `type PickNote = 'byBox' | 'noReload' | 'noWrites' | 'laterTurn' | 'reopened'`
  - `type PickShotState = 'waiting' | 'shooting' | 'done' | 'failed'`
  - `interface PickCard { pickId: string; messageId: string; messageText: string; label: string; page: string; references: { pickId: string; label: string }[]; before: string; after: string | null; state: PickShotState; notes: PickNote[]; error?: string; ts: number }`
  - `pageOf(url: string): string`, `pickLabel(tag: string, className: string, width: number, height: number): string`, `pickShotName(id: string, kind: 'before' | 'after'): string`, `shotUrl(chatId: string, name: string): string`, `parsePickRefs(value: unknown): { id: string; role: PickRole }[]`, `pickBlock(p: PickBlockInput): string`
  - `interface PickBlockInput { role: PickRole; index: number; label: string; page: string; selectors: string[]; box: PickBox; html: string; style: Record<string, string>; image: string | null }`

- [ ] **Step 1: Write the failing tests** in `shared/tests/picks.test.ts`:
  - `pageOf keeps origin and path only`: `pageOf('http://localhost:4200/app/x?token=1#/a')` → `'http://localhost:4200/app/x'`; `pageOf('not a url')` → `''`.
  - `pickLabel`: `pickLabel('BUTTON', 'btn btn-primary', 96.4, 36)` → `'button.btn 96×36'`; no class → `'div 10×10'`.
  - `pickShotName fits SHOT_NAME_RE`: `pickShotName('abc123def456', 'before')` → `'pick-abc123def456'`, `'after'` → `'pick-abc123def456-after'`; both match `SHOT_NAME_RE` from `@zumibot/shared/browser`.
  - `shotUrl`: `shotUrl('c1', 'pick-abc123def456')` → `'/api/browser-shots/c1/pick-abc123def456.png'`.
  - `parsePickRefs`: `undefined`/`null` → `[]`; valid two refs pass; throws on 6 refs, a duplicate id, an id failing `PICK_ID_RE`, a role other than the two, extra fields.
  - `pickBlock`: for a target with image `'target-1.png'` the text starts `Target 1: button.btn on http://localhost:4200/app (image: target-1.png)` and has lines `Selector: <first>   Fallback: <last>`, `Box: 96×36 at (412, 640), viewport 1280×800`, `HTML: …`, `Style: color rgb(0,0,0); …`; `image: null` → `(image not sent: this agent cannot take images)`; output never exceeds `PICK_BLOCK_MAX` characters even with a 10 KB html.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/shared/tests/picks.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement** `shared/src/picks.ts` with the interfaces above. `pickBlock` cuts the HTML line first, then the style line, to stay within `PICK_BLOCK_MAX`.
- [ ] **Step 4: Run** the test → PASS; `npm run typecheck` → clean.

### Task 2: The `pick` socket op on the wire

**Files:**
- Modify: `shared/src/browser.ts` (`BrowserRequest` union ~:402, `parseBrowserRequest` ~:424)
- Modify: `frontend/src/net/browser.ts` (`BrowserClient` :14, implementation near `viewport` :200)
- Test: `shared/tests/browser.test.ts` (or the existing parser test file; `grep -l parseBrowserRequest zumi-bot-server/shared/tests`), `frontend/tests/browserClient.test.ts` (or the existing client test; `grep -l createBrowserClient zumi-bot-server/frontend/tests`)

**Interfaces:**
- Produces: `BrowserRequest` member `{ op: 'pick'; watchId: number; generation: string; tabId: string; x: number; y: number; hover: boolean }`.
- Produces: `BrowserClient.pick(at: { x: number; y: number }, hover: boolean): Promise<BrowserResult | null>`: needs a watch and a `ready` status, **no control**; sends the current `generation`/`tabId`.

- [ ] **Step 1: Failing tests**: `parseBrowserRequest accepts pick` (fields above, x/y finite and within `BROWSER_VIEWPORT_MAX`), refuses a missing `hover`, an extra field, x = 1920; client test `pick sends without control and carries the stamp` using `tests/net/fakeSocket.ts`; `pick before ready rejects`.
- [ ] **Step 2: Run** both → FAIL.
- [ ] **Step 3: Implement** the union member, its parser case (same field-allowlist style as `viewport`), and the client method (resolve with the response `value`).
- [ ] **Step 4: Run** → PASS; typecheck clean.

### Task 3: The worker reads a picked element

**Files:**
- Create: `backend/src/core/browser/browserPick.ts` (page-side readers and Node-side cleaners)
- Modify: `backend/src/core/browser/types.ts` (`BrowserInstance`), `chromiumAdapter.ts` (`ChromiumInstance`), `browserWorker.ts` (`Request.op` union :18, switch :180), `workerAdapter.ts` (`WorkerInstance`)
- Test: `backend/tests/core/browserPick.test.ts` (pure cleaners), `backend/tests/core/chromiumAdapter.test.ts` (real Chrome, new fixture page)

**Interfaces:**
- Consumes: `PickRect`, `PickBox`, `PickHover`, `pickLabel`, the `PICK_*` limits (Task 1); `readStyle`, `cleanStyle`, `COMPUTED_STYLE_PROPS`, `SCRUB_MARGIN`, `SHOT_BYTES_MAX`.
- Produces:
  - `interface PickRequest { x: number; y: number; hover: boolean }`
  - `interface CleanPick { label: string; selectors: string[]; box: PickBox; html: string; style: Record<string, string>; url: string; title: string; base64: string; width: number; height: number }`
  - `cleanHover(raw: unknown): PickHover | null`, `cleanPick(raw: unknown): CleanPick | null` (Node-side rebuild: only known fields, strings cut, finite numbers, at most five selectors)
  - `BrowserInstance.pick(request: PickRequest, signal: AbortSignal): Promise<BrowserResult>`: `hover` → `{ ok: true, data: PickHover }`; otherwise `{ ok: true, data: CleanPick }`; nothing under the point → `failure('no_element', 'Nothing to pick there')`; a pending dialog → `failure('dialog_pending', …)`.

- [ ] **Step 1: Failing pure tests** (`browserPick.test.ts`): `cleanPick drops unknown fields and non-string selectors`; `cleanPick cuts html to PICK_HTML_MAX + SCRUB_MARGIN and selectors to PICK_SELECTOR_MAX`; `cleanPick refuses NaN box values`; `cleanHover builds the label from tag, first class and size`.
- [ ] **Step 2: Failing real-Chrome tests** (fixture page with a button with `data-testid`, a button with only classes, a pointer-events-none overlay, a same-origin iframe, a form with typed values, a 3000px-tall div, page scrolled 400px):
  - `pick finds the element under a pointer-events-none overlay`
  - `pick inside a same-origin iframe returns the inner element`
  - `selectors are ordered id, data-*, attribute, class, path, each unique`
  - `snippet drops input and textarea values` (Review Focus 3)
  - `pick on a scrolled page records scroll offsets` (Review Focus 1)
  - `crop of an element larger than the viewport is clipped to it` (Review Focus 2)
  - `hover returns rect and label and draws nothing on the page` (a page screenshot before and after a hover is byte-identical)
- [ ] **Step 3: Run** → FAIL.
- [ ] **Step 4: Implement.** Hit-test with a fresh CDP session (`DOM.getNodeForLocation`, `ignorePointerEventsNone: false` (true would hit-test click-through overlays), `includeUserAgentShadowDOM: false`), resolve to an `ElementHandle` (`DOM.resolveNode` → Playwright handle via `page.evaluateHandle` on the backend node, or `frame.$` by a temporary unique selector built page-side: builder's call), detach the session. Read with `handle.evaluate(readPick, limits)`; crop with `handle.screenshot({ type: 'png', scale: 'css', timeout: waitMs })`, clipped to the viewport with `page.screenshot({ clip })` when the box exceeds it. Wire the op through the worker (`'pick'`) and `WorkerInstance.pick` like `execute`. Run inside `guarded()` so a dialog yields as other commands do.
- [ ] **Step 5: Run** → PASS; typecheck clean.

### Task 4: Shot lookup and the pick record store

**Files:**
- Modify: `backend/src/core/browser/browserShots.ts`
- Create: `backend/src/core/picks/pickStore.ts`, `backend/src/core/picks/CLAUDE.md` (pointer to `docs/architecture/browser.md`)
- Test: `backend/tests/core/browserShots.test.ts`, `backend/tests/core/pickStore.test.ts`

**Interfaces:**
- Produces: `BrowserShots.pathOf(chatId: string, name: string): Promise<string | null>` (null for a missing file or a symlink, same id/name checks as `save`), `BrowserShots.remove(chatId: string, name: string): Promise<void>`.
- Produces: `interface PickRecord { id: string; chatId: string; profileId: string; agent: string; url: string; title: string; label: string; selectors: string[]; box: PickBox; html: string; style: Record<string, string>; createdAt: number; messageId?: string; messageText?: string; role?: PickRole; after?: { state: PickShotState; notes: PickNote[]; error?: string; at?: number } }`
- Produces: `class PickStore { constructor(root: string); add(r: PickRecord): Promise<void>; get(chatId: string, id: string): Promise<PickRecord | null>; list(chatId: string): Promise<PickRecord[]>; update(chatId: string, id: string, patch: Partial<PickRecord>): Promise<PickRecord | null>; prune(chatId: string, now: number): Promise<string[]> }` writing `<root>/<chatId>/picks.json` (0600, atomic, one serial chain per chat; refuses a missing chat folder on `update` so a deleted chat is never recreated). `prune` drops records with no `messageId` older than `PICK_UNSENT_MS` and returns their ids.

- [ ] **Step 1: Failing tests**: `pathOf returns the saved file and null for a symlink`; `remove deletes one shot`; `PickStore add/get/list round-trip, file is 0600`; `update of a removed chat folder returns null and creates nothing`; `prune drops only unsent records older than 24 h`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.

### Task 5: Manager `pick` and the socket handler

**Files:**
- Modify: `backend/src/core/browser/browserManager.ts`, `types.ts` (`BrowserManager`), `backend/src/http/browserSocket.ts` (`handle`, beside `viewport` :349)
- Create: `backend/src/core/picks/pickService.ts` (only `record` in this task)
- Modify: `backend/src/app.ts` (build `PickStore` + `PickService`, pass `picks` to the browser application/manager)
- Test: `backend/tests/core/browserManager.test.ts`, `backend/tests/http/browserSocket.test.ts`, `backend/tests/core/pickService.test.ts`

**Interfaces:**
- Consumes: `BrowserInstance.pick`, `CleanPick` (Task 3); `PickStore`, `BrowserShots.save` (Task 4); `pickShotName`, `pageOf`, `PickChip` (Task 1).
- Produces: `BrowserManager.pick(viewerId: string, at: { generation: string; tabId: string; x: number; y: number }, hover: boolean): Promise<BrowserResult>`. Hover → `{ ok, data: PickHover }`; pick → `{ ok, data: PickChip }`.
- Produces: manager dep `picks?: { record(chatId: string, profile: { id: string; agent: string }, element: CleanPick): Promise<PickChip> }`.
- Produces: `class PickService { constructor(d: { store: PickStore; shots: BrowserShots; attachments: Pick<AttachmentStore, 'stageBytes'>; browser: () => Pick<BrowserManager, 'pickShot' | 'waitForLoad'>; items(chatId: string): Promise<ChatItem[]>; running(chatId: string): boolean; broadcast(chatId: string): void; now(): number }) }`. `browser` is a getter because the manager also depends on the service (built with `let`, as `app.ts` does for `tasks`). `PickStore` and `BrowserShots` share the root `join(dataDir, 'browser-shots')`, so `chats:remove`'s existing `browserShots.removeChat` deletes `picks.json` too.
- Produces: `PickService.record(chatId, profile, element): Promise<PickChip>`: first `store.prune(chatId, now)` and `shots.remove` for each dropped id, then a new id (12 chars `[a-z0-9]`), `shots.save(chatId, pickShotName(id, 'before'), png)`, then `store.add`, returns `{ id, role: 'target', label, page: pageOf(url) }`. Shot refusal codes pass through unchanged.

- [ ] **Step 1: Failing tests**:
  - manager: `pick needs no control`; `pick on a viewer whose target has no chatId is refused (hover allowed)`; `pick result is scrubbed: a vault secret in html, title and a style value is masked`; `hover is dropped, not queued, while an agent command runs` (returns `failure('busy', …)`); `pick waits for a running agent command and never interleaves`; `pick at the shot cap returns too_many_shots and records nothing` (Review Focus 5); the PNG never appears in the returned result.
  - socket: `pick op is accepted without control`; `pick with a stale generation is refused`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** In the manager: `viewer(id)`, stamp check against `entry.instance`, a per-entry serial queue shared with `manual()` work and with `runCommand`'s instance calls (a hover returns `busy` when the queue is non-empty), `bounded(entry, signal, (i, s) => i.pick(req, s))`, then the same scrub/cut as `run()` (fail closed), then `deps.picks.record(...)` for a non-hover pick and return only the chip. Socket: handle `pick` after `selected()` and the epoch check, call `checkStamp`, then `o.manager.pick(...)` and `reply(c, req.id, true, result)`.
- [ ] **Step 4: Run** → PASS. Update `docs/architecture/browser.md` (pick op, the no-control rule, scrub) in this task.

### Task 6: Sending picks to the agent

**Files:**
- Modify: `shared/src/types.ts` (`ZumiBotApi.chats.send` gains 8th param `picks?: { id: string; role: PickRole }[]`; `QueuedTask.picks?: PickMark[]`; user `ChatItem.picks?: PickMark[]`)
- Modify: `backend/src/rpc/handlers.ts` (`chats:send` :1496), `backend/src/core/chat/taskQueue.ts` (`SubmitOptions.picks`), every place a `QueuedTask`'s `run`/`cardAsk` is copied onto a user item (`grep -n "run:\|cardAsk" backend/src/core/chat/{taskQueue,chatService,groupService,steer}.ts`), `backend/src/core/chat/steer.ts` (`messagePrompt`), `chatService.ts` (reseed chain :1896), `backend/src/core/export/chatExport.ts` (:141)
- Create: `backend/src/core/chat/picksText.ts`
- Modify: `backend/src/core/picks/pickService.ts` (`forSend`)
- Modify: `frontend/src/net/api.ts` (`send` passes `picks` when non-empty)
- Test: `backend/tests/core/picksText.test.ts`, `backend/tests/core/pickService.test.ts`, `backend/tests/rpc/…` (the existing `chats:send` handler test file), `backend/tests/core/chatService.test.ts`, `backend/tests/core/versions.test.ts` (or the resend test file)

**Interfaces:**
- Consumes: `parsePickRefs`, `pickBlock`, `PickMark` (Task 1); `PickStore` (Task 4); `AttachmentStore.stageBytes(name, bytes)`; `chatEngine` from `@zumibot/shared/engine`.
- Produces: `withPicks(text: string, picks: readonly PickMark[] | undefined): string` (appends `\n\n<picked_elements>\n…\n</picked_elements>` from each mark's `block`; unchanged when none), `withPicksAll(items: readonly ChatItem[]): ChatItem[]`.
- Produces: `PickService.forSend(chatId: string, messageId: string, text: string, refs: { id: string; role: PickRole }[], takesImages: boolean): Promise<{ marks: PickMark[]; staged: string[] }>`: each ref must be a record of this chat with no `messageId` (else throws `'Picked element is no longer available'`); stages crops as `target-1.png`, `reference-1.png`, … when `takesImages`; builds each `block` with `pickBlock` (image name or null); writes `messageId`, `messageText` (first 200 chars), `role` onto the record.
- Rule `takesImages`: true when every engine of the chat (`chatEngine` per member in a room) is `claude` or `codex`. *Plan decision, narrower than the spec:* ACP agents get the text block only, since their image capability is not known at send time; note it in `browser.md`.

- [ ] **Step 1: Failing tests**:
  - `withPicks appends one block per mark in order`; `withPicks without marks returns the text`.
  - handler: `chats:send with picks requires a messageId`; `refuses a pick of another chat`; `refuses a pick already sent`; staged crop ids are committed with the message and do not count against `ATTACH_MAX_FILES`.
  - chatService (fake claude fixture): `the CLI prompt carries the picked_elements block and the crop image block`; `a history reseed carries the block`; `an AG-UI chat gets the block with the no-image note and no attachments`.
  - `edit and resend keep picks on the user item`; `export writes the block after the user text`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** Handler: `parsePickRefs(picksArg)`; when non-empty, require `messageId`, call `picks.forSend`, add `staged` to the staged ids, pass `{ picks: marks }` in `SubmitOptions` (merge with `steer`). Copy `picks` from task to user item wherever `run` is copied. Apply `withPicks` inside `messagePrompt` after `withReply`; insert `withPicksAll` into the reseed chain before `withNotes`.
- [ ] **Step 4: Run** → PASS; update `docs/architecture/browser.md` (send path) and `edit-resend-fork.md` (picks travel with versions and forks; after-shots do not).

### Task 7: The after-shot

**Files:**
- Modify: `backend/src/core/browser/browserPick.ts`, `chromiumAdapter.ts`, `browserWorker.ts`, `workerAdapter.ts`, `types.ts` (`pickShot`, `status().loads`)
- Modify: `backend/src/core/browser/browserManager.ts` (`pickShot`, `waitForLoad`)
- Modify: `backend/src/core/picks/pickService.ts` (`idle`, `reshoot`, `list`, `shotPath`)
- Modify: `backend/src/app.ts` (`onIdle` :1139 adds `picks.idle(id)` last; `hub.broadcast({ event: 'picks:changed', payload: { chatId } })`)
- Modify: `shared/src/types.ts` (`ZumiBotApi.picks: { list(chatId: string): Promise<PickCard[]>; reshoot(chatId: string, pickId: string): Promise<void>; replace(chatId: string, pickId: string, newPickId: string): Promise<void>; onChanged(cb: (e: { chatId: string }) => void): () => void }`), `backend/src/rpc/handlers.ts` (`picks:list`, `picks:reshoot`, `picks:replace`), `frontend/src/net/api.ts`
- Test: `backend/tests/core/pickService.test.ts` (fake clock, fake manager), `backend/tests/core/browserManager.test.ts`, `backend/tests/core/chromiumAdapter.test.ts`

**Interfaces:**
- Produces: `interface PickShotRequest { url: string; selectors: string[]; box: PickBox; idleMs: number; settleMs: number }`; `BrowserInstance.pickShot(r: PickShotRequest, signal): Promise<BrowserResult>` → `{ ok, data: { base64, width, height, matched: 'selector' | 'box', reopened: boolean } }`. Opens `url` in a new tab when no tab has it (compared in full), navigates back when the active tab is elsewhere, waits network idle (`idleMs`, Playwright wait capped under `waitMs`) plus `settleMs`, re-finds by the first selector matching exactly one visible element, else scrolls to `box.scrollX/scrollY` and shoots the box clip.
- Produces: `status().loads?: Record<string, { url: string; at: number }>` (last top-level load per tab, epoch ms).
- Produces: `BrowserManager.pickShot(owner: BrowserOwner, r: PickShotRequest, signal: AbortSignal): Promise<BrowserResult>`: lease acquired with `AbortSignal.any([signal, AbortSignal.timeout(PICK_LEASE_WAIT_MS)])` (timeout → `failure('busy', 'Browser busy')`), sets `entry.agentViewport` to the pick-time size for the lease and clears it on release, result scrubbed is unnecessary (no page text) but the PNG must not leave the manager: it returns the bytes only to the in-process caller.
- Produces: `BrowserManager.waitForLoad(profileId: string, url: string, since: number, timeoutMs: number, signal: AbortSignal): Promise<'loaded' | 'timeout' | 'closed'>` using `instance.onChanged` + `status().loads`; `'loaded'` at once when a tab on `url` already loaded at or after `since`; `'closed'` when no live tab has `url`.
- Produces: `PickService.idle(chatId: string): void` (fire and forget, one run per chat at a time), `reshoot(chatId, pickId): Promise<void>` (skips the reload wait), `replace(chatId, pickId, newPickId): Promise<void>` (**Pick again**: copies the unsent new record's url, selectors, box, label and before-shot into the sent target's record, drops the new record, then reshoots), `list(chatId): Promise<PickCard[]>` (cards only for targets whose message is still in the chat's items), `shotPath(chatId: string, name: string): Promise<string | null>` (only names of this chat's records).
- Algorithm for one target in `idle`: `since` = latest `doneTs ?? ts` of a `tool` item with `changes?.length` after the target's message; none → note `noWrites`, skip the wait. Else `waitForLoad(profile, url, since, PICK_RELOAD_WAIT_MS)`: `timeout` → note `noReload`; `closed` → note `reopened`. Then `manager.pickShot` with owner `{ profileId, chatId, turnId: 'pick-' + id }`; `matched: 'box'` → note `byBox`; chat running again at shot time → note `laterTurn`. Save via `shots.save(chatId, pickShotName(id, 'after'), png)`, `store.update`, broadcast. Any failure → `state: 'failed'` with a fixed sentence.

- [ ] **Step 1: Failing tests** (pickService, fake clock): `replace moves the new pick onto the card and reshoots`; `idle waits for a reload after the last write, then shoots`; `a reload already seen after the last write shoots at once`; `no reload in 60 s shoots with noReload`; `no file writes shoots with noWrites`; `closed browser reopens with reopened`; `lease not granted in 30 s fails with Browser busy`; `reshoot skips the reload wait`; `list hides cards whose message is gone`; `after-shot of a removed chat writes nothing` (Review Focus 4).
- [ ] **Step 2: Failing real-Chrome tests**: `pickShot re-finds by data-testid after the element's classes change`; `box fallback scrolls to the recorded offsets` (Review Focus 1); `pickShot reopens a closed tab at the full URL with its hash`.
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement.** **Step 5: Run** → PASS; update `docs/architecture/browser.md` (after-shot) and `docs/architecture/data.md` (`picks.json`, `pick-<id>` and `pick-<id>-after` shots).

### Task 8: Serving pick shots over HTTP

**Files:**
- Create: `backend/src/http/browserShots.ts`
- Modify: `backend/src/http/server.ts` (beside `serveSnapshot`, ~:97)
- Test: `backend/tests/http/browserShots.test.ts` (with `tests/http/helpers.ts`)

**Interfaces:**
- Consumes: `PickService.shotPath` (Task 7).
- Produces: `parseShotPath(pathname: string): { chatId: string; name: string } | null` for `/api/browser-shots/<chatId>/<name>.png`; `serveShot(req, res, shots: { shotPath(chatId: string, name: string): Promise<string | null> }, p: { chatId: string; name: string }): Promise<void>`: GET/HEAD only, `image/png`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, 404 for anything `shotPath` refuses.

- [ ] **Step 1: Failing tests**: `serves a recorded pick shot as png with nosniff and no-store`; `404 for a name not in the records`; `404 for path traversal and a non-png name`; `401 without a session` (behind the existing gate).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.

### Task 9: Pick mode in the Browser panel

**Files:**
- Create: `frontend/src/state/browserPick.ts`
- Modify: `frontend/src/state/browserView.ts` (state `pick: boolean`, event `{ type: 'pick'; on: boolean }`), `frontend/src/useAgentBrowser.ts`, `frontend/src/components/BrowserPanel.tsx`, `frontend/src/App.tsx` (:2131 `useAgentBrowser(liveScope, { onPicked })`)
- Test: `frontend/tests/browserPick.test.ts`, `frontend/tests/browserView.test.ts`

**Interfaces:**
- Consumes: `BrowserClient.pick` (Task 2); `PickHover`, `PickChip`, `PICK_HOVER_MS` (Task 1); `browserPoint`.
- Produces: `pickRect(rect: PickRect, surface: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>, width: number, height: number): { left: number; top: number; width: number; height: number } | null` (inverse of `browserPoint`, same letterbox math); `createHoverThrottle(send: (x: number, y: number) => Promise<unknown>, ms?: number, now?: () => number): { move(x: number, y: number): void; cancel(): void }` (at most one call in flight, latest point wins, at most one per `ms`).
- Produces: `AgentBrowser.pickMode(on: boolean, repickFor?: string): void`, `AgentBrowser.pick(x: number, y: number, hover: boolean): Promise<PickHover | PickChip | null>`; option `useAgentBrowser(scope: string, o?: { onPicked?(chatId: string, chip: PickChip): void })`. With `repickFor` set (Task 11's **Pick again**), the next pick calls `api.picks.replace(chatId, repickFor, chip.id)` instead of `onPicked` and turns pick mode off.
- Reducer rules: `pick` on resets control (`reset`), turns pick on only while `open && status.state === 'ready'`; `controlPending` turns pick off; `open`, `close`, `disconnect`, a generation change and a tab change turn it off.

- [ ] **Step 1: Failing tests**: `pickRect maps a box onto a letterboxed surface` (a 1280×800 page in a 640×600 surface: box `{x:100,y:100,w:200,h:50}` → `{left:50, top:100, width:100, height:25}` with the surface at 0,0); `pickRect is null for a box off the page`; throttle: `two moves within 66 ms send once with the latest point`, `no second call while one is in flight`, `cancel drops the pending point`; reducer: `pick on clears control`, `controlPending clears pick`, `generation change clears pick`, `pick stays off while not ready`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** Panel: a header toggle (`aria-pressed`, label "Pick", only when `state.target?.chatId`); while on, the surface's pointer moves feed the throttle (hover) instead of `browser.input`, a click picks and calls `onPicked`, `Esc` turns it off, the outline is an absolutely positioned div from `pickRect` with the label, cleared on wheel and on a new frame generation/tab; touch: a tap picks. Errors go to the panel's existing error line.
- [ ] **Step 4: Run** → PASS; `npm run typecheck`.

### Task 10: Chips in the composer and the thread

**Files:**
- Create: `frontend/src/state/draftPicks.ts`, `frontend/src/components/PickChips.tsx`
- Modify: `frontend/src/components/Composer.tsx` (props + render beside `DraftAttachments` :589), `frontend/src/App.tsx` (`draftPicks` state beside `draftFiles` :268; `onPicked` adds to the picked chat's draft and focuses the composer; `sendMessage` :1486 passes refs and puts `picks` on the optimistic item; drafts cleared on send like files), the user-message renderer that shows `SentAttachments` (`grep -n SentAttachments zumi-bot-server/frontend/src/components`)
- Test: `frontend/tests/draftPicks.test.ts`

**Interfaces:**
- Consumes: `PickChip`, `PickMark`, `PICKS_PER_MESSAGE_MAX`, `shotUrl`, `pickShotName` (Task 1); `api.chats.send(..., picks)` (Task 6); `attachmentUrl`.
- Produces: `addPick(d: PickChip[], chip: PickChip): { draft: PickChip[]; error: string | null }` (cap 5, error `'Up to 5 picked elements a message'`, a repeated id ignored), `setRole(d: PickChip[], id: string, role: PickRole): PickChip[]`, `removePick(d: PickChip[], id: string): PickChip[]`, `pickRefs(d: PickChip[]): { id: string; role: PickRole }[]`.
- Produces: `DraftPicks({ chatId, picks, onRole, onRemove })` (thumbnail from `shotUrl(chatId, pickShotName(id, 'before'))`, role label toggles, ×) and `SentPicks({ chatId, picks })` (thumbnail from `attachmentUrl(chatId, attachmentId)` when set, else the shot URL; the no-image note when `noImage`).

- [ ] **Step 1: Failing tests**: `addPick caps at 5 with the error`; `addPick ignores a repeated id`; `setRole flips one chip`; `removePick`; `pickRefs keeps order and roles`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS; typecheck.

### Task 11: UI changes in the Changes panel

**Files:**
- Create: `frontend/src/state/pickCards.ts`, `frontend/src/usePickCards.ts`, `frontend/src/components/PickCompare.tsx`
- Modify: `frontend/src/components/GitChangesPanel.tsx` (render `<UiChanges chat={chat} />` between `changes-scope`/`changes-error` and `files-list`, ~:344)
- Test: `frontend/tests/pickCards.test.ts`

**Interfaces:**
- Consumes: `api.picks.list/reshoot/onChanged` (Task 7); `PickCard`, `shotUrl` (Task 1); `useBrowser()` for **Pick again** (opens the panel on the card's agent and calls `pickMode(true, card.pickId)`, Task 9).
- Produces: `groupCards(cards: PickCard[]): { recent: PickCard[][]; earlier: PickCard[][] }` (grouped by `messageId`, newest message first, 3 recent groups); `type CompareMode = 'before' | 'reference'`; `compareImages(chatId: string, card: PickCard, mode: CompareMode, referenceId?: string): { left: string; right: string | null }` (`right` is the after-shot URL; `left` is the before or the chosen reference's before-shot URL); `nudge(pos: number, key: string): number` (ArrowLeft/ArrowRight ±0.05, Home 0, End 1, clamped); `statusLine(card: PickCard): string` (`waiting` → `'Waiting for the rebuild…'`, notes: `byBox` → `'Matched by box'`, `noReload` → `'No reload seen: the dev server may not serve this folder, or the build failed'`, `noWrites` → `'No file changes in this turn'`, `laterTurn` → `'Taken after a later message started'`, `reopened` → `'Page reopened'`, failed → the card's `error`).
- `usePickCards(chat)` reloads on open, on `picks:changed` for this chat, and when the chat stops running.

- [ ] **Step 1: Failing tests**: `groupCards folds past three messages`; `compareImages in reference mode uses the chosen reference`; `compareImages without an after-shot has right null`; `nudge clamps`; `statusLine for each note`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** The slider: two stacked `<img>`, the top one clipped with `clip-path: inset(0 X% 0 0)`, a divider with `role="slider"` and `aria-valuenow`, arrow keys via `nudge`, both images drawn at the after-shot's size top-left. Compare radio enabled only when the card has references; a select when it has more than one. Buttons **Re-shoot** and, on failure, **Pick again**.
- [ ] **Step 4: Run** → PASS; update `docs/architecture/worktrees.md` (Changes panel section).

### Task 12: End-to-end check and user docs

**Files:**
- Create: `e2e/pick.e2e.mjs`
- Modify: `e2e/fixtures/browser-site.mjs` (a `/pick` page: a button with `data-testid` and a class the fake agent rewrites; a reference button), root `package.json` (`e2e:browser` runs `pick.e2e.mjs` after the viewer suite), `docs/architecture/e2e.md`, `zumi-bot-docs/` Browser panel page (`grep -rl "Take control" zumi-bot-docs/src`)
- Test: the e2e suite itself

**Interfaces:**
- Consumes: everything above; the fake claude script mechanism in `backend/tests/fixtures/` (a turn that writes a file and makes the fixture page reload).

- [ ] **Step 1: Write the suite**: open the panel, Pick on, hover (outline element visible), click target, switch tab to the reference page, pick, flip it to Reference, send "make this match"; assert the stored user item has two picks with blocks and two image attachments, and the fake CLI received `<picked_elements>`; the fixture page reloads after the fake agent's write; the Changes panel shows a card that reaches done; the compare toggle switches the left image; Re-shoot runs again.
- [ ] **Step 2: Run** `npm run e2e:browser` → PASS (after `npm run build`).
- [ ] **Step 3: Full check**: `npm test` and `npm run typecheck` → all green.
- [ ] **Step 4: Docs**: `docs/architecture/e2e.md` lists the suite; the user docs page explains Pick, Target/Reference, and the UI changes cards.
