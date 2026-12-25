# Proof Reel v1 Implementation Plan

> **For agentic workers:** Codex implements one task at a time, test-first. The main session reviews every diff before the next task starts. Steps use checkbox (`- [ ]`) syntax for tracking. **There are no commit steps: do not commit.**

**Goal:** When an agent finishes a task card, it films itself using the new feature in its own ZumiBot browser, and the clip shows on the card for review.

**Architecture:** A hidden "proof turn" runs in the task chat after the work turn, its goal and its check have ended. Four proof tools, live only in that turn, drive a recorder in the browser worker: a second screencast, a secret check that holds every frame, and `ffmpeg`. `ProofService` owns the state on the card, `ProofStore` owns the files, and the card plays the clip with captions and pointer drawn over it.

**Tech Stack:** TypeScript, Node >= 22, Playwright's CDP sessions, system `ffmpeg` with `libx264`, React 19, Vitest. No new npm packages.

**Spec:** [Proof Reel design](../specs/2026-12-23-proof-reel-design.md). Read it with this plan; section numbers below (§) are the spec's.

## Global Constraints

- Work only in this worktree. Never commit, never bare `git stash`. Never edit `/home/mhdaljuboori/Developments/Desktop/ClaudeBot`.
- 25 frames/s, H.264 MP4, `yuv420p`, fast start. JPEG quality 90. Bitrate cap 2000k, so 90 s stays under 25 MB.
- 2x when Chrome draws on a real GPU, else 1x. The live viewer stays at 10 frames/s with its own quality rules, untouched.
- Limits: 8 steps, title 80 characters, note and reason 300, 90 s of kept video, 25 MB, 10 minutes per proof turn.
- Keep 500 ms before and 1200 ms after each action or mark. Stillness is never used to trim.
- No tool takes a file, picture or video. Only the worker writes clips.
- Unapproved frames stay in memory. Any doubt (failed check, unreadable frame, unreadable Vault) drops frames.
- Secrets never reach logs, URLs or errors. Log codes, never page text, step titles or paths.
- Folders 0700, files 0600. `proofs/` stays out of sync and backup.
- Tests never touch `~/.config/zumibot-vault`: `ZUMIBOT_VAULT_KEY_FILE` points to a temp folder.
- Comments are short and say *why*. Logic stays out of components, in `frontend/src/state/`.
- Stop every browser, server and `ffmpeg` a test starts.

## Review Focus

1. **A proof turn that changes files, forever.** The check reruns, ends, and would ask for another proof. Expected: a rerun never starts a proof (Task 7).
2. **A secret split across elements** (`<span>abc</span><span>def</span>`), or shown for less than one check interval. Expected: not in the clip (Task 4).
3. **The user writes in the chat while the proof runs.** Expected: the message waits for the next turn and is not absorbed into the proof turn (Task 6).
4. **The user controls the browser, or its lease is held elsewhere, when a proof wants to restart it.** Expected: the browser is not closed under them; the proof says why it did not run (Task 5).
5. **The server stops in the middle of a recording.** Expected: the card says "server restarted", the half-made files go, an older finished proof stays (Tasks 6 and 7).

## File map

| File | Responsibility |
|---|---|
| `shared/src/proof.ts` | Types, limits, trimming, time map, labels. Pure |
| `backend/src/core/browser/proofEncoder.ts` | Finds `ffmpeg`, feeds it, enforces size and length |
| `backend/src/core/browser/proofWatch.ts` | The isolated-world observer and what it reports |
| `backend/src/core/browser/proofCapture.ts` | Screencast, hold-check-release, pauses, pointer events |
| `backend/src/core/browser/browserLaunch.ts` | Launch flags and the GPU decision |
| `backend/src/core/proof/proofStore.ts` | `<data>/proofs`: save, replace, delete, sweep, frame cut |
| `backend/src/core/proof/proofPrompt.ts` | The hidden message |
| `backend/src/core/proof/proofService.ts` | When a proof runs, its tools, its result, stale marks |
| `backend/src/wiring/proof.ts`, `http/proofs.ts`, `rpc/handlers/proofHandlers.ts` | Wiring, file route, RPC |
| `frontend/src/state/proof.ts` | Panel states, active step, overlay positions |
| `frontend/src/components/ProofPanel.tsx`, `ProofPlayer.tsx`, `styles/proof.css` | The card's Proof section |

---

### Task 0: Worktree set-up

- [ ] Link the worktree's `node_modules` as the project memory "Worktree node_modules" says, so `@zumibot/*` resolves to this worktree and not the main checkout.
- [ ] Run `node -e "console.log(require('fs').realpathSync('node_modules/@zumibot/shared'))"` from the worktree root. Expected: a path inside this worktree.
- [ ] Run `npm run typecheck` and `npx vitest run --project shared`. Expected: both pass before any change.

### Task 1: Shared types, trimming and time map

**Files:** Create `shared/src/proof.ts`, `shared/tests/proof.test.ts`. Modify `shared/src/todos.ts` (`TodoItem`). Paths are under `zumi-bot-server/`.

**Interfaces — Produces:**

```ts
export const PROOF = { fps: 25, before: 500, after: 1200, steps: 8, title: 80, note: 300, maxMs: 90_000, maxBytes: 25 * 1024 * 1024, turnMs: 600_000 } as const
export type ProofState = 'recording' | 'ready' | 'failed' | 'none'
export type ProofReason = 'noUi' | 'appNotStarted' | 'noBrowser' | 'browserBusy' | 'vault' | 'approval' | 'stopped' | 'timeLimit' | 'restarted' | 'noTools' | 'other'
export type ProofStepState = 'done' | 'failed' | 'notReached'
export type ProofSkip = 'signIn' | 'limit' | 'secret'
export interface ProofStep { title: string; state: ProofStepState; note?: string; atMs: number | null; skip?: ProofSkip }
export interface TodoProof {
  id: string; at: number; chatId: string; host: string // the machine that holds the files
  state: ProofState; kind: 'clip' | 'pictures' | null; durationMs: number; steps: ProofStep[]
  reason?: ProofReason; said?: string // said: the agent's own words, scrubbed
  stale?: true; filesChanged?: true
}
export type PointerKind = 'move' | 'click' | 'type'
export interface PointerEvent { atMs: number; x: number; y: number; kind: PointerKind } // x, y: 0 to 1 of the page
export interface ProofManifest { v: 1; width: number; height: number; durationMs: number; pointer: PointerEvent[]; skips: { atMs: number; why: ProofSkip }[] }
export class ProofTimeline {
  begin(id: string, at: number): void
  end(id: string, at: number): void
  /** null: cannot be known yet at `now`. */
  kept(tick: number, now: number): boolean | null
}
/** Wall time to clip time, fed with each written tick; null when that moment was cut and nothing after it was kept. */
export class ProofClock { wrote(tick: number): void; clipMs(at: number): number | null; durationMs(): number }
export function proofReasonText(p: Pick<TodoProof, 'reason' | 'said'>): string
```

`TodoItem` gains `recordProof?: true` and `proof?: TodoProof`.

- [ ] **Write failing tests**, one `it` each:
  - one action 1000–1200 keeps ticks 500 through 2400 and cuts 499 and 2401
  - actions 1000–1100 and 2500–2600 join (2300 and 2000 are one window); 1000–1100 and 9000–9100 leave 5000 cut
  - `kept(tick, now)` is `null` while `now < tick + 500` and no window holds it, and `true` at once inside an open action
  - an action without `end` keeps every later tick until `end` is called
  - `clipMs` after writing ticks 500..900 and 5000..5400 (40 ms apart): `clipMs(5000)` equals `11 * 40`; `clipMs(3000)` equals `clipMs(5000)`; `clipMs(9999)` is `null`
  - every `ProofReason` has its own sentence; `other` shows `said`; an empty `said` gives "The agent gave no reason."
- [ ] Run `npx vitest run --project shared -t proof`. Expected: FAIL, module missing. Implement. Run again: PASS.
- [ ] Reason sentences (exact copy): `noUi` "This change has no screen to show." · `appNotStarted` "The app did not start." · `noBrowser` "This server has no browser to film with." · `browserBusy` "The agent's browser was in use." · `vault` "The Vault could not be read, so nothing was filmed." · `approval` "Nobody approved starting the app." · `stopped` "The recording was stopped." · `timeLimit` "The recording took longer than 10 minutes." · `restarted` "The server restarted during the recording." · `noTools` "This agent's engine cannot record."

### Task 2: Encoder

**Files:** Create `backend/src/core/browser/proofEncoder.ts`, `backend/tests/core/proofEncoder.test.ts`.

**Interfaces — Consumes:** `PROOF`. **Produces:**

```ts
export function findEncoder(env: NodeJS.ProcessEnv): Promise<string | null> // the ffmpeg path only when `-encoders` lists libx264
export class ProofEncoder {
  constructor(o: { ffmpeg: string; out: string; maxMs?: number; maxBytes?: number })
  write(jpeg: Buffer): 'ok' | 'limit' | 'failed'
  finish(): Promise<{ ok: boolean; frames: number; bytes: number }>
  kill(): Promise<void>
}
export function cutFrame(ffmpeg: string, clip: string, atMs: number, out: string): Promise<boolean>
```

Arguments, as measured in the spike: `-f image2pipe -c:v mjpeg -framerate 25 -i - -vf scale=in_range=pc:out_range=tv,format=yuv420p -c:v libx264 -preset veryfast -crf 23 -maxrate 2000k -bufsize 4000k -movflags +faststart`.

- [ ] **Write failing tests** with real `ffmpeg` (skip the file when `findEncoder` is null, and say so in the test name):
  - 50 frames give a file `ffprobe` reads as `h264`, `yuv420p`, `25/1`, 50 frames
  - `write` answers `'limit'` at `maxMs: 400` after 10 frames, and the file still plays
  - more than 32 MB waiting in stdin answers `'failed'` instead of growing memory
  - `kill` leaves no process and no output file
  - `findEncoder` is `null` for a fake `ffmpeg` script that lists no `libx264`, and for an empty `PATH`
  - `cutFrame` at 400 ms of a red-then-blue clip gives a blue picture
- [ ] Run `npx vitest run --project backend proofEncoder`: FAIL, then implement, then PASS.

### Task 3: Browser launch for filming

**Files:** Create `backend/src/core/browser/browserLaunch.ts`, `backend/tests/core/browserLaunch.test.ts`. Modify `chromiumAdapter.ts` (`launch`), `shared/src/browser.ts` (`BrowserConfig`), `backend/tests/core/chromiumAdapter.test.ts`.

**Interfaces — Produces:**

```ts
// BrowserConfig gains: film?: true
export function launchArgs(scale: number, gpu: boolean): string[]
export function isRealGpu(renderer: string | null): boolean // false for null, SwiftShader, llvmpipe, softpipe, "Basic Render"
export function filmScale(gpu: boolean): 1 | 2
// BrowserInstance gains: readonly scale: number
```

GPU flags: `--enable-gpu --use-angle=gl-egl --ignore-gpu-blocklist`. With `config.film`, `launch` starts at 2x with those flags and reads the WebGL renderer from a blank page. A software renderer, no WebGL or a failed start closes that browser and starts again at 1x with today's flags. The worker reports the answer and `workerAdapter.ts`, which lives in the server, remembers it: each browser gets a new worker, so nothing inside one lasts. The double start then happens once per server run. The spike showed why this check matters: these flags with software drawing gave 12 frames/s. Without `film`, the arguments are byte for byte what they are today.

- [ ] **Write failing tests:** `launchArgs(2, false)` equals `['--force-device-scale-factor=2']`; `isRealGpu` table with the spike's NVIDIA string (true), `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device ...))` (false), `ANGLE (Mesa, llvmpipe (LLVM 17), OpenGL ES 3.2)` (false), `null` (false).
- [ ] **Real Chrome tests:** a `film` launch reports a scale equal to `devicePixelRatio` in the page; with `__EGL_VENDOR_LIBRARY_FILENAMES` set to the Mesa file and `LIBGL_ALWAYS_SOFTWARE=1`, it ends at 1x and leaves one Chrome running, not two.
- [ ] Run `npx vitest run --project backend browserLaunch` and `npx vitest run --project backend-serial chromiumAdapter`: FAIL, implement, PASS.

### Task 4: Capture with hold, check, release

**Files:** Create `backend/src/core/browser/proofWatch.ts`, `proofCapture.ts`, `backend/tests/core/proofCapture.test.ts` (pure, fake CDP session), `backend/tests/core/proofChrome.test.ts` (real Chrome; add it to `REAL_BROWSER` and `LINUX_ONLY` in `backend/vitest.config.ts`). Modify `chromiumAdapter.ts`, `browserWorker.ts`, `workerAdapter.ts`, `types.ts`.

**Interfaces — Consumes:** Tasks 1–3. **Produces**, on `BrowserInstance`:

```ts
startProof(o: { dir: string; origin: string; ffmpeg: string | null }, on: (e: ProofEvent) => void): Promise<void>
markProof(m: { step: number; state: 'start' | 'done' | 'failed' }): Promise<void>
pauseProof(why: 'signIn' | 'control' | 'help' | null): Promise<void> // null: resume
releaseProof(checkId: number, clean: boolean): Promise<void>
finishProof(): Promise<ProofClip>

export type ProofEvent = { kind: 'check'; id: number; text: string[] } | { kind: 'limit' } | { kind: 'failed' }
export interface ProofClip {
  kind: 'clip' | 'pictures' | null
  manifest: ProofManifest
  steps: { atMs: number | null; skip?: ProofSkip }[]
}
```

`ProofEvent.text` may hold a secret. It goes worker to server only, is compared, and is never logged or stored.

Rules the implementer cannot guess:

- The buffer keeps the newest frame per 40 ms tick, about 2 s of them, so 60 frames/s of input does not fill memory.
- Checks run every 250 ms and once at each mark. A check covers frames stamped before the check **started**. `clean: false`, a throw or no answer in 2 s drops every frame since the last clean check and records a `secret` skip.
- The observer runs in its own isolated world in every frame of the page. It reports `document.body.innerText`, open shadow roots, every field value, `alt`, `title`, `placeholder` and `aria-label`, plus the nearest block's `innerText` for each mutation since the last check. Reading whole blocks is what catches a secret split across elements.
- A child frame the observer cannot reach counts as a failed check.
- Filming pauses by itself while a visible `input[type=password]` or `[autocomplete=one-time-code]` exists in any frame, and while the active tab's origin is not `origin`. The observer reports a password field in the same check, so frames from before the pause are covered by it.
- `execute` marks the start and end of every command inside an open step on the timeline, and records pointer events for click, hover, type and select at the element's centre.
- Without `ffmpeg`, or after the encoder fails: `step-<n>.jpg` from the last clean frame at each `done` or `failed` mark. `poster.jpg` is the first clean frame inside a step.
- The capture follows the active tab: a tab change moves the CDP session.
- `workerAdapter` closes a browser whose request takes longer than `commandMs` + 1 s. `startProof`, `markProof` and `releaseProof` answer at once, and `finishProof` gets its own 60 s limit.

- [ ] **Write failing pure tests** (fake session, fake timers): tick filling from uneven frames; a dirty check drops exactly the frames since the last clean one; no answer in 2 s counts as dirty; 60 frames/s for 5 s keeps at most 60 buffered frames; steps after `'limit'` get `skip: 'limit'`; pause and resume leave one `signIn` skip.
- [ ] **Write failing real Chrome tests** against a small local page server. For each secret case, decode every frame of the clip and assert that the marker colour painted together with the secret never appears:
  - secret in text; in a field value; split over two `<span>`s; shown for 100 ms between two checks; inside a same-origin iframe
  - a cross-origin iframe the observer cannot read drops its frames
  - password field visible: no frames, one `signIn` skip, filming goes on after it is gone
  - a link to another origin: nothing filmed there
  - an animated page: at least 95% of ticks have a new frame, and a live viewer on the same page still gets 8 to 10 frames/s
  - closing the browser in the middle leaves no `ffmpeg` process
- [ ] Run `npx vitest run --project backend proofCapture` and `npx vitest run --project backend-serial proofChrome`: FAIL, implement, PASS. Then run `chromiumAdapter` and `workerAdapter` again: still PASS.

### Task 5: Manager session and the four tools

**Files:** Modify `shared/src/browser.ts` (ops and parser), `browserTools.ts`, `browserBridge.ts`, `browserIpc.ts`, `browserManager.ts`, `types.ts`. Test: `browserManager.test.ts`, `browserIpc.test.ts`, `browserBridge.test.ts`.

**Interfaces — Consumes:** Task 4. **Produces:**

```ts
// BrowserCommand gains, parsed with exact keys and the PROOF limits:
{ op: 'proofStart'; url: string; steps: string[]; width?: number; height?: number }
{ op: 'proofStep'; step: number /* 1-based */; state: 'start' | 'done' | 'failed'; note?: string }
{ op: 'proofFinish' }
{ op: 'proofNone'; reason: string }

export interface ProofHooks {
  /** null when the address is allowed, else the sentence the agent gets. */
  allow(url: string): Promise<string | null>
  dir: string
  ffmpeg: string | null
  step(n: number, state: 'start' | 'done' | 'failed', note?: string): void
  started(steps: string[]): void
  finished(clip: ProofClip): Promise<void>
  none(reason: string): void
}
// BrowserManager gains:
beginProof(turnId: string, hooks: ProofHooks): () => Promise<void> // the answer ends it: keeps what was filmed, restores the browser
// createBrowserTurn's third argument: { proof?: true }, which sets ZUMIBOT_BROWSER_PROOF=1 so the bridge lists the four tools
```

- `proofStart` stops the running browser and launches it with `film`. When a viewer has control or a handoff waits, it does nothing and answers with the code `browser_busy`. After the proof the browser stops, so the next command gets today's settings.
- The proof's page size is set through `entry.agentViewport` and `setViewport` answers `proof_size_fixed` until the proof ends.
- `fillVault`, a handoff and viewer control call `pauseProof`; the end of each resumes it. A fill resumes only after the page's next load or when its fields are gone.
- Each `check` event is compared with `vault.secrets()` by the same matching that `scrubBrowserResult` uses. A throw is dirty.
- `BrowserManager.run` scrubs titles, notes and reasons before the hooks see them.

- [ ] **Write failing tests:**
  - outside a proof turn the bridge lists none of the four, and a hand-written IPC line gets `proof_off`
  - nine steps, an 81-character title, an unknown key and `step: 0` are refused by the parser
  - `proofStart` while a viewer controls the browser answers `browser_busy` and does not close it
  - `proofStart` launches with `film: true`; the first command after the proof launches without it
  - attached viewers stay attached across both restarts
  - a secret in a step title reaches `hooks.started` scrubbed
  - `secrets()` throwing gives `releaseProof(id, false)`
  - disposing the turn halfway calls `finished` once with what was filmed
- [ ] Run `npx vitest run --project backend browserManager browserIpc browserBridge`: FAIL, implement, PASS.

### Task 6: Store, turn kind and the hidden turn

**Files:** Create `core/proof/proofStore.ts`, `core/proof/proofPrompt.ts`, tests `tests/core/proof/proofStore.test.ts`, `proofTurn.test.ts`. Modify `shared/src/runBlocks.ts`, `shared/src/notify.ts`, `shared/src/types.ts` (`ChatMeta`), `core/chat/chatService.ts`, `core/todos/todoService.ts`, `core/notify/`, `app.ts`, `deploy/sync.mjs` (`LOCAL_ONLY_EXCLUDES`), `core/backup/backupScope.ts`.

**Interfaces — Produces:**

```ts
// RunMark gains: proof?: true (processId is then the proof's id)
// TurnEnd gains: proof?: true
// ChatMeta gains: proofTurn?: true, written in the same store write that sets inFlight, and cleared with it
export class ProofStore {
  constructor(dataDir: string)
  host(): Promise<string> // a random id kept in proofs/host, so a synced card knows whose files these are
  begin(todoId: string, proofId: string): Promise<string> // a fresh folder, 0700
  keep(todoId: string, proofId: string, manifest: ProofManifest): Promise<void> // then deletes the card's other proofs
  drop(todoId: string, proofId?: string): Promise<void>
  file(todoId: string, proofId: string, name: string): Promise<string | null> // fixed names only, never a symlink
  sweep(keep: ReadonlyMap<string, string>): Promise<void> // todoId to its finished proof's id
}
export function proofMessage(card: { title: string; description?: string }): string
```

A proof turn's `chatPush` and `turnEnded` leave the card's column alone. In `app.ts#onTurnEnd`, `e.proof` skips the notification, goals, checks, Autopilot, attempts and Night Shift, and goes to `proof.turnEnded(e)` only. `steer` refuses to join a proof turn, so the message queues.

`proofMessage` tells the agent, in this order: start the app with the process tool; if the change has no screen or the app will not start, call `browser_proof_none`; call `browser_proof_start` with 1 to 8 steps that show this change working; mark each step before and after doing it; mark a step failed when the screen does not show what it should; do not change files; stop processes started for this; call `browser_proof_finish`.

- [ ] **Write failing tests:**
  - a proof turn on a card In review leaves it In review while it runs and after `ok`, `error` and `stopped`
  - a normal turn in the same chat still moves the card
  - a proof turn's end calls neither notify, goals, checks, Autopilot nor Night Shift
  - a message sent with Steer during a proof turn is answered by the next turn
  - `keep` removes the older proof only after the new manifest is on disk; a throw in between leaves the old one playable
  - `file` refuses `../x`, `manifest.json.bak` and a symlink
  - `sweep` removes folders of unknown cards and unfinished proofs and keeps finished ones
  - `proofs` is in both exclude lists (extend `tests/sync.test.ts` and the backup scope test)
- [ ] Run `npx vitest run --project backend proof todoTasks sync`: FAIL, implement, PASS.

### Task 7: ProofService

**Files:** Create `core/proof/proofService.ts`, `core/proof/treeMark.ts`, `wiring/proof.ts`, `tests/core/proof/proofService.test.ts`, `treeMark.test.ts`. Modify `core/checks/checkLoop.ts`, `app.ts`, `todoService.ts` and `shared/src/todos.ts` (setters below).

**Interfaces — Consumes:** Tasks 5 and 6. **Produces:**

```ts
// CheckLoopDeps gains: ended?(chatId: string, how: 'passed' | 'gaveUp' | 'stopped' | 'notRun', rerun: boolean): void
//   'notRun': its process could not start, or the user cleared or replaced the running check. `settled` is unchanged.
// CheckLoop gains: rerun(chatId: string): Promise<boolean>; follows(e: TurnEnd): Promise<boolean>
export function setRecordProof(f: TodoFile, id: string, on: boolean, now: number): { file: TodoFile; item: TodoItem }
export function setProof(f: TodoFile, id: string, proof: TodoProof | null, now: number): { file: TodoFile; item: TodoItem }
export function treeMark(git: Git, cwd: string): Promise<string | null> // HEAD, porcelain status, size and mtime of each listed path; null outside git
export class ProofService {
  workEnded(e: TurnEnd, goalGoesOn: boolean): Promise<void>
  checkEnded(chatId: string, how: 'passed' | 'gaveUp' | 'stopped' | 'notRun', rerun: boolean): Promise<void>
  workStarted(chatId: string): Promise<void> // marks the clip stale, forgets a waiting proof
  turnEnded(e: TurnEnd): Promise<void>
  setRecord(todoId: string, on: boolean): Promise<void>
  record(todoId: string): Promise<void>
  canRecord(item: TodoItem): Promise<boolean>
  sendBack(todoId: string, proofId: string, atMs: number, text: string): Promise<void>
  cardRemoved(todoId: string): void // deletes after 60 s unless the card is back
  start(): Promise<void> // start-up: this machine's 'recording' becomes 'none' with 'restarted', then the sweep
  shutdown(): Promise<void>
}
```

- Automatic only when the switch is on, the turn ended `ok`, the goal has ended, the check has ended or there is none, no question on the card is open, and the chat is neither an attempt nor an Autopilot chat.
- The allowed address: `http` or `https`, host `localhost`, `127.0.0.1` or `[::1]`, on a port `scanPorts` finds in the process group of one of this chat's own running processes.
- The result: `proofFinish` or an ended turn with a clip gives `ready`, or `failed` when any step failed. Nothing filmed gives `none`. A failed recording never removes an older finished proof's files, but the card shows the new result.
- An engine without both `bridges` and `processes` gives `none` with `noTools`, without a turn.
- `treeMark` before and after: when it differs, set `filesChanged` and call `CheckLoop.rerun`.
- `sendBack` checks the proof is the card's current one, cuts the frame on the server (or takes that step's picture), stages it, and sends "At 0:12, step 2 (Add filter): <text>" through `TaskCards.reply(todoId, text, stagedIds?)`. A Done card goes back to In review first.

- [ ] **Write failing tests:**
  - switch off: no turn. Switch on, no check: one hidden turn. With a check: only after `checkEnded`, whatever its result
  - `goalGoesOn: true` starts nothing
  - two quick work turns queue one proof
  - **a proof turn that changes a file reruns the check, and that rerun's end starts no proof**
  - a check whose process cannot start still leads to a proof
  - a work turn after a clip marks it stale; a proof turn does not
  - a port of another chat's process is refused; so are `http://example.com` and `file:///etc/passwd`
  - ten minutes without an answer to the approval card gives `none` with `approval`, and stops the turn
  - a step started but never marked gives `notReached`
  - start-up turns this machine's `recording` into `restarted` and leaves another machine's alone
  - removing a card deletes its folder after 60 s; Undo within 60 s keeps it
  - `record` refuses a card whose worktree folder is gone, and never makes one
- [ ] Run `npx vitest run --project backend proof checks`: FAIL, implement, PASS. Then run the whole `backend` project.

### Task 8: HTTP route and RPC

**Files:** Create `http/proofs.ts`, `rpc/handlers/proofHandlers.ts`, tests `tests/http/proofs.test.ts`, `tests/rpc/proofHandlers.test.ts`. Modify `http/server.ts`, `http/media.ts` (export the range reply as `sendFile(req, res, file, size, mime)` and use it in both), `shared/src/types.ts` (`ZumiBotApi`), `shared/src/todos.ts` (`TodoBoard`), `frontend/src/net/api.ts`, `tests/rpc/handlers.test.ts`, `handlerKeys.test.ts`.

**Interfaces — Produces:** `GET /api/proofs/<todoId>/<proofId>/<clip.mp4|poster.jpg|step-<1-8>.jpg|manifest.json>`; `TodoBoard.proofHost: string`; and

```ts
proof: {
  setRecord(todoId: string, on: boolean): Promise<void>
  record(todoId: string): Promise<void>
  canRecord(todoId: string): Promise<boolean>
  sendBack(todoId: string, proofId: string, atMs: number, text: string): Promise<void>
}
```

- [ ] **Write failing tests:** no session gives 401; `Range: bytes=0-9` gives 206 and ten bytes; `..%2f` and an unknown name give 404; `sendBack` refuses a negative or non-integer `atMs` and an empty text; media route tests pass unchanged.
- [ ] Run `npx vitest run --project backend proofs proofHandlers handlers handlerKeys media`: FAIL, implement, PASS. Run `npm run typecheck`.

### Task 9: Card UI

**Files:** Create `frontend/src/state/proof.ts`, `frontend/tests/state/proof.test.ts`, `ProofPanel.tsx`, `ProofPlayer.tsx`, `styles/proof.css`. Modify `TodoCard.tsx` (`CardTask`, about line 1239), and the board card for a small proof mark.

**Interfaces — Consumes:** Task 8. **Produces:**

```ts
export type ProofView =
  | { kind: 'off' } | { kind: 'offer' } | { kind: 'recording' } | { kind: 'elsewhere' }
  | { kind: 'none'; text: string } | { kind: 'show'; failed: boolean; notes: string[] }
export function proofView(item: TodoItem, o: { host: string; canRecord: boolean }): ProofView
export function activeStep(steps: ProofStep[], ms: number): number | null
export function pointerAt(events: PointerEvent[], ms: number): { x: number; y: number; ring: number | null } | null // ring: 0 to 1 through its 450 ms
export function momentText(steps: ProofStep[], ms: number): string // "0:12, step 2, Add filter"
```

- The switch "Record proof" sits with the card's assignee settings, off by default. The button "Record proof" shows on In review and Done cards when `canRecord`.
- Layout and copy as §6 of the spec. The check result uses `checkLabel` from `shared/src/chatCheck.ts` on the task chat's `checkState`.
- `notes` hold "From before the latest changes" and "The agent changed files while recording, so the check ran again".
- Test ids: `proof-panel`, `proof-switch`, `proof-record`, `proof-player`, `proof-step` (with `data-state`), `proof-approve`, `proof-send-back`, `proof-send-text`, `proof-send`, `proof-none`.
- Read-only guests see the clip and no buttons.

- [ ] **Write failing state tests:** each `ProofView`; `activeStep` between two steps and before the first; `pointerAt` moves in a straight line between events and ends its ring after 450 ms; `momentText(…, 12_400)` gives "0:12, step 2, Add filter".
- [ ] Run `npx vitest run --project frontend proof`: FAIL, implement, PASS.
- [ ] Look at it in the browser pane in light and dark, at 375 px and at desktop width, with reduced motion on: steps go under the clip when narrow, and no ring animates.

### Task 10: End to end

**Files:** Create `e2e/proof.e2e.mjs`, a small app fixture under `e2e/`, and a fake agent script. Modify root `package.json` (`e2e:proof`).

- [ ] With the fake agent, real Chrome and real `ffmpeg`, cover: switch on and a clip on the card; a click on step 2 moves the player to its time; Send back delivers the text and a picture to the chat; Approve moves the card to Done; a failed step shows red with its note; "No proof" with its reason; Record again; removing the card deletes its folder.
- [ ] One more run with a `PATH` that has no `ffmpeg`: the card shows one picture per step.
- [ ] Assert that no Chrome or `ffmpeg` process is left and that a planted Vault secret is in no file under `proofs/`.
- [ ] Run `npm run e2e:proof`. Expected: every line `ok`. Then `npm run e2e:board`, since the card changed.

### Task 11: Docs

- [ ] Create `docs/architecture/proof-reel.md` (under 16 KB) and `CLAUDE.md` pointers in `core/proof/` and `core/browser/`.
- [ ] Update `browser.md`, `todos.md`, `chat-check.md`, `vault.md`, `data.md`, `deploy-and-sync.md`, `backup.md`, `e2e.md`, `wiring.md`.
- [ ] Root `CLAUDE.md` is at 16384 bytes: add the index line and trim the same amount elsewhere. `wc -c CLAUDE.md` must be 16384 or less.
- [ ] User docs: `zumi-bot-docs/src/content/docs/projects/proof-reel.md`, a link from `todos-and-board.mdx`, and a `CHANGELOG.md` line in the draft section. Say plainly: 2x needs a graphics card, open tabs close when a proof starts, and a secret drawn as a picture cannot be recognised.
- [ ] Run `npx vitest run --project docs`.

### Task 12: Final check

- [ ] Run together: `npm test`, `npm run typecheck`, `npm run lint`. Expected: no failure.
- [ ] Repeat the spike's scenes with the real recorder, one after another: 95% of ticks on the GPU at 2x and at 1x held to 2 cores (`taskset -c 0,1`), under 25 MB at 90 s. Write the numbers into `proof-reel.md`.
- [ ] Main session reviews the whole diff against the spec and the Review Focus, then reports. Nothing is committed.

## Order

0, 1, then 2 and 3 in either order, then 4 to 12 one after another.
