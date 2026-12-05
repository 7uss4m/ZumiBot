# Agent Watches Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a Claude agent schedule recurring quiet checks ("watches") for its chat: silent while nothing changes, a normal visible reply when something does, auto-ending after N days.

**Architecture:** A watch is a `Routine` aimed at the chat with `quiet`, `endsAt` and `watch` fields. A quiet run is a tool-enabled forked side run (built on `core/btw/sideRun.ts` via a new `SideQuestions.probe`) whose last line is a verdict; only `changed`/`done`/`approval`/repeated failure becomes a visible routine turn through the existing `tasks.submit(…, 'routine')` path. Agents create/list/stop watches with three new `zumibot_todos` tools.

**Tech Stack:** TypeScript, Node ≥ 22, vitest, React 19, `@modelcontextprotocol/sdk` (bridge only).

**Spec:** `docs/superpowers/specs/2026-12-05-agent-watches-design.md`

## Global Constraints

- **No commits.** The user commits; never run `git commit` (user's global rule). Each task ends with tests + typecheck green.
- Never add `--dangerously-skip-permissions` or `bypassPermissions` anywhere, including the probe.
- Logs name routine/run/chat ids only, never prompts, summaries, answers or fetched content.
- Every arg from the agent is re-checked on the server (`parseTodoWire`), not only in the bridge.
- `TODO_SYSTEM` text must stay identical on every turn (prompt cache): the new line is fixed text.
- Limits (verbatim from spec): name ≤ 100 chars; prompt ≤ 4000 chars; `ends_in_days` 1–90, default 14; 5 watches on per chat, 20 in total; summary cut at 300 chars; probe timeout 10 minutes; one probe per chat at a time; 2 failed quiet runs in a row → one visible "failing" turn.
- Verdict line, exact: last non-empty line `WATCH: same` | `WATCH: changed` | `WATCH: done` (case-insensitive on the word after `WATCH:`); anything else → `unclear`.
- Watches: daily schedule only (`freq: 'daily'`, optional `days`), `missedPolicy: 'run-once'`, `limitPolicy: 'skip'`, `sessionPolicy: 'continue'`.
- Claude engine only; `watch` refuses other engines, archived chats and read-only (A→B asked) chats with a sentence.
- Read the area's architecture doc before touching it (`routines.md`, `side-questions.md`, `todos.md`, `deploy-and-sync.md`, `wiring.md`) and update it in the same task. Root `CLAUDE.md` must stay < 16 KB.
- Dependencies: none new.

## Review Focus

1. **Approval loop:** a probe denied a tool → visible turn with the original prompt; the user picks "Allow always" → the next probe must be allowed by the agent rule (not denied again). Test in Task 3 (`probePermission` allows after `agentRules.add`).
2. **Watch inside a watch:** a probe calling `mcp__zumibot_todos__watch` must be refused by the bridge, not create a routine. Test in Task 3 (side todo owner refuses every op).
3. **Weekday watch past its end:** `days: [1]`, `endsAt` on a Wednesday → scheduler must wake at `endsAt` and end it, not wait for next Monday. Test in Task 2.
4. **Editing a watch in the Routines tab** must keep `watch` (badge) and its `endsAt`. Test in Task 2 (`routineEditing.save` keeps `watch`).
5. **Chat removed while a watch is on** → switched off, never runs into a missing chat. Test in Task 4 (`switchOffForChat`) and runner test (target gone → off, no throw loop).

---

### Task 1: Shared model and pure helpers

**Files:**
- Modify: `zumi-bot-server/shared/src/routines.ts` (types)
- Create: `zumi-bot-server/shared/src/watches.ts`
- Test: `zumi-bot-server/shared/tests/watches.test.ts`

**Interfaces:**
- Produces (in `routines.ts`):
  - `Routine` gains `quiet?: true; endsAt?: number; watch?: RoutineWatch`
  - `export interface RoutineWatch { agent: string; chatId: string; createdAt: number }`
  - `export type WatchVerdict = 'same' | 'changed' | 'done' | 'approval' | 'unclear'`
  - `RoutineRun` gains `verdict?: WatchVerdict; summary?: string`
  - `RoutineInput` gains `quiet: boolean; endsAt: number | null` (never `watch`)
  - `export const quietOf = (r: Pick<Routine,'quiet'|'target'>): boolean` — true only when `quiet === true && target.kind === 'chat'`
- Produces (in `watches.ts`):
  - constants `WATCH_NAME_MAX = 100`, `WATCH_PROMPT_MAX = 4000`, `WATCH_DAYS_DEFAULT = 14`, `WATCH_DAYS_MAX = 90`, `WATCH_PER_CHAT = 5`, `WATCH_TOTAL = 20`, `WATCH_SUMMARY_MAX = 300`, `WATCH_PROBE_TIMEOUT_MS = 600_000`, `WATCH_FAIL_STREAK = 2`, `DAY_MS = 86_400_000`
  - `readVerdict(answer: string): { verdict: 'same'|'changed'|'done'|'unclear'; summary: string; body: string }` — `body` = answer without the verdict line, trimmed; `summary` = last non-empty line of `body`, cut at 300
  - `clampToEnd(next: number | null, endsAt: number | undefined): number | null` — `endsAt === undefined ? next : next === null ? endsAt : Math.min(next, endsAt)`
  - `isTime(s: string): boolean` (`HH:MM`, 00–23 / 00–59)
  - fixed texts: `probeMessage(prompt: string, last: { at: string; summary: string } | null): string`, `changedTurn(name: string, verdict: 'changed'|'done', body: string): string`, `approvalTurn(name: string, prompt: string): string`, `failingTurn(name: string, error: string): string`, `endedTurn(name: string): string`. Exact wording is the builder's; requirements: `probeMessage` ends with the instruction to finish with exactly one of the three verdict lines preceded by a one-line summary, and includes the last check's date and summary when given; `approvalTurn` says it is the watch's scheduled check and that "Allow always" lets later checks run quietly; the other three ask the agent to tell the user briefly.

- [ ] **Step 1: Write failing tests** in `shared/tests/watches.test.ts`:
  - `readVerdict('Price now 2.3M\nWATCH: changed')` → `{verdict:'changed', summary:'Price now 2.3M', body:'Price now 2.3M'}`
  - `readVerdict('x\n\nwatch: SAME\n\n')` → verdict `'same'`
  - `readVerdict('no verdict here')` → `'unclear'`; `readVerdict('WATCH: maybe')` → `'unclear'`
  - summary of a 400-char line has length 300
  - `clampToEnd(100, undefined) === 100`, `clampToEnd(null, 50) === 50`, `clampToEnd(100, 50) === 50`
  - `isTime('10:47')` true; `isTime('24:00')`, `isTime('9:5')` false
  - `quietOf({quiet:true, target:{kind:'chat',chatId:'c'}})` true; with `target.kind:'new-chat'` false
  - `probeMessage('p', {at:'Dec 4', summary:'s'})` contains `'WATCH: same'`, `'WATCH: changed'`, `'WATCH: done'`, `'Dec 4'`, `'s'`
- [ ] **Step 2:** `npx vitest run zumi-bot-server/shared/tests/watches.test.ts` → FAIL (module missing)
- [ ] **Step 3:** Implement the types and `watches.ts`.
- [ ] **Step 4:** Same command → PASS; `npm run typecheck` → errors only where `RoutineInput` is built (fixed in Task 2; if it blocks, add `quiet: false, endsAt: null` at those call sites now).

---

### Task 2: Scheduler end, next-run clamp, saving

**Files:**
- Modify: `zumi-bot-server/backend/src/core/routines/scheduler.ts`
- Modify: `zumi-bot-server/backend/src/core/nextFor.ts`
- Modify: `zumi-bot-server/backend/src/core/routines/routineEditing.ts`, `routineInput.ts` (parse `quiet`, `endsAt`), `routineStore.ts` (`copy` callers drop `watch`)
- Modify: `zumi-bot-server/backend/src/wiring/routines.ts` (pass `onEnded`)
- Modify: `zumi-bot-server/frontend/src/state/routineDraft.ts` (send `quiet`, `endsAt`)
- Test: `backend/tests/core/scheduler.test.ts`, `routineEditing.test.ts`, `routineInput.test.ts`, `frontend/tests/routineDraft.test.ts` (existing file if present, else create)

**Interfaces:**
- Consumes: `clampToEnd` (Task 1)
- Produces:
  - `Scheduled` gains `endsAt?: number`; `SchedulerDeps` gains `onEnded?(t: T): Promise<void>`
  - Scheduler rule: every `nextRunAt` it writes is `clampToEnd(nextRun(...), current.endsAt)`. When a due routine has `endsAt !== undefined && now >= endsAt`, it writes `{enabled:false, nextRunAt:null}` and calls `d.onEnded?.(updated)` instead of `runner.run`. Workflows never set `endsAt` → unchanged.
  - `nextFor(trigger, enabled, timeZone, now, endsAt?: number)` clamps the same way.
  - `routineEditing.save` keeps the stored `watch` on an existing routine (input never carries it), stores `quiet: true` only when `input.quiet && target.kind === 'chat'` (else drops the key), stores `endsAt` when non-null (refused if `≤ now`: "The end date has passed"), and passes `endsAt` to `nextFor`.
  - `routines:duplicate`'s `make` drops `watch` (keeps `quiet`, `endsAt`).

- [ ] **Step 1: Failing tests:**
  - scheduler: routine `daily 10:00 days:[1]` with `endsAt` = Wed 12:00 → after the first computation `nextRunAt === endsAt`; advancing the fake clock to `endsAt` → `runner.run` not called, `onEnded` called once with `enabled:false, nextRunAt:null`
  - scheduler: routine with `endsAt` later than next run → `nextRunAt` is the schedule time (unchanged behaviour)
  - scheduler: a workflow-like item without `endsAt` → same results as before (existing tests stay green)
  - routineEditing: saving an input for an existing routine that has `watch` → saved routine still has the same `watch`; `quiet:true` with `target:new-chat` → saved without `quiet`; `endsAt` in the past → throws "The end date has passed"
  - routineInput: `quiet` must be boolean, `endsAt` number or null; missing both in an old client payload → `quiet:false, endsAt:null`
- [ ] **Step 2:** `npx vitest run --project backend -t "scheduler|routineEditing|routineInput"` → FAIL
- [ ] **Step 3:** Implement. In `wiring/routines.ts` pass `onEnded: (r) => runner.ended(r)` (method added in Task 4; until then a no-op stub `ended` on the runner that resolves).
- [ ] **Step 4:** Same command → PASS; `npm run typecheck` → clean.

---

### Task 3: Probe runs (tools allowed, quiet)

**Files:**
- Modify: `zumi-bot-server/backend/src/core/btw/sideRun.ts`
- Modify: `zumi-bot-server/backend/src/core/btw/sideQuestions.ts` (new public `probe`)
- Modify: `zumi-bot-server/backend/src/core/chat/chatService.ts` (`probePermission`, `sideBrowser` gets a probe flag)
- Modify: `zumi-bot-server/backend/src/core/todos/todoIpc.ts` (`TodoOwner.side`), vault turn owner likewise (`core/vault/` IPC, same pattern)
- Test: `backend/tests/core/sideRun.test.ts`, `backend/tests/core/todoIpc.test.ts`, `backend/tests/core/chatService*.test.ts` (the file that covers permission rules), `backend/tests/core/sideQuestions*.test.ts`
- Fixture: `backend/tests/fixtures/fake-watch-claude.mjs` (emits a tool `permissionRequest` when the prompt contains `NEEDS_TOOL`, then a text answer ending with the verdict found after `VERDICT=` in the prompt; reports a `result` with cost 0.01)

**Interfaces:**
- Produces:
  - `SideRunOptions.tools?: { decide(req: { toolName: string; input: Record<string, unknown> }): boolean }` — when set: `sideArgs` omits `SIDE_GUARD_SETTINGS`/`SIDE_GUARD_ASKING` (keeps the agent's own `--settings` and the desktop ask settings); the `permissionRequest` handler allows when `decide` returns true (audit `{kind:'allowedByZumiBot', why:'probeRule'}`), else denies with `'Needs your approval in the chat'`, sets `needsApproval`, and stops the run. Without `tools`, behaviour is byte-for-byte today's (existing tests pin the guard string).
  - `SideRunEnd.needsApproval?: true`
  - `ChatService.probePermission(chatId: string, agent: string, toolName: string, input: Record<string, unknown>): boolean` — true when: not `QUESTION_TOOL`/`PLAN_TOOL`/`confirmOnly(toolName)`; a connector call is a read (`isReadTool`) and its connector is on (writes → false); or `this.allowed.get(chatId)?.has(allowKey(toolName, input))`; or `this.d.agentRules?.has(agent, agentAllowKey(toolName, input))`. Workflow step rules are not consulted. The turn's own closure is **not** refactored (lower risk; deviation from the spec's "extract" wording, same rule set).
  - `ChatService.sideBrowser(…, probe?: true)`: with `probe`, the to-do and vault bridges are created with `side: true` (refuse every op), asks/screen/automation/process/recall are omitted.
  - `TodoOwner.side?: true` → `todoIpc` answers every op with `'Not available in a scheduled check'`.
  - `SideQuestions.probe(chatId: string, agent: string, message: string, o: { signal: AbortSignal; timeoutMs: number }): Promise<ProbeEnd>` with `export interface ProbeEnd { ok: boolean; answer: string; error: string | null; needsApproval: boolean; costUsd: number }`. Reuses `baseOf`, `point`, `seedWith` and the base `agentName` override like `answer` does; stores no entry, broadcasts nothing, does not count against the three side answers per chat; `tools.decide` = `chats.probePermission(chatId, agent, …)`; `recordCost` is called as side answers do (so Usage and the daily cap see it) and `costUsd` sums `onCost`; Codex base → `{ok:false, error:'Watches run on Claude agents only'}`.

- [ ] **Step 1: Failing tests:**
  - sideRun: with `tools: {decide: () => true}` the built args contain no `'No tools in a side answer'` string and a `permissionRequest` gets `allowResponse`; with `decide: () => false` the run ends `needsApproval: true` and the response is a deny
  - sideRun: without `tools` the args still contain `SIDE_GUARD_SETTINGS` exactly (existing test stays)
  - todoIpc: owner with `side: true` → `add`, `watch`, `list` each return `ok:false` with `'Not available in a scheduled check'` and the service is never called
  - chatService: `probePermission` false for an unknown tool; true after `allowed` gets the chat key; true after `agentRules.has` returns true for the agent key; false for `AskUserQuestion` even with a rule; false for a connector write
  - sideQuestions: `probe` with the fake (`VERDICT=changed`) resolves `{ok:true, needsApproval:false}`, `answer` ends `WATCH: changed`, `costUsd > 0`, and `loadSide` is untouched; with `NEEDS_TOOL` and no rule → `needsApproval:true`
- [ ] **Step 2:** `npx vitest run --project backend -t "sideRun|todoIpc|probe"` → FAIL
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same → PASS; full `npm test` → PASS (no side-question regressions); `npm run typecheck` clean.

---

### Task 4: Runner quiet path, ends, chat removal

**Files:**
- Create: `zumi-bot-server/backend/src/core/routines/quietRun.ts`
- Modify: `zumi-bot-server/backend/src/core/routines/routineRunner.ts`
- Modify: `zumi-bot-server/backend/src/wiring/routines.ts` (pass `probe` dep from side questions), `rpc/handlers/chatsHandlers.ts` (`chats:remove` → `watches.switchOffForChat`)
- Test: `backend/tests/core/routineRunner.test.ts`, `backend/tests/core/quietRun.test.ts`

**Interfaces:**
- Consumes: `quietOf`, `readVerdict`, texts, constants (Task 1); `SideQuestions.probe`/`ProbeEnd` (Task 3)
- Produces:
  - `RoutineRunnerDeps.probe?(chatId: string, agent: string, message: string, o: { signal: AbortSignal; timeoutMs: number }): Promise<ProbeEnd>`
  - In `run()`: after the existing missed/cap/engine/active checks, `if (quietOf(routine)) return this.quiet(routine, run)`. Cap gate for quiet runs uses `[routine.watch?.agent ?? <chat's agent>]` only.
  - `quietRun.ts` exports `quietOutcome(end: ProbeEnd, failStreak: number): { status: 'done'|'failed'|'skipped'; verdict: WatchVerdict; summary?: string; turn: 'none'|'changed'|'done'|'approval'|'failing'; switchOff: boolean; error?: string }` (pure). Rules: `needsApproval` → `approval` turn; ok + `same` → done, no turn; ok + `changed` → `changed` turn; ok + `done` → `done` turn + switchOff; `unclear` or `!ok` → failed, turn `failing` when `failStreak + 1 >= 2` else `none`; a usage-limit error (`end.error` from a `limited` stream) → skipped `limit`.
  - Runner keeps `probes = new Map<string, string>()` (chatId → runId); counted in `activeCount`; a second quiet run due in a chat with a probe waits on that probe's promise before starting.
  - Turns go through the existing visible path (`tasks.submit(chat.id, text, [], undefined, messageId, undefined, undefined, 'routine')`) with the run's `messageId` set, so the existing settle/limit/waiting logic applies; in a room the text is prefixed `@<watch.agent> `.
  - The probe message is `probeMessage(routine.prompt, last)`, `last` = the newest run with a `summary` (its `startedAt` formatted as a date in `routine.timeZone`), else null.
  - `failStreak` = number of consecutive latest `failed` runs of this routine with a `verdict` (read from `store.runs`).
  - `ended(r: Routine): Promise<void>`: when the target chat exists, submit `endedTurn(r.name)` as a routine turn (one run record, `via:'schedule'`, `verdict:'same'`); else nothing.
  - `recover()`: a quiet run left `running` with no `messageId` → `failed` "Interrupted".
  - `export function switchOffForChat(store: RoutineStore, chatId: string): Promise<number>` in `quietRun.ts` — sets `enabled:false, nextRunAt:null` on every routine with `target.kind==='chat' && target.chatId===chatId`; called (caught, logged with the chat id) from `chats:remove` beside `reminders.closeTarget`.

- [ ] **Step 1: Failing tests** (`quietOutcome` table test covering each rule above; runner tests with a fake `probe`):
  - `same` → run `done`, `verdict:'same'`, `tasks.submit` not called, no `changed` notify
  - `changed` → `tasks.submit` called once with text containing the probe body; run has `verdict:'changed'`
  - `done` → submit once and routine `enabled:false`
  - `needsApproval` → submit once with text containing the routine prompt
  - two `unclear` runs in a row → second one submits the failing turn; first submits nothing
  - two quiet runs of different routines in one chat → second probe starts only after the first resolved
  - `ended()` with chat present → one submit; with chat missing → none, no throw
  - `switchOffForChat` turns off only that chat's routines and returns the count
- [ ] **Step 2:** `npx vitest run --project backend -t "quiet|routineRunner"` → FAIL
- [ ] **Step 3:** Implement; replace the Task 2 stub `ended`.
- [ ] **Step 4:** Same → PASS; `npm test`, `npm run typecheck`, `npm run lint` → clean.

---

### Task 5: Agent tools `watch`, `list_watches`, `stop_watch`

**Files:**
- Modify: `zumi-bot-server/backend/src/core/todos/todoTools.ts`, `todoIpc.ts`, `todoPrompt.ts`
- Create: `zumi-bot-server/backend/src/core/routines/watchService.ts`
- Modify: `zumi-bot-server/backend/src/wiring/todos.ts` (pass the watch service to `serveTodoIpc`), `core/agents/zumiBot.ts` (the `tools` list lines that add the to-do tools also add the three watch tools)
- Test: `backend/tests/core/todoTools.test.ts` (or the existing parse tests), `todoIpc.test.ts`, `backend/tests/core/watchService.test.ts`

**Interfaces:**
- Consumes: Task 1 constants/types; `RoutineStore`; scheduler `rearm`
- Produces:
  - `TodoCall` gains `{ op: 'watch'; name: string; prompt: string; time: string; days?: number[]; endsInDays?: number } | { op: 'list_watches' } | { op: 'stop_watch'; id: string }`; tool names `watch`, `list_watches`, `stop_watch`; wire args `ends_in_days`, `days` (0–6, unique, 1–7 items).
  - `serveTodoIpc({ service, watches, … })` with `watches: WatchService`; ops route to `watches.create(owner.chatId, agent, call)`, `watches.list(owner.chatId)`, `watches.stop(owner.chatId, call.id)`.
  - `class WatchService` (`deps: { store: RoutineStore; chats: Pick<ChatStore,'get'>; engineOf(agent): Promise<Engine>; timeZone(): string; now(): number; newId(): string; rearm(): Promise<void>; changed(): void }`):
    - `create(chatId, agent, call): Promise<string>` → refuses: chat missing/archived/read-only (`"This chat can't have watches"`), engine ≠ claude (`"Watches run on Claude agents only"`), 5 on in this chat (`"This chat already has 5 watches on"`), 20 on in total (`"You already have 20 watches on"`), bad `time`. Builds the routine per the spec (`trigger daily {time, days ?? [0..6]}`, `target {kind:'chat', chatId}`, `quiet:true`, `endsAt = now + (endsInDays ?? 14) * DAY_MS`, `watch {agent, chatId, createdAt}`, policies fixed, `nextRunAt = clampToEnd(nextRun(...), endsAt)`), `put`, `rearm`, `changed`. Returns one sentence: name, first run (in the zone, `describeSchedule` + date), end date.
    - `list(chatId): Promise<string>` — enabled routines with `watch.chatId === chatId`: id, name, schedule, next run, end date, last verdict; `"No watches in this chat"` when none.
    - `stop(chatId, id): Promise<string>` — only a routine with `watch.chatId === chatId` (else `"No such watch in this chat"`); sets `enabled:false, nextRunAt:null`, `rearm`, `changed`.
    - `timeZone()` = `settings.timeZone() ?? Intl.DateTimeFormat().resolvedOptions().timeZone`.
  - `TODO_SYSTEM` gains this fixed line: `'- To check something again later on a schedule, use mcp__zumibot_todos__watch with a prompt that says what to check, the current state and what change to report; never promise a recurring check you have not scheduled with it. Stop a watch with mcp__zumibot_todos__stop_watch once its goal is met.'`

- [ ] **Step 1: Failing tests:**
  - parse: `watch` with `time:'25:00'` throws; `ends_in_days:91` throws; prompt of 4001 chars throws; extra key throws
  - watchService: create → routine stored with `quiet:true`, `target.chatId`, `endsAt = now + 14d`, `watch.agent`; 6th in one chat refused with the sentence; 21st in total refused; codex agent refused; list shows only this chat's; stop of another chat's id refused; stop sets `enabled:false`
  - todoIpc: `watch` op routes to `watches.create` with the owner's chat and agent (never one from the args)
  - todoPrompt: `TODO_SYSTEM` contains `mcp__zumibot_todos__watch`
- [ ] **Step 2:** `npx vitest run --project backend -t "watch|todoIpc|todoTools"` → FAIL
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same → PASS; `npm test`, `npm run typecheck` clean.

---

### Task 6: Sync carries PC watches to the VPS

**Files:**
- Modify: `zumi-bot-server/deploy/sync.mjs`
- Test: `zumi-bot-server/backend/tests/sync.test.ts`
- Docs: `docs/architecture/deploy-and-sync.md`

**Interfaces:**
- Produces: `export function mergeWatches(local: Routine[], vps: Routine[]): { vps: Routine[]; moved: number }` — routines with `watch` join by id: PC-only → appended to the VPS list with `enabled:true, nextRunAt:null` (counted in `moved`) unless its `endsAt` passed (then not moved); on both sides → later `updatedAt` wins (its `enabled` kept, `nextRunAt:null` when it came from the PC); non-watch routines → the VPS list unchanged.
- Flow change at the `routines.json` step: compute `mergeWatches(localRoutines, vpsRoutines)`; write the local file as `disableRoutines(merged.vps)`; push `merged.vps` to the VPS (into the same incoming upload and the `for f in …; cp -p` line that pushes `todos.json`, file mode as the server writes it) only when `moved > 0` or a both-sides watch came from the PC; log `"  Moved N watch(es) to the VPS: they run there now."` when `moved > 0`.

- [ ] **Step 1: Failing tests:** PC-only watch → in `vps` enabled with `nextRunAt:null`, `moved:1`; expired PC-only watch → not moved; both sides, PC newer & stopped → VPS copy `enabled:false`; both sides, VPS newer → VPS copy kept; non-watch PC routine → not in output
- [ ] **Step 2:** `npx vitest run zumi-bot-server/backend/tests/sync.test.ts -t mergeWatches` → FAIL
- [ ] **Step 3:** Implement and update the doc paragraph on routines.
- [ ] **Step 4:** Same → PASS.

---

### Task 7: UI — Watching chip, routines badge, Watch card, verdicts

**Files:**
- Create: `zumi-bot-server/frontend/src/state/watches.ts`, `frontend/src/components/WatchChip.tsx`
- Modify: the chat header where `GitChip`/`CostChip` render (find with `grep -l "<CostChip" frontend/src/components`), `RoutinesSidebar.tsx` (badge + end date), `RoutineEditor.tsx` (+ a `WatchCard` beside `PolicyCard.tsx`), the Recent runs list in the editor (verdict + summary)
- Test: `frontend/tests/watches.test.ts`

**Interfaces:**
- Consumes: routines snapshot already loaded by the frontend (`routines:list`, `routines:changed`); `routines:setEnabled` for Stop
- Produces (`state/watches.ts`, pure):
  - `chatWatches(routines: Routine[], runs: Record<string, RoutineRun[]>, chatId: string): WatchRow[]` with `WatchRow { id: string; name: string; nextRunAt: number | null; endsAt: number | null; last: WatchVerdict | null }` — enabled routines with `target.kind==='chat' && target.chatId===chatId && quiet`, soonest next first
  - `verdictLabel(v: WatchVerdict): string` — `same`→"No change", `changed`→"Changed", `done`→"Goal met", `approval`→"Needed approval", `unclear`→"Unclear"
- UI: `WatchChip` (`data-testid="watch-chip"`, hidden at 0 rows) shows `👁 Watching N`; its menu (`watch-row`, `watch-stop`, `watch-open`) lists name, next run, "ends <date>", last verdict; Esc closes only the menu (capture-phase, like `RemindMenu`). Not shown in the island popup or read-only chats. Routines row: `Watch` badge (`routine-watch-badge`) when `watch` is set, plus "ends <date>". Editor `WatchCard` (`routine-watch-card`, shown for `target.kind==='chat'`): Quiet switch and Ends date input feeding `quiet`/`endsAt` in the draft. Recent runs: verdict label and summary for runs with `verdict`.

- [ ] **Step 1: Failing tests** for `chatWatches` (filters other chats, off and non-quiet routines; sorts; `last` = newest run's verdict) and `verdictLabel`.
- [ ] **Step 2:** `npx vitest run --project frontend -t watches` → FAIL
- [ ] **Step 3:** Implement helpers and components.
- [ ] **Step 4:** Tests PASS; `npm run typecheck`; then `npm run build:server` and verify in the browser preview: create a watch routine by hand (Quiet on, target an existing chat) → chip shows in that chat, Stop turns it off, badge and card show in Routines.

---

### Task 8: Docs and end-to-end

**Files:**
- Modify: `docs/architecture/routines.md` (quiet runs, `endsAt`, `watch`, verdicts, probe limits), `docs/architecture/todos.md` (three tools, `TODO_SYSTEM` line, side owner refusal), `docs/architecture/side-questions.md` (probe mode), `docs/architecture/reminders.md` untouched
- Modify: `zumi-bot-docs` routines page (or nearest): section "Ask an agent to watch something"
- Create: `zumi-bot-server/e2e/watches.e2e.mjs` + `e2e:watches` script in `zumi-bot-server/package.json`, using `fake-watch-claude.mjs`
- Modify: `CHANGELOG.md` unreleased section (if the repo keeps one; `bump:*` adds sections, so add an entry line only)

- [ ] **Step 1:** e2e: start a test server with the fake; create a watch routine via RPC targeting a chat; `routines:runNow` with prompt `VERDICT=same` → chat item count unchanged, run `verdict:'same'`; again with `VERDICT=changed` → a new user + agent item pair in the chat.
- [ ] **Step 2:** `npm run e2e:watches` → PASS
- [ ] **Step 3:** Write docs; `npx vitest run zumi-bot-server/shared/tests/repoDocs.test.ts` → PASS.
- [ ] **Step 4:** Full gate: `npm test`, `npm run typecheck`, `npm run lint`, `npm run build:server` → all clean.
