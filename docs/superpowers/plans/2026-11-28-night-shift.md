# Night Shift Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A per-machine Night Shift that works the prioritised task board overnight inside a time window and budget, opens PRs and feeds failing CI back for the cards it ran, and files a morning report in the Inbox, as a push notification and on Telegram/Slack with Approve/Retry buttons.

**Architecture:** A new `core/nightShift/` service (one timer, its own `night-shift.json`) drives the existing `TaskCards`, `AttemptSets`, `PullRequests`, `TaskQueue` and channel services. Pure rules (window math, queue order, outcomes, headline, PR fence) live in `shared/src/nightShift.ts`. The shift budget is a fourth `CapScope` judged inside `SpendCaps`.

**Tech Stack:** TypeScript, Node ≥ 22, React 19, vitest (node env), Electron (desktop shell), `gh` CLI.

**Spec:** `docs/superpowers/specs/2026-11-28-night-shift-design.md` — read it before any task; every task argues from it.

## Global Constraints

- **Never commit.** The user's global rule: no `git commit` unless they ask. Tasks end at "tests pass"; there are no commit steps.
- Run commands from the repo root. One test file: `npx vitest run <path>`. All: `npm test`. Types: `npm run typecheck`.
- A new RPC touches three places: `ZumiBotApi` in `zumi-bot-server/shared/src/types.ts`, the handler in `zumi-bot-server/backend/src/rpc/handlers.ts` (validate every argument with `str`, `strings`, `bool`, `todoId`, …), and `zumi-bot-server/frontend/src/net/api.ts`.
- Every new card, meta, settings or toggle field is optional or defaulted on read, so older files and the other machine's sync read as before.
- Never `--force`, `--force-with-lease`, a branch delete, a push to the default branch, `--dangerously-skip-permissions` or `bypassPermissions`. Agents never get a push tool.
- Secrets never in logs, URLs or errors; errors name an env var, never its value; log only error codes.
- No new dependency. Comments short and say *why*.
- Pure logic in `shared/src` and `frontend/src/state` with tests; components thin; frontend tests are flat files in `zumi-bot-server/frontend/tests/`.
- Copy fixed by the spec (quote exactly): `"Night Shift skips this: assign an agent"`, `"Runs as N attempts in tonight's shift"`, `"Turn this on on one machine only: sync copies cards, not this switch."`, `"Opened by ZumiBot Night Shift"`, `"Commit all your changes on this branch, then call \`ready_for_review\` again."`, `"This button expired. Open the report in the app."`, `"Already done"`, `"The card changed since the report"`, `"Card removed"`, `"Sent to @agent"`.
- Defaults (spec): enabled false, start `01:00`, end `07:00`, every night, maxAtOnce 2 (1–10), budget $20 (`parseSpendCap` rules), openPrs true, sendFailingChecks true, `CI_FIX_MAX` 2, 30 shifts kept, report filed when idle or 30 min after end, Start now runs to the next window end or 6 h, keep-awake from 6 h before the window to its end, PR watch grace 10 min.
- Root `CLAUDE.md` must stay under 16 KB (`shared/tests/repoDocs.test.ts`).

## Review Focus

1. **A server restart in the middle of a shift** (crash at 03:00): the same shift resumes, cards already in its record are never started twice, and a restart after `endsAt` closes and reports it. → test in Task 9.
2. **The user moves or reassigns a shift card by hand during the night**: the shift stops driving it (its `shift` mark clears, so no auto-PR) and does not pick it again that night. → tests in Tasks 5 and 9.
3. **Settings saved while a shift runs**: turning Night Shift off closes the open shift like Stop shift; a lower `maxAtOnce` stops new starts until under it; the open shift keeps its recorded `endsAt` and budget. → test in Task 9.
4. **A window across midnight or a DST change** (23:00–06:00, the night clocks move): the window still spans the configured local times and the chosen weekday is the night it starts. → test in Task 2.
5. **A card removed (tombstone) while its shift chat runs or after the report**: the report row reads "Card removed", Approve/Retry refuse with that sentence in the app and on Telegram, nothing throws. → tests in Tasks 16 and 19.

---

## Phase 1 — priority, queue, loop, budget, keep-awake

### Task 1: Card fields and pure card rules

**Files:**
- Modify: `zumi-bot-server/shared/src/todos.ts` (types near `TodoItem` :128; rules beside `assignTodo` :613)
- Modify: `zumi-bot-server/backend/src/core/store/chatStore.ts` (`renameTodos` :41 — export it)
- Test: `zumi-bot-server/shared/tests/todoCards.test.ts`, new `zumi-bot-server/backend/tests/core/chatStoreRename.test.ts`

**Interfaces:**
- Produces (shared/src/todos.ts):
  - `type TodoPriority = 'urgent' | 'high' | 'medium' | 'low'`; `TODO_PRIORITIES: readonly TodoPriority[]` (that order); `isTodoPriority(v: unknown): v is TodoPriority`; `PRIORITY_LABEL: Record<TodoPriority, string>` (Urgent, High, Medium, Low); `priorityRank(p: TodoPriority | undefined): number` (urgent 0 … low 3, none 4).
  - `interface NightAttempts { agents: string[]; folder: string }`; `interface TodoShift { id: string; at: number }`.
  - `TodoItem` gains `priority?: TodoPriority`, `nightAttempts?: NightAttempts`, `shift?: TodoShift`.
  - `setPriority(f: TodoFile, id: string, p: TodoPriority | null, now: number): { file: TodoFile; item: TodoItem }`
  - `setNightAttempts(f, id, v: NightAttempts | null, now): { file; item }` — throws `"Pick ${ATTEMPTS_MIN} to ${ATTEMPTS_MAX} agents."` outside 2–5.
  - `markShift(f, id, shift: TodoShift | null, now): { file; item }`
  - `dropTask(f, id, now): { file; item }` — deletes `task` and `questions`, status `new` (Retry's fresh start).
  - All four restamp through `put` with no bump (no rev change), `null` deletes the field, unchanged input returns the same file (the `JSON.stringify` guard `assignTodo` uses), `liveItem` refuses a removed item.
- Produces (chatStore.ts): `export function renameTodos(f: TodoFile, rn: (n: string) => string): TodoFile` also maps `nightAttempts.agents`.

- [ ] **Step 1: Write the failing tests** in `shared/tests/todoCards.test.ts`:
  - `setPriority sets and clears without a rev bump`: rev unchanged, `updatedAt === now`, `item.priority === 'high'`, then `null` → `'priority' in item === false`.
  - `setPriority on an unchanged value returns the same file` (`toBe`).
  - `setNightAttempts refuses 1 and 6 agents` with the exact sentence; accepts 2 with folder `/repo`.
  - `markShift stores and clears {id, at}`; `dropTask drops task and questions and puts the card in New`.
  - `priorityRank orders urgent < high < medium < low < none`.
  - In `chatStoreRename.test.ts`: `renameTodos moves nightAttempts agents` (`['a','b']` with a→z gives `['z','b']`).
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/shared/tests/todoCards.test.ts zumi-bot-server/backend/tests/core/chatStoreRename.test.ts` — expect FAIL (not exported).
- [ ] **Step 3: Implement** the types and rules above, and the `nightAttempts` line in `renameTodos`.
- [ ] **Step 4: Run** the same command — expect PASS. Then `npm run typecheck`.

### Task 2: Pure Night Shift rules

**Files:**
- Create: `zumi-bot-server/shared/src/nightShift.ts`
- Test: `zumi-bot-server/shared/tests/nightShift.test.ts`

**Interfaces:**
- Consumes: Task 1 types; `nextRun(s, timeZone, after)` and `isTimeZone` from `shared/src/schedule.ts` (days 0 = Sunday); `parseSpendCap`, `capUsd` from `shared/src/spendCaps.ts`; `ATTEMPTS_MIN/MAX`, `statusOf`, `agentAssignee` from todos.
- Produces:
  - `interface NightShiftSettings { enabled: boolean; start: string; end: string; nights: number[]; maxAtOnce: number; budgetUsd: number; openPrs: boolean; sendFailingChecks: boolean }`, `DEFAULT_NIGHT_SHIFT` (Global Constraints defaults, nights `[0..6]`).
  - Constants: `CI_FIX_MAX = 2`, `SHIFTS_KEPT = 30`, `MAX_AT_ONCE_MAX = 10`, `REPORT_GRACE_MS = 30 * 60_000`, `AWAKE_LEAD_MS = 6 * 3_600_000`, `START_NOW_MS = 6 * 3_600_000`, `PR_GRACE_MS = 10 * 60_000`.
  - `parseNightShiftSettings(v: unknown): NightShiftSettings | string` — a string is the refusal sentence (bad `HH:MM`, nights not 0–6 or empty, maxAtOnce outside 1–10, budget fails `parseSpendCap`). `start === end` is refused ("The window needs a start and an end that differ.").
  - `interface ShiftCard { todoId: string; startedAt: number; chatIds: string[]; attempts: boolean; ciSends: number; nudged: boolean; messageIds: string[]; skipped?: string; pr?: { state: 'opened' | 'pushed' | 'refused'; line?: string } }` (`messageIds` newest 20, for the caps' automated check after a restart; `skipped` = the sentence when the start threw).
  - `interface ShiftSummary { review: number; done: number; blocked: number; approval: number; failed: number; running: number; attempts: number; skipped: number; notStarted: number }`
  - `interface ShiftRecord { id: string; startedAt: number; endsAt: number; endedAt: number | null; budgetUsd: number; limitUsd: number; cards: ShiftCard[]; capHitAt: number | null; reportAt: number | null; summary: ShiftSummary | null; costUsd: number | null; archivedAt?: number; deletedAt?: number }`
  - `currentWindow(s: NightShiftSettings, tz: string, now: number): { start: number; end: number } | null` — the window containing `now`, else null.
  - `nextWindowStart(s, tz, now): number | null`
  - `stayAwake(s, tz, now, shiftOpen: boolean): boolean` — `shiftOpen`, or enabled and `now` in `[nextStart − AWAKE_LEAD_MS, thatWindow.end)` or inside `currentWindow`.
  - `skipReason(i: TodoItem, givable: ReadonlySet<string>): string | null` — null when runnable (agent assignee in `givable` with `folder`, or `nightAttempts` whose agents are all givable); else `"Night Shift skips this: assign an agent"`.
  - `queuedCards(items: readonly TodoItem[], ctx: { inShift: ReadonlySet<string>; tripped: ReadonlySet<string>; givable: ReadonlySet<string> }): TodoItem[]` — New, not done/removed, `priority` set, runnable, not in `inShift`, no agent in `tripped`; sorted `priorityRank` then `updatedAt` ascending.
  - `slotsNeeded(i: TodoItem): number` — `nightAttempts ? agents.length : 1`.
  - `type ShiftOutcome = Exclude<keyof ShiftSummary, 'notStarted'> | 'gone'`; `shiftOutcome(i: TodoItem | undefined, o: { running: boolean; approvals: number; skipped: boolean; attemptsOpen: boolean }): ShiftOutcome` — removed/undefined → `gone`; skipped → `skipped`; approvals > 0 → `approval`; attemptsOpen → `attempts`; running → `running`; done → `done`; status review → `review`; blocked → `blocked`; else `failed`.
  - `summarize(outcomes: ShiftOutcome[], notStarted: number): ShiftSummary` (`gone` counted nowhere).
  - `shiftHeadline(s: ShiftSummary, costUsd: number): string` — parts with count > 0 in this order and wording: `N ready`, `N done`, `N blocked on questions`, `N waiting for approval`, `N failed`, `N still running`, `N attempts to compare`, `N couldn't start`, `N not started`; joined with ` · `, then ` · ` + `capUsd(costUsd)`; none → `Nothing finished · $x`.
  - `prFenceOpen(i: TodoItem, ownShiftIds: ReadonlySet<string>, s: NightShiftSettings): boolean` — `i.shift` set, its id in `ownShiftIds`, `s.enabled`, `s.openPrs`.
  - `isNewReport(r: ShiftRecord, seenAt: number): boolean` — `reportAt !== null && reportAt > seenAt`, not archived, not deleted.

`currentWindow` algorithm (the signature does not determine it): take window starts from `nextRun({ freq: 'daily', time: s.start, days: s.nights }, tz, now − 48 h)` onward while `≤ now`; the last one is the candidate start; its end is `nextRun({ freq: 'daily', time: s.end, days: [0,1,2,3,4,5,6] }, tz, start)`; open when `now < end`. This keeps an across-midnight window on the weekday it starts and follows DST through `nextRun`.

- [ ] **Step 1: Write the failing tests** in `shared/tests/nightShift.test.ts`, in zone `Europe/Berlin`:
  - `parseNightShiftSettings` accepts the defaults and refuses `start: '25:00'`, `nights: []`, `nights: [7]`, `maxAtOnce: 0`, `maxAtOnce: 11`, `budgetUsd: 0`, `start === end`, each with a string.
  - `currentWindow 01:00–07:00`: at Fri 03:00 → `{start: Fri 01:00, end: Fri 07:00}`; at Fri 08:00 → null.
  - `currentWindow 23:00–06:00 across midnight`: at Sat 02:00 with `nights: [5]` (Friday) → start Fri 23:00, end Sat 06:00; with `nights: [6]` → null.
  - `currentWindow across the DST change` (last Sunday of October 2026, 01:00–07:00 Berlin): `end − start === 7 h` (the clock goes back), and 6 h on the last Sunday of March.
  - `stayAwake` true at Thu 19:30 for a Fri 01:00 window, false at Thu 18:30, true with `shiftOpen` at any time, false when disabled.
  - `queuedCards` order: urgent-old, urgent-new, high, low; leaves out: no priority, status todo, done, removed, unassigned, agent not givable, agent with no folder, a card in `inShift`, a card whose agent is in `tripped`; keeps an unassigned card with `nightAttempts`.
  - `skipReason` returns the exact sentence for an unassigned card without night attempts.
  - `shiftOutcome` for each branch; `summarize` ignores `gone`.
  - `shiftHeadline({review: 7, blocked: 2, failed: 1, …}, 18.4) === '7 ready · 2 blocked on questions · 1 failed · $18.40'`; all zero → `'Nothing finished · $0.00'`.
  - `prFenceOpen` false when the shift id is not own, when disabled, when `openPrs` off, when `shift` unset.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/shared/tests/nightShift.test.ts` — expect FAIL.
- [ ] **Step 3: Implement** `shared/src/nightShift.ts`.
- [ ] **Step 4: Run** — expect PASS.

### Task 3: `night-shift.json` store

**Files:**
- Create: `zumi-bot-server/backend/src/core/nightShift/nightShiftStore.ts`, `zumi-bot-server/backend/src/core/nightShift/CLAUDE.md` (pointer: "Before changing code here, read `docs/architecture/night-shift.md` (repo-root path).")
- Test: `zumi-bot-server/backend/tests/core/nightShift/nightShiftStore.test.ts`

**Interfaces:**
- Consumes: Task 2 types and `parseNightShiftSettings`; `writeFileAtomic(path, data, newFileMode?)` from `backend/src/core/fsutil.ts`.
- Produces:
  - `NIGHT_SHIFT_FILE = 'night-shift.json'`
  - `class NightShiftStore { constructor(file: string); load(): Promise<void>; settings(): NightShiftSettings; saveSettings(s: NightShiftSettings): Promise<void>; shifts(): readonly ShiftRecord[] /* newest first */; open(): ShiftRecord | null /* endedAt === null */; get(id: string): ShiftRecord | null; put(r: ShiftRecord): Promise<void>; update(id: string, fn: (r: ShiftRecord) => ShiftRecord): Promise<ShiftRecord | null>; ownIds(): ReadonlySet<string> }`
  - File shape `{ v: 1, settings, shifts }`, written `0o600`, writes serialized on one queue (copy `CapStore`'s pattern), `put`/`update` keep the newest `SHIFTS_KEPT` (deleted-and-stripped tombstones count). `load` is lenient: a missing or broken file is defaults and no shifts; a broken settings object falls back to defaults; a shift record missing `id`/`startedAt`/`endsAt` is dropped.

- [ ] **Step 1: Write the failing tests:** round-trip settings and a record; the file mode is `0o600`; a 31st `put` drops the oldest; a corrupt JSON file loads defaults without throwing; `open()` returns only the record with `endedAt: null`; `ownIds()` lists every kept id.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/backend/tests/core/nightShift/nightShiftStore.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS.

### Task 4: Reach `TaskCards` and `AttemptSets` from `app.ts`; forced isolation

**Files:**
- Modify: `zumi-bot-server/backend/src/rpc/handlers.ts` (`HandlerDeps` :192; `isolate` :1077; `placeAgent` :1086; `new TaskCards` :1093; `new AttemptSets` :1172)
- Modify: `zumi-bot-server/backend/src/core/todos/taskCards.ts` (`TaskCardsDeps.place` :22)
- Test: `zumi-bot-server/backend/tests/rpc/handlers.test.ts`

**Interfaces:**
- Produces:
  - `export interface BoardWork { taskCards: TaskCards; attemptSets: AttemptSets }` (in `handlers.ts`), and `HandlerDeps.boardWork?(w: BoardWork): void`, called once by `createHandlers` right after both are built. `app.ts` keeps the reference for NightShift (Task 10). This keeps their construction where it is (it closes over `archiveChat` and other handler internals).
  - `placeAgent(agent: string, dir: string, o?: { isolate?: boolean }): Promise<{ cwd: string; worktree?: ChatWorktree }>` and `TaskCardsDeps.place(agent, cwd, o?: { isolate?: boolean })`. With `isolate: true` the folder toggle is skipped: `worktrees.topOf(dir)` non-null → `worktrees.create(dir, agent)`; null → throw `NOT_A_REPO = 'Night Shift skipped this card: its folder is not a git repository.'` (exported from `taskCards.ts`). A built-in's own folder still wins.

- [ ] **Step 1: Write the failing tests** in `handlers.test.ts`: `boardWork receives the built TaskCards and AttemptSets` (the spy is called once with both); `placeAgent with isolate makes a worktree when the folder's toggle is off`; `placeAgent with isolate refuses a non-repo folder with NOT_A_REPO`.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/backend/tests/rpc/handlers.test.ts -t "boardWork|isolate"` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the whole file — PASS (existing tests unchanged).

### Task 5: TaskCards for the shift: `shift` submits, hand moves clear the mark, Retry, night attempts

**Files:**
- Modify: `zumi-bot-server/backend/src/core/todos/taskCards.ts`, `zumi-bot-server/backend/src/core/todos/todoService.ts` (beside `userAssign` :294), `zumi-bot-server/backend/src/core/chat/taskQueue.ts` (`SendFrom` :38, `autoFor` :41), `zumi-bot-server/backend/src/core/attempts/attemptSets.ts` (`start` :67), `zumi-bot-server/backend/src/rpc/handlers.ts` (TaskCards/AttemptSets `submit` wiring)
- Test: `zumi-bot-server/backend/tests/core/todoTasks.test.ts`, `zumi-bot-server/backend/tests/core/taskQueue.test.ts`, `zumi-bot-server/backend/tests/core/todoService.test.ts`, `zumi-bot-server/backend/tests/core/attempts/attemptSets.test.ts`

**Interfaces:**
- Consumes: Task 1 rules; Task 4 `place(…, { isolate })`.
- Produces:
  - `SendFrom` gains `'shift'`: `autoFor('shift') === true`, and a paused chat holds it as it holds `'routine'`.
  - `export interface SubmitVia { from: 'shift'; messageId: string }` (in `taskCards.ts`); `TaskCardsDeps.submit(chatId, text, stagedIds, via?: SubmitVia)` and `AttemptSetsDeps.submit` the same; handlers wire `via` to `tasks.submit(c, t, s, undefined, via?.messageId, undefined, undefined, via ? 'shift' : 'user')`.
  - `TodoService`: `userSetPriority(id, p: TodoPriority | null): Promise<TodoItem>`, `userSetNightAttempts(id, v: NightAttempts | null): Promise<TodoItem>`, `userMarkShift(id, s: TodoShift | null): Promise<TodoItem>`, `userDropTask(id): Promise<TodoItem>` — each `this.mutate(op, 'file')` like `userAssign`.
  - `interface ShiftStart { shift: TodoShift; via: (n: number) => SubmitVia }` (n = attempt number; a task uses n = 1).
  - `TaskCards.move(todoId, status, o?: { shift?: ShiftStart }): Promise<void>` — without `o.shift` it is a hand move: clears `item.shift` first (`userMarkShift(id, null)`). With it: marks the shift, then starts with `isolate: true` and the via. A card with a live task chat continues it only when `chat.worktree` is set; otherwise it starts fresh (as `restart`).
  - `TaskCards.assign` clears `shift` (a hand action).
  - `TaskCards.restart(todoId: string, o?: { via?: SubmitVia }): Promise<void>` — `userDropTask`, then a fresh start in a new chat and worktree (`isolate: true` when the card has `shift`); the old chat is untouched.
  - `TaskCards.setNightAttempts(todoId, agents: string[] | null, folder: string | null): Promise<TodoItem>` — validates as `AttemptSets.start` does (agents exist, not Zumi Bot, no load error, `bridges`; folder exists and is a repo whose worktree toggle is on), then `userSetNightAttempts`.
  - `AttemptSets.start(todoId, picks, folderArg, o?: { viaFor?: (n: number) => SubmitVia }): Promise<AttemptsResult>`.

- [ ] **Step 1: Write the failing tests** (`todoTasks.test.ts` uses the fake deps already there):
  - `move with a shift marks the card, places with isolate and submits with the via`.
  - `a hand move clears the shift mark` (drag to New, to To do, to Done); `assign clears the shift mark`.
  - `a shift move on a card whose old chat has no worktree starts a fresh chat`; `with a worktree it continues the old chat`.
  - `restart drops the task link and starts a new chat; the old chat is not touched`; `restart keeps the shift mark`.
  - `setNightAttempts refuses Zumi Bot, an agent without bridges, and a folder whose toggle is off`.
  - `taskQueue.test.ts`: `a shift message is auto and is held in a paused chat until Resume`.
  - `attemptSets.test.ts`: `viaFor gives each attempt its own message id and from 'shift'`.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/backend/tests/core/todoTasks.test.ts zumi-bot-server/backend/tests/core/taskQueue.test.ts zumi-bot-server/backend/tests/core/attempts/attemptSets.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS; `npm run typecheck`.

### Task 6: Priority and night-attempts RPCs

**Files:**
- Modify: `zumi-bot-server/shared/src/types.ts` (`todos: {…}` :770), `zumi-bot-server/backend/src/rpc/handlers.ts` (`HandlerDeps.todos` Pick :249; beside `todos:move` :1655), `zumi-bot-server/frontend/src/net/api.ts` (:332)
- Test: `zumi-bot-server/backend/tests/rpc/handlers.test.ts`

**Interfaces:**
- Produces: `todos.setPriority(id: string, priority: TodoPriority | null): Promise<void>` → `'todos:setPriority'` (validates with `isTodoPriority`, refusing `"Unknown priority"`) → `todos.userSetPriority`; `todos.setNightAttempts(id: string, agents: string[] | null, folder: string | null): Promise<void>` → `'todos:setNightAttempts'` (`strings`, 2–5, `str(folder)`) → `taskCards.setNightAttempts`.

- [ ] **Step 1: Write the failing tests:** `todos:setPriority stores high and clears with null`; `refuses "asap" with Unknown priority`; `todos:setNightAttempts refuses one agent`; `stores two agents and the folder`.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/backend/tests/rpc/handlers.test.ts -t "setPriority|setNightAttempts"` — FAIL.
- [ ] **Step 3: Implement** the three places.
- [ ] **Step 4: Run** — PASS.

### Task 7: Board UI for priority and night attempts

**Files:**
- Create: `zumi-bot-server/frontend/src/components/TodoPriority.tsx` (`PriorityMenu`, `PriorityTag`), `zumi-bot-server/frontend/src/state/nightShift.ts`
- Modify: `zumi-bot-server/frontend/src/state/todoBoard.ts` (`boardColumns` :66, `BoardFilter` :21, `matchesFilter` :35, `filterCount` :31), `zumi-bot-server/frontend/src/state/todoGrid.ts` (`GridKey` :8, comparator :45, `nextSort` :72), `zumi-bot-server/frontend/src/components/TodoCard.tsx` (`CardFields` :236), `TodoGrid.tsx` (`COLUMNS` :14), `TodoBoard.tsx` (`BoardCard` :498, menu :597, fields :637), `TodoFilters.tsx`, `TodoAttempts.tsx` (`AttemptsDialog` :209, `TodoAttempts` :82)
- Test: `zumi-bot-server/frontend/tests/todoBoard.test.ts`, `todoGrid.test.ts`, new `nightShift.test.ts`

**Interfaces:**
- Consumes: Task 1 `priorityRank`, `PRIORITY_LABEL`, `TODO_PRIORITIES`; Task 2 `skipReason`; Task 6 api.
- Produces:
  - `BoardFilter.priority: PriorityFilter` where `type PriorityFilter = 'any' | 'none' | TodoPriority` (`NO_FILTER.priority = 'any'`; counts in `filterCount`).
  - New column ordered by `priorityRank`, then oldest first (To do keeps age order).
  - `GridKey` gains `'priority'` (first click ascending = urgent first; none last either way).
  - `nightSkipHint(i: TodoItem, givable: ReadonlySet<string>): string | null` in `frontend/src/state/nightShift.ts` — `skipReason` when `i.priority` is set, else null.
  - Test ids: `todo-card-priority`, `board-card-priority`, `board-menu-priority`, `grid-col-priority`, `filter-priority`, `attempts-run-tonight`, `attempts-tonight-clear`.

- [ ] **Step 1: Write the failing tests:** `boardColumns orders New by priority then age`; `matchesFilter priority 'none' keeps only cards without one`; `gridRows sorts by priority with none last in both directions`; `nightSkipHint returns the sentence for a prioritised unassigned card and null without a priority`.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/frontend/tests/todoBoard.test.ts zumi-bot-server/frontend/tests/todoGrid.test.ts zumi-bot-server/frontend/tests/nightShift.test.ts` — FAIL.
- [ ] **Step 3: Implement** the state, then the components: a **Priority** pill in the card hero after Assignee (a `SearchSelect`-style menu: None, Urgent, High, Medium, Low, each with an icon); `PriorityTag` on the Kanban card's labelled rows; **Priority ›** submenu in the ⋯ menu; the Grid column; the filter select; the skip hint under the pill; **Run tonight** in `AttemptsDialog` (calls `api.todos.setNightAttempts(item.id, picks, folder)`), and in `TodoAttempts` the line "Runs as N attempts in tonight's shift" with **Clear** (`setNightAttempts(id, null, null)`). Use only app tokens (`--status-*`, `--accent`), so dark mode follows.
- [ ] **Step 4: Run** — PASS. Then `npm run build:server`, start the app (`run` skill or `npm run dev`), set a priority from the card, Grid and ⋯ menu, check the New order and the filter in light and dark, and save night attempts from the dialog.

### Task 8: Shift budget in spend caps

**Files:**
- Modify: `zumi-bot-server/shared/src/spendCaps.ts` (`CapScope` :24, `scopeWords` :63), `zumi-bot-server/backend/src/core/usage/usageService.ts` (beside `agentSpend` :355), `zumi-bot-server/backend/src/core/caps/spendCaps.ts` (deps :30, `check` :163, `override` :393)
- Test: `zumi-bot-server/shared/tests/spendCaps.test.ts`, `zumi-bot-server/backend/tests/core/usageService.test.ts`, `zumi-bot-server/backend/tests/core/spendCaps.test.ts`

**Interfaces:**
- Produces:
  - `CapScope` gains `{ kind: 'shift'; shiftId: string }`; `scopeWords` case: `` `Night Shift spent ${capUsd(spent)} of its ${capUsd(limit)} budget for tonight` ``.
  - `UsageService.chatsSpend(chatIds: ReadonlySet<string>, from: number, skipChats: ReadonlySet<string> = new Set()): number` — as `agentSpend`, filtered by `chatIds.has(r.chatId)`.
  - `interface ShiftCapRef { shiftId: string; startedAt: number; chatIds: ReadonlySet<string>; budgetUsd: number; limitUsd: number; capped: boolean }`
  - `SpendCapsDeps.shifts?: { refOf(chatId: string): ShiftCapRef | null /* only while the shift is open */; isShiftMessage(chatId: string, messageId: string): boolean; capHit(shiftId: string, spentUsd: number): Promise<void>; raise(shiftId: string, limitUsd: number): Promise<void> }` and `SpendCapsDeps.chatsSpend(chatIds, from, skip): number`.
  - `SpendCaps.shiftSpent(ref: ShiftCapRef): number` — exact + estimates of `ref.chatIds` since `startedAt` (skipping the log estimates of chats with live entries) + their live estimates.
  - `check`: `shifts.isShiftMessage(chatId, message)` makes the turn automated (so a tripped agent day pauses it); `refOf(chatId)` → `checkShift`: at `reached(spent, limitUsd)` pause every running chat of the shift with `CapPause { scope: { kind: 'shift', shiftId }, label: 'Night Shift', spentUsd, limitUsd, capUsd: budgetUsd }` (`pauseChat`), and when `!ref.capped` notify once (`{ title: 'Night Shift', body: capNoticeBody(pause), chatId: null, tag: \`cap:shift:${shiftId}\` }`) and `capHit`.
  - `override` branch for `'shift'` → `shifts.raise(shiftId, raisedLimit(spent, cap.capUsd))` (before the workflow `else`).

- [ ] **Step 1: Write the failing tests:** shared `capPausedText for a shift cap names Night Shift and the amounts`; usage `chatsSpend sums only the given chats since from`; caps: `a shift turn past the limit pauses every running shift chat and notifies once`; `a second crossing does not notify again`; `Resume on a shift-capped chat raises the shift's limit by one budget`; `a shift message counts as automated, so a tripped agent day pauses it`; `a non-shift chat is never judged by a shift`.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/shared/tests/spendCaps.test.ts zumi-bot-server/backend/tests/core/usageService.test.ts zumi-bot-server/backend/tests/core/spendCaps.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS; `npm run typecheck`.

### Task 9: The NightShift service (loop, starts, slots, close, report filing)

**Files:**
- Create: `zumi-bot-server/backend/src/core/nightShift/nightShift.ts`
- Test: `zumi-bot-server/backend/tests/core/nightShift/nightShift.test.ts`

**Interfaces:**
- Consumes: Tasks 2, 3, 5, 8.
- Produces:
  - `interface NightShiftDeps { store: NightShiftStore; items(): Promise<TodoItem[]> /* the board's live items */; work(): BoardWork; markShift(id: string, s: TodoShift | null): Promise<void>; chat(id: string): Promise<ChatMeta | null>; isRunning(chatId: string): boolean; pending(): Record<string, number>; anyLimitWait(): Promise<boolean>; tripped(agents: readonly string[]): Promise<ReadonlySet<string>>; givable(): Promise<ReadonlySet<string>>; spent(ref: ShiftCapRef): number; resume(chatId: string): Promise<void>; timeZone(): Promise<string>; filed(r: ShiftRecord): void; changed(): void; now(): number; newId(): string; setTimer(fn: () => void, ms: number): { clear(): void }; log(what: string, e: unknown): void }`
  - `interface NightShiftView { settings: NightShiftSettings; active: ShiftRecord | null; queue: string[]; spentUsd: number | null; nextStart: number | null }`
  - `class NightShift { constructor(d: NightShiftDeps); start(): Promise<void>; stop(): void; tick(): Promise<void>; view(): Promise<NightShiftView>; save(s: NightShiftSettings): Promise<NightShiftSettings>; startNow(): Promise<ShiftRecord>; stopShift(): Promise<void>; allowMore(): Promise<void>; retry(todoId: string): Promise<void>; turnEnded(e: TurnEnd): void; awake(): Promise<boolean>; refOf(chatId: string): ShiftCapRef | null; isShiftMessage(chatId: string, messageId: string): boolean; capHit(shiftId: string, spentUsd: number): Promise<void>; raise(shiftId: string, limitUsd: number): Promise<void> }`
- Behaviour (spec "The loop"): one timer — wake at `nextWindowStart`, every 60 s while a shift is open, every 60 s while a filed-pending shift waits on idle; all work on one promise queue. Open at window start (or `startNow`: `endsAt` = the next window end, else `now + START_NOW_MS`); close at `endsAt` / `stopShift` / `save` with `enabled: false`; file when every shift chat is idle or waits only on approvals, or `REPORT_GRACE_MS` after the end (`stopShift` files at once); skip filing when the shift started no card. Starts while open, not capped, `!anyLimitWait()`, and `slotsNeeded(card) ≤ free` (a set bigger than `maxAtOnce` only when nothing of the shift runs); free = `maxAtOnce` − shift chats running or whose card is To do/In progress, leaving out chats with `pending()[id] > 0`. A task card: `work().taskCards.move(id, 'todo', { shift })`; an attempt card: `work().attemptSets.start(id, picks, folder, { viaFor })` then `markShift`. Each start records a `ShiftCard` with its message ids; a throw records `skipped` with the error's sentence. `retry(todoId)`: an attempt card reruns its picks as a new set; a task card `taskCards.restart(id)`; neither takes a slot; both keep `shift`. `allowMore`: `raise(open.id, raisedLimit(spent, budget))`, clear `capHitAt`, resume each shift chat paused by the shift cap. `save` while open: `maxAtOnce`, `openPrs`, `sendFailingChecks` apply from the next tick; the open record keeps `endsAt` and `budgetUsd`. Restart: `start()` closes and files an open record past `endsAt`, else resumes it. Every change calls `changed()`.

- [ ] **Step 1: Write the failing tests** with a hand-driven clock and fakes (in-memory store file in a temp dir, fake `work()` recording calls):
  - `opens at the window start and starts the two highest-priority cards with maxAtOnce 2`.
  - `starts the next card when a slot frees (card moves to In review)`; `a chat waiting on an approval frees its slot`.
  - `starts nothing while any chat has a usage-limit wait`; `starts nothing once capped; allowMore lets it go on`.
  - `an attempt card of 3 waits for 3 free slots; a set of 3 with maxAtOnce 2 starts only when nothing else runs`.
  - `a card that failed back to New is not picked again this shift`; `a card moved by hand mid-shift is not picked again` (Review Focus 2).
  - `a start that throws NOT_A_REPO records skipped with that sentence and starts the next card`.
  - `closes at endsAt, starts nothing after, files when chats are idle`; `files 30 min after the end if a chat still runs`; `stopShift files at once`; `a shift that started nothing files no report`.
  - `restart mid-window resumes the same shift and never restarts its cards`; `restart after endsAt closes and files it` (Review Focus 1).
  - `saving enabled:false closes the open shift; a lower maxAtOnce stops new starts; endsAt stays` (Review Focus 3).
  - `startNow with no window ends 6 h later`; `retry restarts a task card and reruns an attempt card, keeping shift`.
  - `the summary counts review, blocked, approval, failed, running, skipped and notStarted, and costUsd is spent()`.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/backend/tests/core/nightShift/nightShift.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS.

### Task 10: Wire NightShift into the server; RPCs

**Files:**
- Modify: `zumi-bot-server/backend/src/app.ts` (build beside `SpendCaps` :1649; `onTurnEnd` :1065; `createHandlers` :1999 with `boardWork`; `close()` :2316 and the `undo` list :2156), `zumi-bot-server/backend/src/rpc/handlers.ts`, `zumi-bot-server/shared/src/types.ts`, `zumi-bot-server/shared/src/rpc.ts` (events :20), `zumi-bot-server/frontend/src/net/api.ts`
- Test: `zumi-bot-server/backend/tests/rpc/handlers.test.ts`, `zumi-bot-server/backend/tests/app.test.ts`

**Interfaces:**
- Consumes: Task 9.
- Produces:
  - `ZumiBotApi.nightShift: { get(): Promise<NightShiftView>; save(s: NightShiftSettings): Promise<NightShiftSettings>; startNow(): Promise<void>; stop(): Promise<void>; allowMore(): Promise<void>; retry(todoId: string): Promise<void>; onChanged(cb: () => void): () => void }` → `'nightShift:get' | 'nightShift:save' | 'nightShift:startNow' | 'nightShift:stop' | 'nightShift:allowMore' | 'nightShift:retry'`; event `'nightShift:changed'` with an empty payload.
  - `HandlerDeps.nightShift?: Pick<NightShift, 'view' | 'save' | 'startNow' | 'stopShift' | 'allowMore' | 'retry'>`; `nightShift:save` passes its argument through `parseNightShiftSettings` and throws the sentence.
  - app.ts: `NightShiftStore` at `join(dataDir, NIGHT_SHIFT_FILE)`, loaded before the hub serves; `SpendCaps` gets `shifts: nightShift` and `chatsSpend: (c, f, s) => usage.chatsSpend(c, f, s)`; `onTurnEnd` adds `nightShift.turnEnded(e)`; `anyLimitWait` reads `(await chats.list()).some(m => m.resume !== undefined)`; `tripped` from `spendCaps.gate` per agent; `givable` = loadable agents with `bridges`, not Zumi Bot (as `givableAgents`); `nightShift.start()` after `tasks.resume()`; `nightShift.stop()` in `close()` before `tasks.shutdown()` and in `undo`.

- [ ] **Step 1: Write the failing tests:** handlers `nightShift:save refuses maxAtOnce 0 with the sentence`, `nightShift:retry refuses a bad todo id`, `nightShift:get returns the view`; `app.test.ts`: `the server starts with a night-shift.json absent and get() reads the defaults`.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/backend/tests/rpc/handlers.test.ts zumi-bot-server/backend/tests/app.test.ts -t "nightShift|night-shift"` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS; `npm test`; `npm run typecheck`.

### Task 11: The task chat's Night Shift note

**Files:**
- Modify: `zumi-bot-server/backend/src/core/todos/taskPrompt.ts` (`taskNote` :104), `zumi-bot-server/backend/src/core/todos/todoService.ts` (`note` :537, `taskNoteOf` :573, deps :54), `app.ts` (wire)
- Test: `zumi-bot-server/backend/tests/core/todoPrompt.test.ts`, `zumi-bot-server/backend/tests/core/todoService.test.ts`

**Interfaces:**
- Produces: `NIGHT_SHIFT_NOTE` (the spec's paragraph, verbatim: "This card runs in the Night Shift. Nobody is watching: ask with `ask_user` only when you cannot go on, otherwise make the call yourself and say so in your summary. Commit all your work on this branch before you call `ready_for_review`; ZumiBot pushes the branch and opens the pull request."); `taskNote(item: TodoItem | null, o?: { nightShift?: boolean }): string` appends it; `TodoServiceDeps.shiftOpen?(item: TodoItem): boolean` (app.ts: `prFenceOpen`-style check that the card's shift is this machine's open shift).

- [ ] **Step 1: Write the failing tests:** `taskNote with nightShift ends with NIGHT_SHIFT_NOTE`; `without it is unchanged` (pin the old text); `TodoService.note adds the paragraph only while shiftOpen says so`.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/backend/tests/core/todoPrompt.test.ts zumi-bot-server/backend/tests/core/todoService.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS.

### Task 12: Night Shift panel

**Files:**
- Create: `zumi-bot-server/frontend/src/components/NightShiftPanel.tsx`, `zumi-bot-server/frontend/src/net/useNightShift.ts`
- Modify: `zumi-bot-server/frontend/src/state/nightShift.ts` (from Task 7), `zumi-bot-server/frontend/src/components/TodoBoard.tsx` (board head)
- Test: `zumi-bot-server/frontend/tests/nightShift.test.ts`

**Interfaces:**
- Consumes: Task 10 api.
- Produces:
  - `useNightShift(connected: boolean): { view: NightShiftView | null; reload(): void }` (refetch on `nightShift:changed` and `todos:changed`, 300 ms trailing debounce, an older answer never replaces a newer one — copy `useBoard`).
  - `statusLine(v: NightShiftView, now: number, tz: string): string` — off: `"Night Shift is off"`; idle: `"N cards queued · starts 01:00 · budget $20.00"`; open: `"Running · W working, Q queued · $4.10 of $20.00 · ends 07:00"`; capped: `"Paused at its $20.00 budget"`.
  - Test ids: `board-night-shift` (moon button, `data-active` while open), `night-shift-panel`, `night-shift-enabled`, `night-shift-start`, `night-shift-end`, `night-shift-nights`, `night-shift-max`, `night-shift-budget`, `night-shift-prs`, `night-shift-checks`, `night-shift-start-now`, `night-shift-stop`, `night-shift-allow-more`.
  - Copy: the switch's line "Turn this on on one machine only: sync copies cards, not this switch."; the Local-mode line about a closed lid; queued-but-skipped cards listed with their `skipReason`. (The channel row is added in Task 18.)

- [ ] **Step 1: Write the failing tests:** `statusLine` for off, idle, open and capped, with the exact strings.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/frontend/tests/nightShift.test.ts` — FAIL.
- [ ] **Step 3: Implement** the hook, the line, the panel (a popover from the board head on desktop, full-page on a phone below 800 px; app tokens only).
- [ ] **Step 4: Run** — PASS. Build and run the app: save settings, Start now with two prioritised cards on the fake-claude dev setup (or a real agent on a scratch repo), watch the cards start and the status line move, Stop shift.

### Task 13: Keep-awake (control `awake` line and desktop blocker)

**Files:**
- Modify: `zumi-bot-server/backend/src/control.ts` (`serveControl` :25, line test :37, `queryBusy` :57, `serveStdinControl` :87/:94), `zumi-bot-server/backend/src/cli.ts` (:315), `zumi-bot-server/backend/src/app.ts` (:2288), `zumi-bot-desktop/src/main/localServer.ts` (`LocalServer` :9, :135), `zumi-bot-desktop/src/main/wslLaunch.ts` (`What` :57, `waiting` :64, regex :92, `close` :103), `zumi-bot-desktop/src/main/index.ts` (`launchLocal` :238 beside `busyTimer` :296, `stopPolling` :200)
- Test: `zumi-bot-server/backend/tests/control.test.ts`

**Interfaces:**
- Produces: `serveControl(sockPath, o: { busy(): number; processes?(): number; awake?(): Promise<boolean> | boolean })` answers `awake` with `1`/`0`; `queryBusy(…, what: 'busy' | 'processes' | 'awake')`; `serveStdinControl` and `wslLaunch` pass `awake` through; `LocalServer.awake(): Promise<number>`; in `index.ts` an `AWAKE_POLL_MS = 60_000` interval holding `powerSaveBlocker.start('prevent-app-suspension')` while the answer is `1`, stopped on `0`, an error (an older server), `stopPolling`, server switch and quit.

- [ ] **Step 1: Write the failing tests:** `awake answers 1 when the callback says so and 0 otherwise`; `a server without awake answers error`; `the stdin control relays awake`.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/backend/tests/control.test.ts` — FAIL.
- [ ] **Step 3: Implement** (app.ts wires `awake: () => nightShift.awake()`).
- [ ] **Step 4: Run** — PASS; `npm run build`; with Start now running, check `systemd-inhibit --list` shows the app's inhibitor, and that it goes after Stop shift.

## Phase 2 — PRs and CI

### Task 14: `pushBranch`, watcher grace and `onChange`

**Files:**
- Modify: `zumi-bot-server/backend/src/core/github/pullRequests.ts` (`createPr` :87–114), `zumi-bot-server/backend/src/core/github/prWatcher.ts` (deps :10, `watch` :39, `tick` :74–96), `app.ts` (:1505)
- Test: `zumi-bot-server/backend/tests/core/github/pullRequests.test.ts`, `prWatcher.test.ts`

**Interfaces:**
- Produces:
  - `PullRequests.pushBranch(chatId: string): Promise<ChatPr>` — the same checks as `createPr` steps 1–4 (worktree, default branch, dirty count with `dirtyLine`, commits, `needGh`) then `git push -u origin <branch>` (no force) and `read`; throws `NO_PR` when the chat has no PR. Factor the shared checks into one private `pushable(chatId)` used by both.
  - `PullRequests.createPr` input gains `footer?: string` appended to the body after a blank line (NightShift passes `"Opened by ZumiBot Night Shift"`).
  - `export const DIRTY_PREFIX` (or an exported `isDirtyRefusal(e: unknown): boolean`) so NightShift can tell the dirty refusal from others.
  - `PrWatcher.watch(meta: ChatMeta, o?: { graceMs?: number })` — with a grace the watch keeps polling (usual backoff) while the PR is open and its rollup is empty or equals the checks string read before the push, until `graceUntil`; then normal gating. `PrWatcherDeps.onChange?(chatId: string, pr: ChatPr): void`, called after a read that changed the checks or state.

- [ ] **Step 1: Write the failing tests** (temp repo + local bare remote + `fixtures/fake-gh.mjs`, as the file already does): `pushBranch pushes new commits to the PR's branch without force`; `pushBranch refuses a dirty tree with the count`; `pushBranch refuses with NO_PR`; `createPr appends the footer`; watcher: `with a grace a PR with no checks yet is polled until checks appear`; `with a grace a stale failing read is polled until it changes`; `onChange fires once per changed read`; `without a grace nothing changes` (pin existing behaviour).
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/backend/tests/core/github/pullRequests.test.ts zumi-bot-server/backend/tests/core/github/prWatcher.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS.

### Task 15: NightShift PR, nudge and CI hooks

**Files:**
- Modify: `zumi-bot-server/backend/src/core/nightShift/nightShift.ts`, `app.ts` (wire `pullRequests`, `prWatcher.onChange`), `zumi-bot-server/backend/src/rpc/handlers.ts` (`attempts:keep` → `d.nightShift?.kept(todoId, chatId)` after the keep)
- Test: `zumi-bot-server/backend/tests/core/nightShift/nightShiftPrs.test.ts`

**Interfaces:**
- Consumes: Task 14; Task 2 `prFenceOpen`, `CI_FIX_MAX`, `PR_GRACE_MS`.
- Produces: `NightShiftDeps` gains `prs: Pick<PullRequests, 'draftPr' | 'createPr' | 'pushBranch' | 'sendCheck'>`, `watch(meta: ChatMeta, o: { graceMs: number }): void`, `submit(chatId: string, text: string, via: SubmitVia): Promise<unknown>`; `NightShift.prChanged(chatId: string, pr: ChatPr): void`; `NightShift.kept(todoId: string, chatId: string): Promise<void>`.
- Behaviour (spec "PRs and CI"): on `turnEnded` for a chat whose card is now In review and `prFenceOpen(card, store.ownIds(), settings)`: no `meta.pr` → `draftPr` then `createPr({title, body, draft: false, footer})`; a PR and the branch ahead → `pushBranch`; then `watch(meta, { graceMs: PR_GRACE_MS })`; record `pr` on the shift card. Dirty refusal, shift open, `!nudged` → submit `"Commit all your changes on this branch, then call \`ready_for_review\` again."` via `'shift'`, `nudged = true`; any other refusal or a second dirty one → `pr = { state: 'refused', line }`. `prChanged`: checks `failing`, fence open, the shift open, `sendFailingChecks`, `ciSends < CI_FIX_MAX` → `sendCheck(chatId, failing[0].name)`, `ciSends++`. `kept`: the card has `shift` and the fence is open → the PR steps on the winner's chat. Attempt chats never open PRs before Keep.

- [ ] **Step 1: Write the failing tests** (fake `prs`, fake clock): `In review with no PR opens one with the footer`; `In review again after a fix pushes the branch`; `the dirty refusal nudges once, then records refused`; `the default-branch refusal is recorded with its line`; `failing checks are sent at most twice, only while the shift is open, only with sendFailingChecks`; `nothing happens when the fence is closed` (hand-moved card, other machine's shift id, Night Shift off, openPrs off); `an attempt chat ending opens no PR; kept opens the winner's`; `a morning Reply's fix (shift closed, fence open) still pushes but sends no CI fix`.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/backend/tests/core/nightShift/nightShiftPrs.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS; `npm test`.

## Phase 3 — the morning report

### Task 16: Reports in the Inbox stream

**Files:**
- Modify: `zumi-bot-server/shared/src/inbox.ts` (`InboxMessages`), `zumi-bot-server/backend/src/core/nightShift/nightShift.ts`, `zumi-bot-server/backend/src/rpc/handlers.ts` (`inbox:*` :2237–2255, dep type :240), `app.ts` (`inboxChanged` on file), `zumi-bot-server/frontend/src/state/inbox.ts` (`messageView` :280, `anyNewMessage` :301, `seenToSend` :311)
- Test: `zumi-bot-server/shared/tests/inbox.test.ts`, `zumi-bot-server/frontend/tests/inbox.test.ts`, `zumi-bot-server/backend/tests/core/nightShift/nightShift.test.ts`

**Interfaces:**
- Produces:
  - `interface ShiftReportEntry { kind: 'shift'; id: string; at: number /* reportAt */; title: string /* "Night Shift · Fri 28 Nov" */; headline: string; summary: ShiftSummary; costUsd: number; cards: ShiftCard[]; archivedAt?: number; deletedAt?: number }`; `InboxMessages.reports?: ShiftReportEntry[]`.
  - `NightShift.reports(): ShiftReportEntry[]` (filed, not deleted-and-stripped); `NightShift.setArchived(id, on)`, `remove(id)`, `restore(id)` with the same `UNDO_MS` / `STRIP_AFTER_MS` / `TOO_LATE` rules as `WorkflowMessages` (strip the cards and headline, keep the tombstone a year).
  - `inbox:messages` adds `reports`; `inbox:archive|remove|restore` try `WorkflowMessages`, then on `MESSAGE_NOT_FOUND` the night shift; `filed` calls `inboxChanged()`.
  - Frontend: `messageView`, `anyNewMessage` and `seenToSend` cover reports (new = `isNewReport` against the same `seenAt`), ordered with messages by time.

- [ ] **Step 1: Write the failing tests:** `a filed report is listed in inbox:messages`; `archive and delete with undo work for a report id`; `restore after the window throws TOO_LATE`; frontend `anyNewMessage is true for an unseen report`, `messageView orders a report among messages by at`, `seenToSend takes the newest of messages and reports`.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/shared/tests/inbox.test.ts zumi-bot-server/frontend/tests/inbox.test.ts zumi-bot-server/backend/tests/core/nightShift/nightShift.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS.

### Task 17: The report UI with Approve, Retry, Reply

**Files:**
- Create: `zumi-bot-server/frontend/src/components/ShiftReport.tsx`, `zumi-bot-server/frontend/src/state/shiftReport.ts`
- Modify: `zumi-bot-server/frontend/src/components/InboxMessages.tsx` (`row()` :116 branches on `kind`)
- Test: `zumi-bot-server/frontend/tests/shiftReport.test.ts`

**Interfaces:**
- Consumes: Task 16 entry; `CardQuestions` (`TodoCard.tsx` :1011), `PrChip`/`checksLine`, `changesLabel` (`state/attempts.ts`), `chats:gitChanges(chatId, 'base')`.
- Produces:
  - `interface ReportRow { todoId: string; title: string; priority?: TodoPriority; agent: string | null; outcome: ShiftOutcome; changes: string | null; pr: { number: number; url: string; state: PrState } | null; ci: 'passing' | 'failing' | 'pending' | null; prLine: string | null; actions: ('approve' | 'retry' | 'reply' | 'answer' | 'compare' | 'open')[] }`
  - `reportRows(e: ShiftReportEntry, items: ReadonlyMap<string, TodoItem>, chats: ReadonlyMap<string, ChatMeta>, approvals: Record<string, number>): ReportRow[]` — live state: review → approve, retry, reply; blocked → answer; failed → retry, open; attempts → compare; done → none; gone → title "Card removed", none.
  - Test ids: `shift-report`, `shift-report-row`, `shift-approve`, `shift-retry`, `shift-reply`.
  - Approve → `api.todos.move(id, 'done')`; Retry → `api.nightShift.retry(id)`; Reply → `api.todos.reply(id, text)`; answers through `CardQuestions` → `api.todos.answer`.

- [ ] **Step 1: Write the failing tests:** `reportRows gives approve/retry/reply for an In review card`; `answer for a blocked one`; `retry and open for a failed one`; `compare for an attempts card`; `a removed card reads Card removed with no actions` (Review Focus 5); `an approved card shows done with no actions`; `a refused PR carries its line`.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/frontend/tests/shiftReport.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS. Build and run: file a report through Start now then Stop shift; check rows, Approve, Retry, Reply, in light and dark, desktop and phone width.

### Task 18: Push notification and the `nightShift` toggle

**Files:**
- Modify: `zumi-bot-server/shared/src/notify.ts` (`NotifyToggles` :9, `DEFAULT_TOGGLES` :16, `DEFAULT_CHANNEL_TOGGLES` :23, `NotifyPayloadKind` :7, `notifyText` :165, `isToggles` :197), `zumi-bot-server/backend/src/core/notify/notifyStore.ts` (:30, :92), `zumi-bot-server/backend/src/rpc/notifyHandlers.ts` (`toggles()` :37), `zumi-bot-server/backend/src/core/notify/notifyService.ts` (beside `spendCap` :182), `zumi-bot-server/frontend/src/components/NotificationsSettings.tsx` (`TOGGLES` :11), `zumi-bot-server/frontend/src/components/ChannelsSettings.tsx` (`NOTIFY_ROWS` :7), `NightShiftPanel.tsx`, `zumi-bot-server/frontend/src/sw/clickTarget.ts`
- Test: `zumi-bot-server/shared/tests/notify.test.ts`, `zumi-bot-server/backend/tests/core/notifyStore.test.ts`, `notifyService.test.ts`, `zumi-bot-server/backend/tests/rpc/notifyHandlers.test.ts`, `zumi-bot-server/frontend/tests/clickTarget.test.ts`

**Interfaces:**
- Produces: `NotifyToggles.nightShift: boolean` (device default `true`; `DEFAULT_CHANNEL_TOGGLES.nightShift = false`, so `isChannelToggles` takes six booleans); `NotifyPayloadKind` gains `'shift'`; `NotifyService.shiftReport(o: { shiftId: string; title: string; body: string }): void` (devices whose toggle is on, then `toTargets`), click → `/inbox/<shiftId>`; old device records missing `nightShift` read it as `true` (not dropped); the device and channel settings rows "Night Shift report"; the panel's "Send the morning report to Telegram / Slack" switch sets the channel toggle, shown only when paired.

- [ ] **Step 1: Write the failing tests:** `an old device record without nightShift loads with it true`; `notifyHandlers toggles takes five booleans`; `isChannelToggles needs six`; `shiftReport goes to a device with the toggle on and not to one with it off`; `clickUrl for a shift payload is /inbox/<id>`.
- [ ] **Step 2: Run** the five files — FAIL.
- [ ] **Step 3: Implement**; NightShift's `filed` calls `notify.shiftReport({ shiftId, title, body: headline })`.
- [ ] **Step 4: Run** — PASS.

## Phase 4 — Telegram and Slack with buttons

### Task 19: The report on channels, buttons and reply-to-line

**Files:**
- Modify: `zumi-bot-server/backend/src/core/channels/buttons.ts` (`ButtonAction` :4), `channelService.ts` (`onPress` :680, `notifyTarget` :323, `onMessage` :448–490, `remember` :738, deps :47), `channelState.ts` (`msgs` :23, `readPlatform` :44, `chatOfMessage` :72/:125), `zumi-bot-server/backend/src/core/notify/notifyService.ts` (`NotifyTarget` :27), `zumi-bot-server/shared/src/channelText.ts`, `app.ts`
- Test: `zumi-bot-server/backend/tests/core/channels/channelsUnits.test.ts`, `zumi-bot-server/shared/tests/channelText.test.ts`, `zumi-bot-server/backend/tests/channelsApp.test.ts`

**Interfaces:**
- Produces:
  - `ButtonAction` gains `{ kind: 'shift'; todoId: string; act: 'approve' | 'retry' }`.
  - `NotifyTarget.shiftReport?(r: { entry: ShiftReportEntry; lines: ShiftLine[]; url: string | null }): Promise<boolean>`; `interface ShiftLine { todoId: string; title: string; priority?: TodoPriority; agent: string | null; changes: string | null; prUrl: string | null; ci: 'passing' | 'failing' | 'pending' | null; outcome: ShiftOutcome }` built server-side from the live card and chat meta (no review summary, no agent text, no paths; titles vault-scrubbed).
  - `shiftLineText(l: ShiftLine, d: Dialect): OutText` and `shiftHeadText(e: ShiftReportEntry, url: string | null, d: Dialect): OutText` in `channelText.ts`.
  - `ChannelServiceDeps.cards: { card(id: string): Promise<TodoItem | null>; approve(id: string): Promise<void>; retry(id: string): Promise<void>; reply(id: string, text: string): Promise<void> }` (app.ts: `taskCards.move(id, 'done')`, `nightShift.retry`, `taskCards.reply`).
  - `PlatformState.msgs` entries may carry a 4th element, the todo id; `readPlatform` accepts length 3 or 4; `PlatformStateView.todoOfMessage(conv: string, msgId: string): string | null`.
  - Sending: the head message, then one message per card in review (Approve, Retry), failed (Retry), blocked (link "Answer in the app"), attempts (link); buttons `once` per message, 24 h; each line remembered with its todo id. Lines go through the adapter's outbox.
  - Press: re-read the card; refuse with `"Card removed"` (removed), `"Already done"` (done), `"The card changed since the report"` (status not what the line showed); else act and `edit` the line to `"✓ Approved"` / `"↻ Retrying"`. An unknown token: `"This button expired. Open the report in the app."`.
  - Reply to a remembered shift line (before `chatOfMessage`): `cards.reply(todoId, text)`, answer `"Sent to @agent"` (display name); a refused reply (no task chat, empty) answers its sentence.
  - NightShift's `filed` hands the entry to every target with `toggles().nightShift` true and a `shiftReport` method.

- [ ] **Step 1: Write the failing tests:** `the report sends a head and one line per actionable card with the right buttons`; `Approve marks the card done and edits the line`; `Retry restarts it`; `a press on a removed card answers Card removed` (Review Focus 5); `a press on a done card answers Already done`; `an expired token answers the expiry sentence`; `a reply to a shift line goes to that card's agent and answers Sent to @agent`; `msgs entries of length 3 still read`; `nothing is sent with the toggle off`; `channelText` pins `shiftLineText` for Telegram HTML and Slack mrkdwn.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/backend/tests/core/channels/channelsUnits.test.ts zumi-bot-server/shared/tests/channelText.test.ts zumi-bot-server/backend/tests/channelsApp.test.ts` — FAIL.
- [ ] **Step 3: Implement.** If Slack's interactive buttons need more than the shared adapter gives, ship Telegram's buttons and send Slack the head and lines with links only (the spec allows it); say which in the docs.
- [ ] **Step 4: Run** — PASS; `npm test`.

## Finish

### Task 20: End-to-end suite

**Files:**
- Create: `zumi-bot-server/e2e/nightShift.e2e.mjs` (copy `attempts.e2e.mjs`'s harness: built server, temp data dir, `ZUMIBOT_VAULT_KEY_FILE` in a temp folder, fake claude, fake gh on PATH)
- Modify: root `package.json` (`"e2e:night-shift": "npm run build && node zumi-bot-server/e2e/nightShift.e2e.mjs"`), `docs/architecture/e2e.md` (one line)

- [ ] **Step 1: Write the suite:** two prioritised cards on a temp repo with a local bare remote; Start now; card A's fake agent commits and calls `ready_for_review` → a PR is opened (fake gh state shows `pr create` with the footer, no `--force`); card B's agent calls `ask_user` → Blocked; Stop shift → the Inbox lists the report with "1 ready · 1 blocked on questions"; Approve on A → Done and A's `shift` cleared; a third card with no priority never started.
- [ ] **Step 2: Run** `npm run e2e:night-shift` — expect PASS (fix the code, not the test, when it fails on behaviour the spec fixes).

### Task 21: Docs

**Files:**
- Create: `docs/architecture/night-shift.md`, `zumi-bot-docs/src/content/docs/automation/night-shift.mdx` (frontmatter like `inbox.mdx`: `title`, `description`, `sidebar.order`)
- Modify: root `CLAUDE.md` (one index line under Docs by area: `- [Night Shift](docs/architecture/night-shift.md): \`core/nightShift/\`, \`shared/src/nightShift.ts\`, \`NightShift*.tsx\`, \`ShiftReport.tsx\``), `docs/architecture/todos.md` (priority, `nightAttempts`, `shift`, Retry), `review-loop.md` (the PR exception written beside the rule, with its fence), `spend-caps.md` (the shift scope), `usage-limit-waits.md` (no starts while a wait stands), `inbox.md` (report entries), `notifications.md` (`shift` kind, `nightShift` toggle), `channels.md` (shift lines, buttons, reply routing, the 4-element `msgs`), `data.md` (`night-shift.json`, new card fields, toggles), `desktop-shell.md` (keep-awake), `e2e.md`.

- [ ] **Step 1: Write** `night-shift.md` in the house style (one dense paragraph per area: settings and file, the loop, slots, budget, PRs and CI and the fence, the report, channels, keep-awake, restart), and the user page (what it does, how to queue a card, the panel, the morning report, Telegram, the one-machine and closed-lid notes).
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/shared/tests/repoDocs.test.ts` — PASS (CLAUDE.md under 16 KB; trim a redundant phrase if needed).
- [ ] **Step 3: Run** `npm test`, `npm run typecheck`, `npm run build:server` — all PASS.
