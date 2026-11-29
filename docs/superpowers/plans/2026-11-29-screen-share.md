# Share your screen Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An agent can call `screen_look` to see the user's real screen or a window. The user approves every frame on an in-chat card, picks a source once while the chat runs, and gets a 3 s countdown for whole-screen frames.

**Architecture:** A new per-turn stdio MCP bridge, `zumibot_screen`, modelled on the ask bridge (`core/asks/`). Each look becomes a `screen-request` chat card held by `ScreenRequests` in the server's memory. The client captures with `getDisplayMedia`, grabs one frame per click, and POSTs it to `/api/screen/<chatId>/<requestId>`. The server hands the bytes back through the IPC to the bridge, which returns them as an MCP image block. The desktop shell adds a display-media handler and a small source picker.

**Tech Stack:** TypeScript, Node 22, `@modelcontextprotocol/sdk`, React 19, Electron 45, vitest, playwright-core e2e.

**Spec:** `docs/superpowers/specs/2026-11-29-screen-share-design.md` (read it first; the plan argues from it).

## Global Constraints

- **No git commits** unless the user explicitly says so (user's global rule). Every "Checkpoint" step below runs checks only.
- Look only. No input reaches the real screen.
- Every frame needs a click for that frame. Nothing is remembered: no allow rule ever covers `screen_look`.
- No frame goes into any ZumiBot store: chat JSON, items feed, live tool rows, dispatch records, logs, audit log or error messages. Frames exist only in memory between the browser and the bridge.
- `reason`: required, trimmed, at most `SCREEN_REASON_MAX = 200` characters, shown through `shared/src/visibleText.ts`.
- Frame: long edge at most `SCREEN_MAX_EDGE = 1920` px. PNG, else JPEG at quality 0.9, else fail. At most `INLINE_IMAGE_MAX_BYTES` (`shared/src/attachments.ts`).
- Countdown `SCREEN_COUNTDOWN_MS = 3000` for a whole-screen or unknown source. A window source takes the frame at the click.
- Wait limit: `ZUMIBOT_SCREEN_WAIT_MS`, default `600000`, an integer from 10000 to 3600000. A bad value is a start-up error naming the variable, never its value.
- Tool result texts, verbatim: `The user did not share their screen.` / `The user stopped sharing.` / `No answer from the user in time.` / `Screen sharing is unavailable in this run.`
- Stored tool row results, verbatim: `Screen shared.` / `Screen not shared.`
- Eligible runs: single chats and room members driven by the user, on engines with `caps.bridges`, every agent except Zumi Bot. Not when `spec.auto` (routines, workflows), not A→B asked runs (`spec.askChain` non-empty), not Compact. A `/btw` side run gets the same MCP args when the main run had them; its deny guard blocks the call.
- The capability token and IPC path never go into argv, logs or errors (`privateValues`, as for the ask bridge).
- Dependencies stay as they are. No new packages.
- A new API method touches `ZumiBotApi` in `shared/src/types.ts`, `backend/src/rpc/handlers.ts` and `frontend/src/net/api.ts`.
- Frontend logic lives in `src/state/` and `src/net/` (pure, tested). Components stay thin.
- Comments are short and say why.

## Review Focus

1. **The user answers from a second tab or a phone while the first tab holds the capture.** Expected: the second tab opens its own picker (computer) or shows only Deny (phone). The first tab's capture is not touched. Test: Task 6, `cardView` cases `heldElsewhere` and `noDisplayMedia`.
2. **The user stops sharing from the browser's own bar while a countdown runs or a look is pending.** Expected: the countdown cancels, the pending look is answered `stop`, and no frame is uploaded. Test: Task 6, `ScreenCapture` test "track ended mid-countdown answers stop and uploads nothing".
3. **Two room members' looks pending at once, then Stop sharing.** Expected: both are answered `stop`, both cards show stopped, and both agents get `The user stopped sharing.` Test: Task 2, `stopChat answers every pending look of the chat`.
4. **A frame upload races the timeout or Stop.** Expected: the first outcome wins, a late upload gets 409, and the bytes are dropped. Test: Task 2 `late frame after expiry is stale`; Task 5 `upload to an answered request returns 409`.
5. **A huge 4K or HiDPI screen.** Expected: scaled to a 1920 long edge, PNG or JPEG under the cap, never an oversize request. Test: Task 6, `frameSize` cases 3840×2160 and 5120×2880; Task 5 `oversize body is refused 413`.

---

### Task 1: Shared screen types and pure helpers

**Files:**
- Create: `zumi-bot-server/shared/src/screen.ts`
- Modify: `zumi-bot-server/shared/src/types.ts` (the `ChatItem` union, next to `vault-approval`)
- Test: `zumi-bot-server/shared/tests/screen.test.ts`

**Interfaces:**
- Produces:
  - `SCREEN_SERVER = 'zumibot_screen'`, `SCREEN_LOOK_TOOL = 'screen_look'`, `SCREEN_TOOL_NAME = 'mcp__zumibot_screen__screen_look'`
  - `SCREEN_REASON_MAX = 200`, `SCREEN_MAX_EDGE = 1920`, `SCREEN_COUNTDOWN_MS = 3000`
  - `type ScreenStatus = 'pending' | 'shared' | 'denied' | 'stopped' | 'expired' | 'interrupted'`
  - `interface ScreenRequest { id: string; chatId: string; turnId: string; agent: string; reason: string; createdAt: number; status: ScreenStatus; width?: number; height?: number }`
  - `type ScreenFrameMime = 'image/png' | 'image/jpeg'`
  - `screenImageInfo(bytes: Uint8Array): { mime: ScreenFrameMime; width: number; height: number } | null`: reads the PNG IHDR or the JPEG SOF0/SOF2 marker. `null` for anything else or a truncated header.
  - `screenResultText(status: Exclude<ScreenStatus, 'pending' | 'shared'> | 'unavailable'): string`: maps to the four verbatim texts (`denied`, `stopped`, `expired`; `interrupted` and `unavailable` → unavailable text).
  - `SCREEN_ROW_SHARED = 'Screen shared.'`, `SCREEN_ROW_NOT_SHARED = 'Screen not shared.'`
  - `ChatItem` variant `{ type: 'screen-request'; id: string; ts: number; agent: string; turn?: string; request: ScreenRequest }`

- [ ] **Step 1: Write the failing tests**

```ts
it('reads PNG size', () => expect(screenImageInfo(png(1920, 1080))).toEqual({ mime: 'image/png', width: 1920, height: 1080 }))
it('reads baseline and progressive JPEG size', () => {
  expect(screenImageInfo(jpeg(1280, 800, 0xc0))).toEqual({ mime: 'image/jpeg', width: 1280, height: 800 })
  expect(screenImageInfo(jpeg(1280, 800, 0xc2))?.width).toBe(1280)
})
it('refuses other or truncated bytes', () => {
  expect(screenImageInfo(new TextEncoder().encode('GIF89a'))).toBeNull()
  expect(screenImageInfo(png(10, 10).subarray(0, 20))).toBeNull()
})
it('maps outcomes to fixed texts', () => {
  expect(screenResultText('denied')).toBe('The user did not share their screen.')
  expect(screenResultText('stopped')).toBe('The user stopped sharing.')
  expect(screenResultText('expired')).toBe('No answer from the user in time.')
  expect(screenResultText('interrupted')).toBe('Screen sharing is unavailable in this run.')
})
```
(`png(w,h)` and `jpeg(w,h,marker)` are small byte builders in the test file.)

- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/shared/tests/screen.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `shared/src/screen.ts` and add the `screen-request` variant to `ChatItem`.
- [ ] **Step 4: Run** the test, then `npm run typecheck`. Expected: test PASS. Typecheck shows only exhaustiveness errors where `ChatItem` is switched on. Fix each by handling `screen-request` the way `vault-approval` is handled (a card item: no text, not sent to an agent's seed).
- [ ] **Step 5: Checkpoint:** `npm test -- --project shared` PASS.

---

### Task 2: `ScreenRequests`, the server's pending looks

**Files:**
- Create: `zumi-bot-server/backend/src/core/screen/screenRequests.ts`, `zumi-bot-server/backend/src/core/screen/config.ts`, `zumi-bot-server/backend/src/core/screen/CLAUDE.md` (pointer to `docs/architecture/screen-share.md`)
- Test: `zumi-bot-server/backend/tests/core/screenRequests.test.ts`

**Interfaces:**
- Consumes: Task 1 types.
- Produces:
  - `loadScreenConfig(env: NodeJS.ProcessEnv): { waitMs: number }` (rules in Global Constraints).
  - `interface ScreenOwner { chatId: string; turnId: string; agent: () => string }`
  - `type ScreenOutcome = { ok: true; mime: ScreenFrameMime; data: Buffer; width: number; height: number } | { ok: false; status: 'denied' | 'stopped' | 'expired' | 'interrupted' | 'unavailable' }`
  - `class ScreenRequests`, constructor `{ waitMs: number; now: () => number; newId: () => string; timers?: { setTimeout; clearTimeout } }`:
    - `registerTurn(turnId: string, onCard: (r: ScreenRequest) => Promise<void>): () => void`
    - `request(owner: ScreenOwner, reason: string, signal: AbortSignal): Promise<ScreenOutcome>`: publishes `pending`, resolves once.
    - `frame(chatId: string, requestId: string, bytes: Buffer): 'ok' | 'stale' | 'bad'`: `bad` when `screenImageInfo` is null; `stale` when not pending or another chat.
    - `answer(chatId: string, requestId: string, kind: 'deny' | 'stop'): boolean`: `stop` also stops every other pending look of that chat.
    - `stopChat(chatId: string): void`: answers every pending look of the chat `stopped`.
    - `pendingIds(chatId: string): string[]`

- [ ] **Step 1: Write the failing tests**
  - `pending card then frame resolves ok with size`: `onCard` sees `pending`, then `shared` with `width`/`height`. The outcome carries the same bytes.
  - `one pending look per turn`: a second `request` with the same `turnId` resolves `{ ok: false, status: 'unavailable' }` at once and publishes no card.
  - `deny resolves denied`; `abort resolves interrupted`; `timeout resolves expired after waitMs` (fake timers).
  - `late frame after expiry is stale`: `frame` returns `'stale'` and the outcome stays `expired`.
  - `frame from another chat is stale`; `non-image bytes are bad and the look stays pending`.
  - `stopChat answers every pending look of the chat` (two turns, same chat → both `stopped`; another chat untouched).
  - `answer stop on one look stops the chat's others`.
  - `loadScreenConfig` default 600000; `'abc'` and `'5'` throw an error whose message names `ZUMIBOT_SCREEN_WAIT_MS` and not the value.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/backend/tests/core/screenRequests.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Model the pending map, timers and `registerTurn` on `core/browser/browserHandoffs.ts`. Publish before resolving, so a card is stored even when cancellation comes at once. The card's `reason` is stored trimmed.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Checkpoint:** `npm run typecheck`.

---

### Task 3: Bridge, tools, IPC and prompt

**Files:**
- Create: `zumi-bot-server/backend/src/core/screen/screenTools.ts`, `screenIpc.ts`, `screenBridge.ts`, `screenPrompt.ts`
- Modify: `zumi-bot-server/backend/vite.config.ts` (entry `screenBridge`), `zumi-bot-server/backend/src/core/browser/browserRuntime.ts` (`screenBridgeEntry: entry('screenBridge')`, added to the existence check list next to `askBridgeEntry`)
- Test: `zumi-bot-server/backend/tests/core/screenTools.test.ts`, `screenIpc.test.ts`, `screenBridge.test.ts`

**Interfaces:**
- Consumes: Task 1, Task 2 (`ScreenOwner`, `ScreenOutcome`).
- Produces:
  - `screenTools`: one tool `screen_look`, `inputSchema` `{ type: 'object', required: ['reason'], additionalProperties: false, properties: { reason: { type: 'string', minLength: 1, maxLength: 200 } } }`.
  - `parseScreenCall(name: string, args: unknown): { reason: string }`: exact keys, trimmed, non-empty, at most 200 characters.
  - `screenToolResult(outcome: ScreenOutcome)`: on ok, `{ content: [{ type: 'image', data: base64, mimeType }, { type: 'text', text: 'Screen frame <w>×<h>' }] }`. Otherwise `{ content: [{ type: 'text', text: screenResultText(status) }] }` (not `isError`: a deny is a normal answer).
  - `SCREEN_SYSTEM: string` (prompt text per the spec's Agent side bullets).
  - `serveScreenIpc({ service: { look(owner: ScreenOwner, reason: string, signal: AbortSignal): Promise<ScreenOutcome> }; socketPath?: string; runtime?: Pick<BrowserRuntime, 'node' | 'screenBridgeEntry' | 'electronNode'> })` returning `{ socketPath; createScreenTurn(owner: ScreenOwner): ScreenTurn; close(): Promise<void> }`.
  - `interface ScreenTurn { args: string[]; mcp: McpServerSpec; env: NodeJS.ProcessEnv; dispose(): void }`, env keys `ZUMIBOT_SCREEN_CAPABILITY`, `ZUMIBOT_SCREEN_IPC`, `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0'`. `mcp.timeoutMs` = `waitMs + 60000`.
  - `class ScreenIpcClient { static connect(path: string, token: string): Promise<ScreenIpcClient>; look(reason: string, signal: AbortSignal): Promise<ScreenOutcome>; close(): void }`

- [ ] **Step 1: Write the failing tests**
  - `screenTools`: unknown keys refused; whitespace-only refused; 201 chars refused; reason trimmed.
  - `screenToolResult`: ok gives an image block plus `Screen frame 1920×1080`; denied gives only the fixed text.
  - `screenIpc`: an authenticated client's `look` reaches the fake service with the token's owner, and a 4 MiB frame comes back byte-identical. The response line uses `lineIpc`'s 6 MiB `responseLimit`, so build on `core/ipc/lineIpc.ts` (`send`, `readLines`, `record`, `exact`), not the ask IPC's 1 MiB copy. Also: a bad token is dropped; `dispose` aborts an in-flight look (the service's signal fires); a client abort sends `cancel` and the service's signal fires.
  - `screenBridge`: like `askBridge.test.ts`. Spawn the built entry with a fake IPC and check `tools/list` returns `screen_look` and a call returns the image block. Progress notifications are sent every 30 s while waiting (fake timers or a short interval constant), as `desktopBridge.ts` does.
- [ ] **Step 2: Run** the three tests. Expected: FAIL.
- [ ] **Step 3: Implement.** Copy the ask IPC's auth, cancel and dispose flow (`core/asks/askIpc.ts`), with one request kind `look`. Frames cross as base64 in `{ type: 'result', id, ok: true, mime, data, width, height }`. The bridge deletes its env vars at start, as `askBridge.ts` does.
- [ ] **Step 4: Run.** Expected: PASS. Then `npm run build:server` and confirm `zumi-bot-server/backend/dist/screenBridge.mjs` exists.
- [ ] **Step 5: Checkpoint:** `npm run typecheck`.

---

### Task 4: Wire the bridge into runs (`ChatService`, `app.ts`)

**Files:**
- Create: `zumi-bot-server/backend/src/core/screen/screenApplication.ts`
- Modify: `zumi-bot-server/backend/src/core/chat/chatService.ts`, `zumi-bot-server/backend/src/app.ts`
- Test: `zumi-bot-server/backend/tests/core/chatServiceScreen.test.ts` (use the fake claude setup the existing ask tests in `chatService` tests use)

**Interfaces:**
- Consumes: Tasks 1-3.
- Produces:
  - `createScreenApplication(d: { waitMs?: number }): Promise<{ requests: ScreenRequests; turns: ScreenTurns; close(): Promise<void> }>`
  - `ChatServiceDeps.screenTurns?: ScreenTurns` where `interface ScreenTurns { create(owner: ScreenOwner, onCard: (r: ScreenRequest) => Promise<void>): ScreenTurn }`
  - `privateToolOf` returns `'screen'` for `SCREEN_TOOL_NAME`.

- [ ] **Step 1: Write the failing tests**
  - `eligible single chat run gets --mcp-config for zumibot_screen and SCREEN_SYSTEM in the appended prompt`.
  - `no screen bridge for Zumi Bot, spec.auto, a non-empty askChain, or compact` (one case each).
  - `screen_look skips the CLI approval card` (`allowedByZumiBot`, why `'screen'`), and no allow rule is written.
  - `a look publishes a screen-request card that counts as waiting` (the approvals push includes it while pending; it drops out once `shared`).
  - `stored tool result is "Screen shared." and the stored item holds no base64` (assert the saved items JSON has no `data:` and no long base64 run).
  - `capability and IPC path never appear in stored items or stderr text` (`privateValues`).
  - `Codex run gets the screen server in codexServers`.
  - `side run gets the same screen MCP args when the main run had them`.
  - `Stop disposes the screen turn and a pending look resolves interrupted`.
  - `the chat stopping running calls requests.stopChat(chatId)`.
- [ ] **Step 2: Run** the test. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - In `chatService.ts`, mirror the ask bridge:
    - `screenable` next to `askable`.
    - `let screenBridged` and `ownScreen` next to `ownAsk`.
    - Create the turn on every attempt next to `ask`, and add its env values to `privateValues`.
    - Add `screen?.mcp` to `codexServers([...])` and to the Claude `--mcp-config` list, after `ask`. Keep the order fixed for the prompt cache, and apply the same order in the side run.
    - `screenable ? SCREEN_SYSTEM : ''` goes in the `system` array after `asks`.
    - A `screenCard` like `vaultCard` (a pending card counts as waiting through `slot`).
    - Store the tool result as `SCREEN_ROW_SHARED` / `SCREEN_ROW_NOT_SHARED`, the way `desktopTool` results are stored, so no image block reaches items, the feed, live rows or dispatch records.
    - Call `requests.stopChat(chatId)` where a chat's running state ends, after a room's last member.
  - In `app.ts`, build `createScreenApplication` next to the desktop application, pass `screenTurns`, and close it on shutdown.
- [ ] **Step 4: Run** the test plus `npx vitest run --project backend`. Expected: PASS, no regressions in existing ask, vault and desktop tests (prompt-cache argv order tests included).
- [ ] **Step 5: Checkpoint:** `npm run typecheck`.

---

### Task 5: Upload route and `screen:answer` RPC

**Files:**
- Modify: `zumi-bot-server/backend/src/http/server.ts`, `zumi-bot-server/backend/src/rpc/handlers.ts`, `zumi-bot-server/shared/src/types.ts` (`ZumiBotApi`), `zumi-bot-server/frontend/src/net/api.ts`
- Test: `zumi-bot-server/backend/tests/http/screenUpload.test.ts` (uses `tests/http/helpers.ts`), `zumi-bot-server/backend/tests/rpc/screenAnswer.test.ts`

**Interfaces:**
- Consumes: `ScreenRequests.frame`, `ScreenRequests.answer` (Task 2).
- Produces:
  - Route `POST /api/screen/<chatId>/<requestId>`, body raw bytes, `Content-Type` `image/png` or `image/jpeg`. Responses: `204` ok, `400` bad image or mismatched type, `401` signed out (from the gate), `403` bad origin, `405` other method, `409` stale, `413` over `INLINE_IMAGE_MAX_BYTES`.
  - `ZumiBotApi['screen:answer']: (chatId: string, requestId: string, kind: 'deny' | 'stop') => Promise<boolean>`
  - `api.screenAnswer(chatId, requestId, kind)` in `net/api.ts`.

- [ ] **Step 1: Write the failing tests**
  - `upload ok returns 204 and resolves the look with the bytes`.
  - `signed-out upload is 401`; `hostile Origin is 403`; `GET is 405`.
  - `oversize body is refused 413 without buffering past the cap` (stream a body of cap + 1 and check the socket is closed early).
  - `GIF bytes are 400`; `PNG bytes sent as image/jpeg are 400`.
  - `upload to an answered request returns 409`.
  - `screen:answer` rejects a non-string id and a kind other than `deny`/`stop` with `TypeError`, and returns `false` for an unknown request.
- [ ] **Step 2: Run** both tests. Expected: FAIL.
- [ ] **Step 3: Implement.** Read the body with a byte counter and stop at the cap. Never log the body. Validate ids with the existing `str()` style and a 128-character limit.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Checkpoint:** `npm run typecheck`.

---

### Task 6: Client capture and the card

**Files:**
- Create: `zumi-bot-server/frontend/src/state/screenShare.ts`, `zumi-bot-server/frontend/src/net/screenShare.ts`, `zumi-bot-server/frontend/src/components/ScreenRequestCard.tsx`, `zumi-bot-server/frontend/src/components/ScreenShareBar.tsx`
- Modify: `frontend/src/components/MessageList.tsx` (render the card where `VaultApprovalCard` is), `frontend/src/state/messageGroups.ts` (`AgentItem` includes `screen-request`), `frontend/src/state/groupChat.ts` (pending `screen-request` counts as waiting, like `vault-approval`), the composer area of `ChatView` (mount `ScreenShareBar`, which also shows in the island popup), `frontend/src/styles/browser.css` (card styles beside the vault card's)
- Test: `zumi-bot-server/frontend/tests/state/screenShare.test.ts`, `zumi-bot-server/frontend/tests/net/screenShare.test.ts`

**Interfaces:**
- Consumes: Task 1 types, Task 5 `api.screenAnswer` and the upload route.
- Produces:
  - `state/screenShare.ts`:
    - `frameSize(w: number, h: number): { width: number; height: number }`: long edge ≤ 1920, aspect kept, whole pixels, never upscaled.
    - `needsCountdown(surface: 'window' | 'monitor' | 'browser' | 'unknown'): boolean`: false only for `window` (a `browser` tab share counts as one window too, so false).
    - `type CardView = { kind: 'share' | 'allow' | 'noDisplayMedia' | 'counting' | 'done'; canDeny: boolean; secondsLeft?: number; outcome?: string }`
    - `cardView(input: { status: ScreenStatus; hasDisplayMedia: boolean; held: boolean; countingDown: number | null; width?: number; height?: number }): CardView`
    - `noDisplayMediaNote(inDesktopShell: boolean): string` (update note for a desktop shell, "needs a computer" otherwise). The shell reports the source kind itself (`screenSourceKind`), so the page needs no source-id parser.
  - `net/screenShare.ts`:
    - `class ScreenCapture`, constructor `{ getDisplayMedia: () => Promise<MediaStream>; grab: (s: MediaStream) => Promise<Blob>; upload: (chatId, requestId, blob) => Promise<'ok' | 'stale' | 'error'>; answer: (chatId, requestId, kind) => Promise<boolean>; now; setTimeout; clearTimeout }`
    - Methods: `held(chatId): boolean`, `share(chatId, requestId): Promise<void>`, `allow(chatId, requestId): Promise<void>`, `takeNow(chatId)`, `cancel(chatId, requestId)`, `stop(chatId, pendingIds: string[])`, `chatStopped(chatId)`, `subscribe(fn): () => void` (for the countdown and held state).
    - `grabFrame(stream: MediaStream): Promise<Blob>`: hidden `<video>` → canvas at `frameSize` → PNG, else JPEG 0.9, else reject. Lives in a small DOM-only file `net/screenGrab.ts`, kept out of tests.
  - `ScreenRequestCard` buttons: Share screen / Allow / Deny / Take now / Cancel. Done text: `Shared <w>×<h>`, `Not shared`, `Stopped`, `No answer`, `Cancelled`. The phone text: `Screen sharing needs a computer.` The old-shell text: `Update the desktop app to share your screen.` (shown when `zumibotDesktop` exists but `getDisplayMedia` rejects with `NotSupportedError`).

- [ ] **Step 1: Write the failing tests**
  - `frameSize`: 1920×1080 unchanged; 3840×2160 → 1920×1080; 5120×2880 → 1920×1080; 1080×2400 portrait → 864×1920; 800×600 unchanged.
  - `needsCountdown`: window false, browser false, monitor true, unknown true.
  - `cardView`: pending + not held → `share`; pending + held → `allow`; pending + no display media → `noDisplayMedia` with `canDeny`; `heldElsewhere` (held false in this tab, another tab shared) → `share`; counting → `secondsLeft` 3,2,1; shared → done `Shared 1920×1080`.
  - `noDisplayMediaNote`: true → the update note, false → the needs-a-computer note.
  - `ScreenCapture` with fakes:
    - `share on a window grabs at once and keeps the stream`.
    - `share on a monitor counts down 3000 ms then grabs`.
    - `takeNow skips the rest of the countdown`.
    - `cancel during countdown answers deny and uploads nothing`.
    - `allow reuses the held stream without calling getDisplayMedia`.
    - `allow after the track ended falls back to share`.
    - `track ended mid-countdown answers stop and uploads nothing`.
    - `stop answers each pending id with stop and stops tracks`.
    - `chatStopped stops tracks and drops the stream`.
    - `getDisplayMedia NotAllowedError leaves the card pending and holds nothing`.
- [ ] **Step 2: Run** `npx vitest run --project frontend -t screen`. Expected: FAIL.
- [ ] **Step 3: Implement** the pure module, `ScreenCapture`, `screenGrab.ts`, the two components and the wiring. The capture store is one module-level `ScreenCapture`, so a card scrolled away keeps the stream. Call `chatStopped` from the place the client already learns a chat stopped running, and `stop` on `pagehide`. Read the surface from `track.getSettings().displaySurface`. In the shell, use the source kind the shell reports (Task 7).
- [ ] **Step 4: Run.** Expected: PASS. Then `npm run build:server`.
- [ ] **Step 5: Checkpoint:** `npm run typecheck`.

---

### Task 7: Desktop shell display capture and picker

**Files:**
- Create: `zumi-bot-desktop/src/main/displayMedia.ts`, `zumi-bot-desktop/src/pages/screen-picker.html`, `screen-picker.js`, `screen-picker.css`
- Modify: `zumi-bot-desktop/src/main/index.ts` (install the handler next to `setPermissionRequestHandler`), `zumi-bot-desktop/src/main/navigation.ts` (allow `display-capture` only through the new check), the `zumibotPages` preload branch (add `screenSources()` and `screenPick(id | null)`), `shared/src/desktop.ts` (bridge type for the picker page and `zumibotDesktop.screenSourceKind?(): Promise<'window' | 'monitor' | 'unknown'>` for the last granted source)
- Test: `zumi-bot-desktop/tests/displayMedia.test.ts` (or the shell's existing test folder)

**Interfaces:**
- Consumes: nothing from earlier tasks except the `window:`/`screen:` source id prefixes (Task 6).
- Produces:
  - `isDisplayCaptureAllowed(frameUrl: string, isMainFrame: boolean, origin: string, wantsAudio: boolean): boolean`: same origin, main frame, no audio.
  - `pickerSources(raw: { id: string; name: string; thumbnail: string }[]): { id: string; name: string; kind: 'window' | 'monitor'; thumbnail: string }[]`: screens first, then windows. Drops ids that match neither prefix and drops ZumiBot's own windows (by name match against the app's window titles).
  - `isWaylandPortal(env: NodeJS.ProcessEnv): boolean` (`XDG_SESSION_TYPE === 'wayland'`).

- [ ] **Step 1: Write the failing tests**
  - `isDisplayCaptureAllowed`: allowed for the connected origin's main frame; refused for another origin, a subframe, or with audio.
  - `pickerSources` ordering and filtering; an id `foo:1` is dropped.
  - `isPermissionAllowed` still refuses camera video `media` (existing tests stay green, plus one new case).
- [ ] **Step 2: Run** the shell tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `setDisplayMediaRequestHandler((request, callback) => …)`: refuse unless `isDisplayCaptureAllowed`.
  - On Wayland, take the single source `getSources` returns after the portal. Otherwise open a modal, frameless picker window on `screen-picker.html`, parented to the requesting window, the way the sync window is opened, and show thumbnails at 320×180.
  - Share → `callback({ video: source })` and remember the source kind for `screenSourceKind`. Cancel or close → `callback({})`.
  - One picker at a time. A second request while one is open is refused.
- [ ] **Step 4: Run** the tests, then `npm run build`. Manual check in `npm run dev` on this PC (X11): share a window → instant frame; share the screen → countdown. Paste a screenshot of each card state into the task report.
- [ ] **Step 5: Checkpoint:** `npm run typecheck`.

---

### Task 8: E2E, docs and changelog

**Files:**
- Create: `zumi-bot-server/e2e/screen.e2e.mjs`, `zumi-bot-server/backend/tests/fixtures/fake-screen-claude.mjs` (modelled on `fake-desktop-claude.mjs`: reads the `--mcp-config`, starts the screen bridge as an MCP client, calls `screen_look` three times, and writes each result's kind and size to a log), `docs/architecture/screen-share.md`, `zumi-bot-docs/src/content/docs/computer/share-screen.md`
- Modify: root `package.json` (`"e2e:screen": "npm run build && node zumi-bot-server/e2e/screen.e2e.mjs"`), `CLAUDE.md` (Docs by area line: `- [Share your screen](docs/architecture/screen-share.md): core/screen/, shared/src/screen.ts, ScreenRequestCard.tsx, ScreenShareBar.tsx, state/screenShare.ts, net/screenShare.ts, displayMedia.ts`), `docs/architecture/computer-use.md` and `desktop-shell.md` (one cross-link sentence each), `docs/architecture/e2e.md` (the new suite), `CHANGELOG.md` (an entry under the next unreleased section)

- [ ] **Step 1: Write the e2e**
  - Built server and headless Chrome with `--use-fake-ui-for-media-stream --auto-select-desktop-capture-source="Entire screen"`.
  - Look 1: the card shows Share screen → click → wait out the countdown (or click Take now) → the log shows an image with a long edge ≤ 1920.
  - Look 2: the card shows Allow → click → image, with no second `getDisplayMedia` (count calls through an injected page hook).
  - Look 3: Deny → the log shows `The user did not share their screen.`
  - The turn ends → the page reports zero live tracks.
  - A signed-out `fetch` POST gets 401. A hostile-Origin POST gets 403.
  - The saved chat JSON has no base64 frame.
- [ ] **Step 2: Run** `npm run e2e:screen`. Expected: PASS. Fix anything it finds in the owning task's code.
- [ ] **Step 3: Write the docs.**
  - The architecture doc follows the computer-use doc's style: one dense paragraph, then limits and env.
  - The user page says, plainly:
    - Every look asks you first.
    - You pick once while the chat runs.
    - Sharing a window is instant; sharing the whole screen counts down 3 s.
    - The agent's own session files keep the frames, as with attached images.
    - Phones cannot share.
- [ ] **Step 4: Run** `npm test`, `npm run typecheck` and `npx vitest run zumi-bot-server/shared/tests/repoDocs.test.ts` (CLAUDE.md stays under 16 KB). Expected: all PASS.
- [ ] **Step 5: Checkpoint:** report the results to the user. No commit unless they ask.
