# Teach by Demo (Record → Browser Step → Rescue) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record a task done by hand in an agent's browser as plain-language steps (vault values masked), turn it into a workflow
**Browser** step through Zumi Bot, replay it with no model, and fall back to an Agent step that continues on the same page.

**Architecture:** An isolated-world recorder in the browser worker reports trusted user actions; `BrowserManager` classifies
values against the vault and streams classified steps to the controlling viewer over the browser WebSocket. Recordings are stored
in `browser-recordings.json`. A new workflow step kind `browser` is replayed by the runner through `BrowserManager.run` with three
new commands (`find`, `press`, `grab`); a reservation keeps the browser and its tabs for the next Agent step of the same run.

**Tech Stack:** TypeScript, Node ≥ 22, Playwright Core 1.64.1 + CDP, React 19, vitest (`node` env), npm workspaces.

**Spec:** `docs/superpowers/specs/2026-11-29-task-recording-replay-design.md` (read it first; this plan argues from it).

## Global Constraints

- **No git commits** unless the user explicitly says so (user's global rule). Each task ends with a check, not a commit.
- Secret values travel only server memory ↔ browser worker. Never in a recording, step, run, log, chat, viewer message, Zumi Bot
  tool result or error text. Recordings and steps hold vault item **ids** only.
- Recorder runs in an isolated world and ignores `isTrusted === false` events; agent commands never produce recorded steps.
- Limits: 20 recordings (oldest dropped), 200 steps each; `waitSeconds` default 10, range 1–60; target poll every 500 ms;
  output `text` at most 20 000 chars; reservation 2 minutes.
- Matching: role exact, name with whitespace collapsed and case ignored, same frame host; one match → it; several → `nth`; else fail. No fuzzy match.
- New RPCs touch three places: `ZumiBotApi` (`shared/src/types.ts`), `backend/src/rpc/handlers.ts`, `frontend/src/net/api.ts`.
  Controller-bound recording messages go over the browser WebSocket (`BrowserRequest`), not RPC.
- Comments short, say why. Dependencies unchanged. `CLAUDE.md` stays under 16 KB.
- Every task: `npm run typecheck` clean and its vitest files pass. Run from repo root.

## Review Focus

1. **A recorded step whose element appears twice on replay** (a list of identical "Delete" buttons) → act on `nth`, never the first silently; a missing `nth` fails. Test in Task 2 (`matchTarget`).
2. **A page that types the vault password into a visible text field or echoes it in its text** → the recording, output and failure text show no value. Tests in Task 4 (`classifyValue`) and Task 7 (output scrub).
3. **Control lost mid-recording** (tab hidden, socket drop, browser restart) → recording ends, captured steps kept as a draft, no step after the loss. Test in Task 4.
4. **Stop pressed while a Browser step waits for an element** → command aborted, lease released, reservation not made. Test in Task 7.
5. **Server restart during a Browser visit** → visit fails "Interrupted by a restart", never replays by itself. Test in Task 7.

---

### Task 1: Shared types — actions, recordings, the `browser` step

**Files:**
- Create: `zumi-bot-server/shared/src/browserRecording.ts`
- Modify: `zumi-bot-server/shared/src/workflows.ts` (Step union, `StepKind`, `FAILING_KINDS`, ports)
- Modify: `zumi-bot-server/shared/src/workflowInput.ts` (`parseStep` case `browser`)
- Modify: `zumi-bot-server/shared/src/workflowDefaults.ts` (`stepDefaults` case `browser`)
- Modify: `zumi-bot-server/shared/src/workflowGraph.ts` (`problemsOf`)
- Test: `zumi-bot-server/shared/tests/browserRecording.test.ts`, `shared/tests/workflowInput.test.ts`, `shared/tests/workflowGraph.test.ts`

**Interfaces:**
- Produces (in `browserRecording.ts`, no imports beyond `./browser` types, so plain node can load it):
  ```ts
  export type RecTarget = { role: string; name: string; frame?: string; nth: number }
  export type BrowserAction =
    | { op: 'open'; url: string; ask?: string }
    | { op: 'back' | 'forward' | 'reload' }
    | { op: 'click'; target: RecTarget }
    | { op: 'type'; target: RecTarget; text: string; ask?: string }
    | { op: 'select'; target: RecTarget; values: string[] }
    | { op: 'press'; target: RecTarget; key: 'Enter' | 'Tab' | 'Escape' }
    | { op: 'tab'; index: number }
    | { op: 'dialog'; accept: boolean; text?: string }
    | { op: 'fill'; target: RecTarget; item: string | null; field: VaultFillField }
    | { op: 'grab'; target: RecTarget; name: string }
    | { op: 'unsupported'; what: 'upload' }
  export interface BrowserRecording { id: string; agent: string; createdAt: number; title: string; startUrl: string; steps: BrowserAction[] }
  export const RECORDINGS_MAX = 20, RECORDING_STEPS_MAX = 200, GRAB_NAME_RE = /^[a-z][a-z0-9_]{0,31}$/
  export const BROWSER_WAIT_DEFAULT = 10, BROWSER_WAIT_MIN = 1, BROWSER_WAIT_MAX = 60
  export function parseBrowserAction(v: unknown): BrowserAction            // throws on anything else; exact keys
  export function actionText(a: BrowserAction, itemName: (id: string) => string | null): string
  export function recordingBlockers(steps: BrowserAction[]): { index: number; reason: string }[]
  ```
  `actionText` wording (exact, the review list, failure text and `recording_get` share it):
  `Open <url>` · `Go back` / `Go forward` / `Reload` · `Click <role> "<name>"` · `Type "<text>" in <role> "<name>"` ·
  `Choose "<v1>, <v2>" in <role> "<name>"` · `Press <key> in <role> "<name>"` · `Switch to tab <index+1>` ·
  `Accept the dialog` / `Dismiss the dialog` (+ ` with "<text>"`) · `<Field label> ← vault item "<name>" (<field>)` or
  `<Field label> ← pick a vault item` · `Grab <role> "<name>" as <name>` · `Upload a file (not supported)`.
  A `frame` adds ` in frame <host>`; an `ask` adds ` (asked each run: <label>)`.
  `recordingBlockers` reasons: `"Pick a vault item"`, `"File uploads can't be replayed"`.
- Produces (in `workflows.ts`): `| (StepBase & Fails & { kind: 'browser'; agent: string; actions: BrowserAction[]; waitSeconds?: number })`, `'browser'` in `FAILING_KINDS`.

- [ ] **Step 1: Write failing tests**
  - `parseBrowserAction` round-trips every variant; rejects unknown `op`, extra keys, `nth < 0`, `key: 'F5'`, grab name `"Total"`.
  - `actionText({op:'click', target:{role:'button', name:'Sign in', nth:0}}, () => null)` → `'Click button "Sign in"'`; fill with item `"i1"` named `Portal`, field `password` → `'Password ← vault item "Portal" (password)'`.
  - `recordingBlockers([{op:'fill',…,item:null,field:'password'},{op:'unsupported',what:'upload'}])` → two entries, indices 0 and 1, reasons as above.
  - `parseStep({kind:'browser', …, waitSeconds: 99})` clamps to 60; missing `waitSeconds` stays absent; `onFailure:'branch'` kept.
  - `problemsOf`: no actions → `"Record the steps first"`; fill with `item:null` → `"Pick a vault item"`; unsupported → `"File uploads can't be replayed"`; agent with `browser: false` → `"This agent has no ZumiBot browser"`; Zumi Bot → existing agent rule.
- [ ] **Step 2: Run, expect FAIL**: `npx vitest run --project shared browserRecording workflowInput workflowGraph`
- [ ] **Step 3: Implement.** `problemsOf`'s `agents` items gain `browser: boolean` (false for Codex, ACP and remote agents); update its callers (`workflowRunner`, `workflowEditing`, the editor) to pass it from the engine.
- [ ] **Step 4: Run, expect PASS**; `npm run typecheck` (fix every exhaustive `switch` on `kind` the compiler flags with a minimal case; Task 10 fills the UI ones).

### Task 2: Target description and matching

**Files:**
- Modify: `zumi-bot-server/backend/src/core/browser/browserObservation.ts` (`describe`)
- Create: `zumi-bot-server/shared/src/browserMatch.ts`
- Test: `zumi-bot-server/shared/tests/browserMatch.test.ts`, `backend/tests/core/chromiumAdapter.test.ts`

**Interfaces:**
- Produces: `export const sameName = (a: string, b: string): boolean` (collapse whitespace, trim, `toLocaleLowerCase`) and
  `export function matchTarget<T extends { role: string; name: string; frame?: string }>(els: T[], t: RecTarget): { el: T } | { error: 'none' | 'ambiguous' }`
  (one match → it; several and `els[nth]` among matches exists → that one; otherwise `none` if zero, `ambiguous` if too few for `nth`).
- `describe`: `<input type=submit|button|reset>` → role `button`, name from `value` (else `aria-label`).

- [ ] **Step 1: Failing tests**: three "Delete" buttons, `nth: 2` → third; `nth: 3` → `ambiguous`; `" Sign   In "` matches `"sign in"`; frame host mismatch → `none`. Real-Chrome test: observation of `<input type=submit value="Go">` has `{role:'button', name:'Go'}`.
- [ ] **Step 2: Run, expect FAIL**: `npx vitest run --project shared browserMatch` and `npx vitest run --project backend chromiumAdapter -t "submit"`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**

### Task 3: Recorder in the browser worker

**Files:**
- Create: `zumi-bot-server/backend/src/core/browser/browserRecorder.ts` (page script + CDP wiring)
- Modify: `zumi-bot-server/backend/src/core/browser/chromiumAdapter.ts`, `types.ts` (`BrowserInstance`), `browserWorker.ts`, `workerAdapter.ts`
- Test: `zumi-bot-server/backend/tests/core/chromiumAdapter.test.ts`

**Interfaces:**
- Produces on `BrowserInstance`:
  ```ts
  startRecording(onEvent: (e: RawRecEvent) => void): Promise<void>
  stopRecording(): Promise<void>
  ```
  ```ts
  export type RawRecEvent = { tabId: string } & (
    | { kind: 'click'; target: RecTarget }
    | { kind: 'value'; target: RecTarget; value: string; password: boolean } // final value on blur/next action
    | { kind: 'select'; target: RecTarget; values: string[] }
    | { kind: 'press'; target: RecTarget; key: 'Enter' | 'Tab' | 'Escape' }
    | { kind: 'grab'; target: RecTarget; text: string }
    | { kind: 'fileChooser' })
  ```
  (in `types.ts`; `RawRecEvent.value` is the only place a typed value exists, worker → manager only).
- Worker request ops `startRecording`/`stopRecording` and a worker → adapter event line `{event: 'record', e}`; `workerEnv`'s debug-var drop already covers it.

- [ ] **Step 1: Failing real-Chrome tests** (fixture HTML via `page.setContent` as existing tests do): a trusted click (CDP `Input.dispatchMouseEvent`) on `<button>Save</button>` yields `{kind:'click', target:{role:'button', name:'Save', nth:0}}`; `button.click()` from page script yields nothing; typing "abc" then Tab yields one `value` `"abc"` and one `press Tab`; a page that overwrites `window.__rec`/`EventTarget.prototype.addEventListener` after load still records; nothing is emitted before `startRecording` or after `stopRecording`; a `grab` mode toggle (`setGrab(true)` on the instance) makes the next click yield `grab` with the element's `innerText`, not `click`.
- [ ] **Step 2: Run, expect FAIL**: `npx vitest run --project backend chromiumAdapter -t "record"`
- [ ] **Step 3: Implement.** `Page.addScriptToEvaluateOnNewDocument({source, worldName:'zumibot-rec', runImmediately:true})` plus `Runtime.addBinding({name, executionContextName:'zumibot-rec'})` per tab (new tabs too); listeners in capture phase, `isTrusted` only; `nth` computed against the same `describe` + `SELECTOR` as observation (import the function source, don't copy it). Add `setGrab(on: boolean): void` to `BrowserInstance`.
- [ ] **Step 4: Run, expect PASS.**

### Task 4: Recording session in the manager (classify, fold, stream)

**Files:**
- Create: `zumi-bot-server/backend/src/core/browser/recordingSession.ts` (pure fold + classify)
- Modify: `zumi-bot-server/backend/src/core/browser/browserManager.ts`, `types.ts` (`BrowserManager`), `shared/src/browser.ts` (`BrowserRequest`, messages, parser), `backend/src/http/browserSocket.ts`
- Modify: vault deps in `browserManager.ts` (`BrowserVaultDeps`): add `grantedValues(agent: string): { item: string; field: VaultFillField; value: string; secret: boolean }[]` implemented in `core/vault/vaultStore.ts` (TOTP `code` computed at call time through `auth/totp.ts`)
- Test: `backend/tests/core/recordingSession.test.ts`, `backend/tests/core/browserManager.test.ts`, `backend/tests/http/browserSocket.test.ts`, `shared/tests/browserWire.test.ts`

**Interfaces:**
- Produces in `recordingSession.ts`:
  ```ts
  export function classifyValue(v: { value: string; password: boolean; target: RecTarget },
    granted: ReturnType<BrowserVaultDeps['grantedValues']>, secrets: { values: string[]; cards: string[] }): BrowserAction
  export class RecordingFold { push(a: BrowserAction): void; get steps(): BrowserAction[]; get full(): boolean }
  ```
  Classification order is spec §1 rules 1–4. Fold: a `click` immediately before a `type`/`fill` on the same target is dropped; two `type` on the same target keep the last; stops accepting at 200 (`full`).
- `BrowserRequest` gains `| { op: 'record'; watchId: number; on: boolean }` and `| { op: 'grab'; watchId: number; on: boolean }`;
  server message `BrowserRecordMessage = { type: 'recording'; watchId: number; state: 'on' | 'off'; steps: BrowserAction[]; reason?: 'stopped' | 'control' | 'restart' | 'full' }`.
- `BrowserManager` gains `record(viewerId: string, on: boolean): Promise<void>` (on requires control; starts `takeControl` when the viewer has none) and `grab(viewerId, on)`. Panel `navigate` commands (`navigate`, `back`, `forward`, `reload`, `selectTab`, `dialog`) push `open`/`back`/…/`tab`/`dialog` while recording; `fileChooser` pushes `unsupported`. The draft is handed to `onRecordingEnded(agent, steps, startUrl)` (dep, wired in Task 5).

- [ ] **Step 1: Failing tests**
  - `classifyValue`: value equal to granted `password` of `i1` → `{op:'fill', item:'i1', field:'password'}`; same for `username`; password field with no match → `{op:'fill', item:null, field:'password'}`; `"my pw is hunter22"` where `hunter22` is any item's secret → unmapped fill; `"March"` → `{op:'type', text:'March'}`. The returned object never contains the secret (`JSON.stringify` check).
  - Manager: recording without control is refused unless control can be taken; losing control (viewer disconnect) ends with `reason:'control'` and calls `onRecordingEnded` once with steps so far; agent `run` commands during recording add no steps; browser restart ends with `reason:'restart'`.
  - Socket: `record` from a watcher that is not the controller → error response; the `recording` message carries steps only, and no `value` key ever appears in any message sent (spy on `json`).
- [ ] **Step 2: Run, expect FAIL**: `npx vitest run --project backend recordingSession browserManager browserSocket` and `npx vitest run --project shared browserWire`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**

### Task 5: Recording store and RPCs

**Files:**
- Create: `zumi-bot-server/backend/src/core/browser/recordingStore.ts`
- Modify: `backend/src/app.ts` (build store, wire `onRecordingEnded`, rename/remove in the agent pipeline after vault grants), `backend/src/rpc/handlers.ts`, `shared/src/types.ts`, `frontend/src/net/api.ts`, `zumi-bot-server/deploy/sync.mjs` (carry `browser-recordings.json` like `workflow-messages.json`)
- Test: `backend/tests/core/recordingStore.test.ts`, `backend/tests/core/agentsSync.test.ts`

**Interfaces:**
- `class RecordingStore { constructor(file: string); list(): Promise<BrowserRecording[]>; get(id: string): Promise<BrowserRecording | null>; add(r: Omit<BrowserRecording, 'id' | 'createdAt'>): Promise<BrowserRecording>; update(id: string, steps: BrowserAction[], title: string): Promise<BrowserRecording>; remove(id: string): Promise<void>; renameAgent(from: string, to: string): Promise<void>; removeAgents(names: readonly string[]): Promise<void> }` — file `<data>/browser-recordings.json`, 0600, one write queue, `RECORDINGS_MAX` oldest dropped, every step re-parsed with `parseBrowserAction` on read and write.
- RPCs: `recordings:list` → `BrowserRecording[]` (newest first); `recordings:get {id}`; `recordings:save {id, title, steps}` (the review's edits); `recordings:remove {id}`. Event `recordings:changed` (no payload). Title default: `<page title> · <date>` from the first `open`.

- [ ] **Step 1: Failing tests**: 21st add drops the oldest; a step with a stray `value` key in the file is refused on read (entry skipped, logged by id); rename moves `agent`; `removeAgents` deletes; handler refuses unknown keys and a `steps` array over 200.
- [ ] **Step 2: Run, expect FAIL**: `npx vitest run --project backend recordingStore agentsSync`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**

### Task 6: Recording UI in the browser panel

**Files:**
- Create: `zumi-bot-server/frontend/src/state/browserRecording.ts` (pure review model), `frontend/src/components/BrowserRecording.tsx`
- Modify: `frontend/src/components/BrowserPanel.tsx`, `frontend/src/net/browser.ts`, `frontend/src/styles/browser.css`
- Test: `frontend/tests/browserRecording.test.ts`

**Interfaces:**
- `state/browserRecording.ts`: `type ReviewStep = { action: BrowserAction; text: string; blocker?: string }`;
  `reviewOf(steps: BrowserAction[], items: VaultListItem[]): ReviewStep[]`; `setAsk(steps, index, label: string | null): BrowserAction[]` (on `type`/`open` only; default label `Value N`, N = count of asked steps + 1); `setItem(steps, index, item: string): BrowserAction[]`; `removeStep`; `editText`; `pickableItems(field: VaultFillField, items: VaultListItem[]): VaultListItem[]` (granted to the agent, kind has the field); `canMake(steps): boolean` (= no blockers).
- Make workflow step: opens a new Zumi Bot chat with composer draft, exact text:
  `Make a workflow from my browser recording "<title>" (recording <id>).` — use the existing new-chat + draft mechanism (find how `clearDraft`/chat drafts are stored; do not send).
- Record toggle (`browser-record`, red chip `browser-record-chip` "Recording · N steps", tooltip: "Records what you do here. Start signed out if this will run on another server."), Grab tool (`browser-grab`), list (`browser-rec-steps`), Discard (`browser-rec-discard`, confirm), Make workflow step (`browser-rec-make`, disabled with the first blocker's reason as title).

- [ ] **Step 1: Failing tests** for every `state/browserRecording.ts` function, including: `setAsk` on a `click` is a no-op; `canMake` false with an unmapped fill; labels number from 1.
- [ ] **Step 2: Run, expect FAIL**: `npx vitest run --project frontend browserRecording`
- [ ] **Step 3: Implement** the model, then the component (phone: bottom sheet like the files sheet in `BrowserFiles.tsx`).
- [ ] **Step 4: Run, expect PASS**; manual check in the preview: record a click and a typed value on any page, Stop, mark ask, Make workflow step opens Zumi Bot with the draft.

### Task 7: Replay — worker commands and the runner's Browser step

**Files:**
- Modify: `shared/src/browser.ts` (`BrowserCommand`), `backend/src/core/browser/chromiumAdapter.ts`, `browserTools.ts` (agents never get the new ops: refuse them in the tool parser)
- Create: `zumi-bot-server/backend/src/core/workflows/browserStep.ts`
- Modify: `backend/src/core/workflows/workflowRunner.ts` (`begin` case `browser`, `recover`), `backend/src/app.ts` (runner deps)
- Test: `backend/tests/core/browserStep.test.ts`, `backend/tests/core/workflowRunner.test.ts`, `backend/tests/core/chromiumAdapter.test.ts`

**Interfaces:**
- `BrowserCommand` gains `| { op: 'find'; target: RecTarget }` → `{ok:true, data:{stamp, ref}}` or code `not_found`/`ambiguous` (worker queries every element matching `SELECTOR` in the target frame, `describe`s them, `matchTarget`; registers the ref in the current observation); `| { op: 'press'; stamp; ref; key }`; `| { op: 'grab'; stamp; ref }` → `{text}` (cut to 2 000 + `SCRUB_MARGIN`, scrubbed by the manager like every result).
- `browserStep.ts`:
  ```ts
  export interface BrowserStepDeps { run(owner: BrowserOwner, c: BrowserCommand, s: AbortSignal): Promise<BrowserResult>; profileOf(agent: string): Promise<string>; itemName(id: string): string | null; downloadsSince(owner: BrowserOwner, mark: number): Promise<{ name: string; path: string }[]>; copyDownloads(runId: string, files: { name: string; path: string }[]): Promise<{ name: string; path: string }[]>; sleep(ms: number, s: AbortSignal): Promise<void>; endTurn(turnId: string): Promise<void> }
  export type BrowserStepResult = { ok: true; output: string } | { ok: false; error: string; output: string }
  export function replayBrowserStep(d: BrowserStepDeps, step: BrowserStep, ctx: TemplateCtx, owner: BrowserOwner, signal: AbortSignal): Promise<BrowserStepResult>
  export function failureText(step: BrowserStep, failedAt: number, reason: string, page: string, itemName: (id: string) => string | null): string
  ```
  Owner: `{profileId, chatId: 'workflow:' + runId, turnId: visitId + ':' + attempt}` (Retry gets a new attempt). Each action: `find` (retry every 500 ms until `waitSeconds`), act (`click`/`type` with `fillTemplate(text, ctx, 'raw')`/`select`/`press`/`fillVault`/`navigate`/`selectTab`/`dialog`/`grab`), then wait for load state within the same budget. `open` with `ask`: fill only path/query (reuse the HTTP step's encoding, host literal). Unapproved card → `"Card not approved for <site>"`. Unexpected dialog → `"The page opened a dialog"`.
  Output JSON `{url, title, text, grabbed, downloads}`; failure text format exactly as spec §3 (`✓` done, `✗` failed, `–` not reached; header `Step N of M: <reason>. Page: <host><path>`); reason for a missed element: `couldn't find <role> "<name>" within <n> s`.
  `tab {index}` counts the tabs open when the replay started, then the ones it opened, in opening order. Downloads land in
  `<data>/workflow-files/<runId>/`; `WorkflowStore`'s run pruning removes that folder with the run.
  Runner: like `request()` — out of the queue, `finishVisit` with `{status:'failed', error, output}` or done with `output`. `recover()` fails a running `browser` visit with `"Interrupted by a restart"`. Stop aborts and calls `endTurn`.

- [ ] **Step 1: Failing tests** (fake `BrowserStepDeps`): success path output JSON shape; `nth` honoured; element missing → failure text exact string for a 3-step fixture; `{{trigger.text}}` filled in `type`; vault fill sends `fillVault` with the item id and never sees a value; abort during the wait → resolves failed `"Stopped"` with `endTurn` called and no reservation (Task 8 hook not called); output `text` 20 000 cap; real Chrome: `find` on a page with 400 buttons finds the 350th by name; runner: restart → `"Interrupted by a restart"`, `error` port receives `failureText` + output.
- [ ] **Step 2: Run, expect FAIL**: `npx vitest run --project backend browserStep workflowRunner chromiumAdapter`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**

### Task 8: Browser handover reservation

**Files:**
- Modify: `backend/src/core/browser/browserLeases.ts`, `browserManager.ts`, `types.ts`, `backend/src/core/workflows/workflowRunner.ts`, `workflowAgentSteps.ts`
- Test: `backend/tests/core/browserLeases.test.ts`, `backend/tests/core/browserManager.test.ts`, `backend/tests/core/workflowRunner.test.ts`

**Interfaces:**
- `BrowserManager.reserve(agent: string, key: string, ms: number): Promise<void>` — called by the runner when a Browser visit ends (done or failed, not stopped) before `endTurn`; keeps the entry alive (no idle stop) and makes `hasDemand` true.
- `BrowserManager.handOver(key: string, chatId: string): void` — runner calls it when it starts an Agent step of the same agent whose visit inputs come from the reserving visit (any port); the first `acquire` with that `chatId` takes the lease ahead of every waiter.
- `BrowserManager.dropReservation(key: string): void` — run stop/end, or 120 000 ms elapsed.

- [ ] **Step 1: Failing tests**: after `reserve`, no viewer, `endTurn` does not stop the browser and tabs remain; another chat's acquire waits while a handed-over chat's acquire succeeds first; expiry → idle rules resume (browser stops); run Stop drops it; an Agent step of a different agent gets no hand-over.
- [ ] **Step 2: Run, expect FAIL**: `npx vitest run --project backend browserLeases browserManager workflowRunner`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**

### Task 9: Zumi Bot — `recording_get` and the authoring `browser` step

**Files:**
- Modify: `backend/src/core/automations/automationTools.ts`, `authoring.ts`, `automationService.ts`, `automationBridge.ts` (tool list), `shared/src/zumiBot.ts` (prompt paragraph)
- Test: `backend/tests/core/automationTools.test.ts`, `automationAuthoring.test.ts`, `automationService.test.ts`

**Interfaces:**
- Tool `recording_get {id}` → `{id, title, agent, steps: string[] (actionText, numbered), asks: string[] (labels), grabs: string[]}`. Never ids of vault items or values.
- Authoring step `{handle, name, kind:'browser', agent, recording?, inputs?: Record<string, string>, waitSeconds?, onFailure?}`: on save the service loads the recording (unknown id → refusal `"No recording <id>"`; recording agent ≠ step agent → refusal naming both), copies `steps` into `actions`, replaces each asked action's `text`/`url` with `inputs[label] ?? '{{input}}'`; refuses a recording with blockers (`recordingBlockers`). On an edit without `recording`, stored `actions` are kept (by handle). `workflow_get` returns a browser step as `{…, actions: string[] (actionText)}` (read-only view; sending `actions` back is ignored).
- Prompt paragraph (exact, appended to Zumi Bot's prompt in `zumiBot.ts`): "A browser recording becomes a Browser step: call recording_get, then save a step with kind \"browser\", the recording's agent and its id, inputs for each asked label, and onFailure \"branch\". Always connect its error port to an Agent step of the same agent with this prompt: \"A recorded browser replay stopped. The steps, which ones are done, and where it stopped are below. Finish the remaining steps from the page your browser is on; don't repeat steps marked done.\" followed by {{input}}."

- [ ] **Step 1: Failing tests** for each refusal above, the copy and template substitution, edit-keeps-actions, and that no tool result contains a vault item id (search the JSON for the fixture's id).
- [ ] **Step 2: Run, expect FAIL**: `npx vitest run --project backend automationTools automationAuthoring automationService`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**

### Task 10: Canvas — palette, icon, inspector, Record again, Run step

**Files:**
- Modify: `frontend/src/components/StepInspector.tsx`, `WorkflowIcons.tsx`, `frontend/src/state/workflowCanvas.ts`, `BrowserPanel.tsx` (Record-again mode), backend `workflows:testStep` path for `browser`
- Test: `frontend/tests/workflowCanvas.test.ts`, `backend/tests/core/workflowEditing.test.ts`

**Interfaces:**
- Palette entry **Browser**; inspector: agent picker (agents with `browser: true`), wait (1–60 s), action list reusing `state/browserRecording.ts` edits plus a template field for asked values, **Record again** (`wf-browser-record`): opens that agent's browser panel in Record-again mode keyed by `{workflowId, stepId}`; its Make button reads **Replace steps** and, after a confirm, writes the new actions into the draft step (no Zumi Bot).
- Run step for `browser` uses `replayBrowserStep` with a test owner and no reservation.

- [ ] **Step 1: Failing tests**: `workflowCanvas` creates a `browser` step with defaults and no actions; replacing actions keeps id/handle/edges; `testStep` on a browser step returns its output.
- [ ] **Step 2: Run, expect FAIL**: `npx vitest run --project frontend workflowCanvas` and `npx vitest run --project backend workflowEditing`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**; manual: add Browser from palette, Record again, Replace steps, Run step in the preview.

### Task 11: End-to-end, docs

**Files:**
- Modify: `zumi-bot-server/e2e/fixtures/browser-site.mjs` (`/rec/login`, `/rec/form`, `/rec/report.csv`, and a `?v=2` variant with the button renamed)
- Create: `zumi-bot-server/e2e/recording.e2e.mjs`; root `package.json` script `"e2e:recording": "npm run build && node zumi-bot-server/e2e/recording.e2e.mjs"`
- Create: `docs/architecture/browser-recording.md`; pointer line in `CLAUDE.md` Docs by area; add the doc to `zumi-bot-server/backend/src/core/browser/CLAUDE.md`
- Modify: `docs/architecture/browser.md`, `workflow-steps.md`, `zumi-bot-automations.md`, `data.md` (`browser-recordings.json`, `workflow-files/<runId>/`), `docs/architecture/e2e.md`, a user page in `zumi-bot-docs` (record and replay), `CHANGELOG.md` unreleased section

- [ ] **Step 1: Write the e2e**: synthetic vault login granted to a fake agent; drive the viewer over the browser WebSocket to record sign-in (password typed by hand) + form + download; assert the stored recording holds the item id and no password; save a workflow through `workflow_save` with the browser step + rescue agent step; run it → done, output has the download path; switch the fixture to `?v=2` → Browser visit fails with the exact failure text, the rescue Agent step starts and its first `browser_observe` sees the same tab URL (handover).
- [ ] **Step 2: Run**: `npm run e2e:recording` — expect PASS. Then `npm test`, `npm run typecheck`, `npm run e2e:browser`, `npm run e2e:vault` — all PASS.
- [ ] **Step 3: Write the docs**; run `npx vitest run --project shared repoDocs` (CLAUDE.md size) — PASS.
