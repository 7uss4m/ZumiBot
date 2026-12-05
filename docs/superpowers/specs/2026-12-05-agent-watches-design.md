# Agent watches (scheduled quiet checks) — design

Date: 2026-12-05. Status: draft for approval.

## Intent

When the user asks an agent to keep an eye on something ("watch iCenter daily and tell me when the 32GB model is
listed", "check MasterStore too, and tell me if the price changes"), the agent must be able to set that up itself:
check on a schedule, stay silent while nothing changes, tell the user when something does, and stop on its own after
a while. Claude's own apps offer this; ZumiBot agents today promise it and cannot keep the promise — they have no
scheduling tool, and Claude Code's own cron tool dies with the `-p` turn.

## Goals

- An agent can create, list and stop recurring checks for the chat it is in, through tools, with no UI step.
- A check that finds nothing new leaves no trace in the chat and sends no notification.
- A check that finds a change (or reaches the goal) becomes a normal visible agent reply in that chat, with the usual
  notification.
- Every watch ends by itself (default 14 days); the agent can stop it earlier when the goal is met.
- The user can see and stop every watch: in the chat and in the Routines tab.

## Non-goals

- No new scheduler, store or run history: watches are routines.
- No user-facing "create a watch" form. Users ask the agent; power users can still build a routine by hand.
- No agent `remind` tool (still listed as to-build in the reminders doc; separate work).
- No Codex, ACP or AG-UI agents in v1 (see Constraints).
- No sub-daily frequency in v1 (no hourly watches).

## Anti-goals (failure even if it works)

- 14 "nothing changed" messages in the chat, or a notification per day.
- A watch that silently stops working (an approval it cannot ask for, a failed run) and the user never learns.
- The chat's real session growing by one fetch-heavy turn per day.
- An agent able to schedule unbounded or costly work without the user being able to see it.

## Approaches considered

1. **Extend Routines (picked by the user).** Agent tools create a routine aimed at the chat with two new fields,
   `quiet` and `endsAt`. Reuses the scheduler, missed and limit policies, spend caps, run history, recovery and the
   Routines tab. Cost: a second run path inside `routineRunner` for quiet runs.
2. New "Watches" area like Reminders (own store, timer, tray). Cleaner separation, but rebuilds scheduling,
   recovery, caps and history, and adds one more place to manage things.
3. Run a normal turn and hide it when the agent says "no change". Cheapest, but the real session grows every day.
   Dropped.

## Design

### Model (`shared/src/routines.ts`)

`Routine` gains optional fields (absent in every routine saved before, read through helpers like the policies):

- `quiet?: true` — runs are quiet probes (below). Only valid with target `{kind: 'chat'}`.
- `endsAt?: number` — epoch ms. The scheduler never starts a run at or after it; when it passes, the routine is
  switched off (`enabled: false`) and its end is handled (below).
- `watch?: { agent: string; chatId: string; createdAt: number }` — set only when an agent made it, so the UI can
  label it and the tools can list a chat's own watches. `agent` is who the probe runs as (matters in a room).

`RoutineRun` gains `verdict?: 'same' | 'changed' | 'done' | 'approval' | 'unclear'` and `summary?: string` (the probe's
one-line finding, cut at 300 characters), for quiet runs only.

### Agent tools (in `zumibot_todos`, bound to the chat by the existing capability)

The bridge already knows the chat and agent of each call (`todoIpc` owner); the tools take no chat id.

- `watch { name, prompt, time, days?, ends_in_days? }` — `name` ≤ 100 chars (shown to the user); `prompt` ≤ 4000
  chars, written by the agent, self-contained: what to check, where, what the current state is, and what counts as a
  change worth telling the user; `time` `HH:MM` in the user's zone (`settings.timeZone()`, else the server's);
  `days` optional weekdays (absent = every day); `ends_in_days` 1–90, default 14. Creates an enabled routine with
  `trigger: schedule daily`, `target: {kind:'chat', chatId}`, `quiet: true`, `endsAt`, `watch`, `missedPolicy:
  'run-once'`, `limitPolicy: 'skip'`, `sessionPolicy: 'continue'`. Returns the watch id, first run time and end date
  as one sentence.
- `list_watches {}` — this chat's watches that are on: id, name, schedule, next run, end date, last verdict.
- `stop_watch { id }` — switches the routine off (kept, so its history stays). Only a watch of this chat.

Caps: 5 watches on per chat, 20 in total (refused with a sentence naming the cap). `watch` is refused for a chat
that is archived or read-only and for an engine other than Claude.

`TODO_SYSTEM` gains one fixed line (same text every turn, cache-safe): to check something again later on a schedule,
use `mcp__zumibot_todos__watch`, and never promise a recurring check you have not scheduled with it; stop a watch with
`stop_watch` once its goal is met.

### Quiet run (the probe)

When the scheduler (or Run now) starts a run of a `quiet` routine, `RoutineRunner` takes a new path instead of
`tasks.submit`:

1. Same pre-checks as today: missed policy, spend-cap gate, `ROUTINE_MAX_ACTIVE_RUNS`, `endsAt`.
2. Start a **probe**: a forked, non-persisted side run of `watch.agent` from the chat's latest clean point, built on
   `core/btw/sideRun.ts` (`--resume … --fork-session --no-session-persistence`, or a seed from visible items without a
   session), but **with tools allowed**: no `SIDE_GUARD_SETTINGS` deny hook. Its message is the routine prompt plus a
   fixed instruction: do the check now, then end the reply with exactly one last line
   `WATCH: same`, `WATCH: changed`, or `WATCH: done` (the goal the user asked for is met), preceded by a short
   summary of what was found. The last probe's summary and date (from the previous run) are included, so the agent can
   compare with its last finding and not only with the chat.
3. **Tools in the probe.** `startSideRun` gets a `tools: 'deny' | 'allow'` option that changes three things, not only
   `--settings`: no deny hook, a permission handler that decides requests (below) instead of denying all, and the
   bridges. Allowed: the engine's own tools (WebFetch, WebSearch, Read, Bash per rules), the browser bridge and the
   agent's own MCP servers and connectors (reads only: connector writes are refused, as in any unattended turn). Every
   ZumiBot bridge stays in its `side: true` refusing form, **including `zumibot_todos`** (so no to-dos, no `ask_user`,
   and a watch can never create, list or stop watches); agent asks stay refused (`REFUSAL.sideRunAsk`).
   **Permission requests:** allowed when the bridges' own auto-allows, the sandbox WebFetch host list, the chat's
   "Allow for this chat" set, or the agent's "Allow always" rules cover them; workflow step rules do not apply. The
   builder extracts that subset of `ChatService`'s inline permission logic into one shared pure-ish function used by
   both the turn and the probe (the turn's behaviour must not change; its tests prove it). Anything else is denied and
   the probe ends with verdict `approval`.
4. Read the verdict from the last line. Missing or malformed → `unclear`.
5. Act on it:
   - `same` → run `done`, `verdict: 'same'`, `summary` stored. Nothing in the chat, no notification, no unread.
   - `changed` or `done` → a normal visible routine turn in the chat (the existing `tasks.submit(…, 'routine')` path),
     whose message tells the agent what its scheduled check found (the probe's summary and its full reply text) and
     asks it to tell the user. That turn lands in the real session, so later probes fork from the new state. For
     `done` the routine is also switched off after the turn is submitted.
   - `approval` → a normal visible routine turn with the original prompt, so the approval card appears in the chat
     and the user can answer it; the run follows the existing `waiting` logic. The turn's message says this is the
     watch's check and that "Allow always" lets future checks run quietly. Accepted cost: one fetch-heavy turn in the
     real session each time a check needs a new approval (normally once).
   - `unclear` or a probe that fails (error, timeout) → run `failed` with the reason. Two failed quiet runs in a row
     → one visible turn telling the agent its watch is failing and to tell the user (so it never fails silently).
6. **Cost.** The probe's cost (from its `result`) is written to the run's `costUsd` and to Usage under the chat when
   it ends, so it counts toward the agent's daily cap from then on. No live pricing inside a probe: the run's
   `spendCap` and the agent's daily cap are checked **before** a probe starts (`capGate` on `watch.agent` only, not
   every room member), and the 10-minute timeout bounds a single probe. A routine `spendCap` the probe exceeded is
   reported on the run, not enforced mid-run (accepted for v1).

**Tracking.** Probes have no chat message, so `activeCount` does not see them: the runner keeps its own
`probes: Map<chatId, runId>` that counts toward `ROUTINE_MAX_ACTIVE_RUNS` and gives one probe per chat (a second due
in the same chat waits for the first; on restart an unfinished probe run is marked `failed` "Interrupted").

Probe limits: 10-minute timeout (longer than `/btw`'s 3 because it browses), at most one probe per chat at a time
(a second waits its turn; it does not count against `/btw`'s three). A probe never sets unread or notifies. A usage
limit during a probe skips the run (`skipReason: 'limit'`), per `limitPolicy: 'skip'`.

### End of a watch

**Waking at the end.** `createScheduler` only wakes for `nextRunAt` and is shared with workflows, so routines handle
it themselves: a routine's stored `nextRunAt` is `min(next schedule time, endsAt)` and a wake at or past `endsAt`
ends the watch instead of running it (helper in `core/routines/`, not in the generic scheduler).

When `endsAt` passes, the scheduler switches the routine off and posts one short visible routine turn in the chat
telling the agent the watch ended with no change, so it can tell the user in a sentence. (One small turn, once.) If
the chat is gone, the routine is just switched off.

Removing the chat switches off its watches (the same place that closes reminders, `chats:remove`).

### UI

- **Chat:** a "Watching" chip in the chat header when the chat has watches on (`WatchChip.tsx`): click opens a small
  menu listing each watch (name, next run, ends on, last verdict) with **Stop** and **Open in Routines**.
- **Routines tab:** a watch routine shows a "Watch" badge and its end date in its row. Its editor shows a Watch card
  with Quiet (on/off) and Ends (date), both editable; turning Quiet off makes it a normal visible routine. Recent runs
  show the verdict and summary of quiet runs.
- Routines made by hand can also be made quiet (the Watch card is shown for every chat-target routine), since the
  run path is the same.

**Saving.** `RoutineInput` gains `quiet: boolean`, `endsAt: number | null`; the save handler keeps the stored `watch`
field (it is never sent by the client), so editing a watch in Routines keeps its badge. Duplicate drops `watch`.

### Sync (decided by the user)

`npm run sync` keeps routines enabled on the VPS only and replaces the PC's `routines.json`. Watches must survive it:
`deploy/sync.mjs` joins **watch routines** (those with a `watch` field) by id across both sides before the usual
routine handling. A watch that exists only on the PC is pushed to the VPS **enabled** (it runs there from then on) and
kept switched off locally like every routine; one on both sides keeps the later `updatedAt` (so a stop on either
side stays stopped); runs stay newest-wins as today. Non-watch routines keep today's VPS-wins rule. The sync's
summary says how many watches it moved to the VPS. Docs: `deploy-and-sync.md`.

### Docs

- `docs/architecture/routines.md`: quiet runs, `endsAt`, `watch`, verdicts.
- `docs/architecture/todos.md` (the zumibot_todos tools): the three tools.
- `zumi-bot-docs`: a user page section, "Ask an agent to watch something".

## Constraints

- Claude agents only in v1: the watch tools live in `zumibot_todos`, which Codex/ACP/AG-UI agents do not get, and the
  probe relies on Claude's `--fork-session`. The tool refuses other engines with a sentence.
- Never `--dangerously-skip-permissions` or `bypassPermissions` in the probe (repo rule).
- The probe runs with the chat's folder and the agent's MCP servers, as a normal turn would; it must not hold the
  chat's run lock (the user can chat while a probe runs).
- Logs name routine and run ids, never prompts, summaries or fetched content.
- Every arg from the agent is checked on the server (`rpc/args.ts`-style), not only in the bridge.

## Calls I made (correct any)

- Watch creation needs no approval card; the agent's tool call row and the Watching chip make it visible, and caps
  bound it.
- Default 14 days, max 90; 5 per chat, 20 total; daily or chosen weekdays only.
- A change triggers a second, visible turn rather than pasting the probe's reply into the chat: the main session
  learns the new state, and the existing notification and unread paths are reused.
- Expiry costs one small visible turn so the user hears the watch ended.
- `limitPolicy: 'skip'` for watches: a missed day is fine, the next day checks again.

## Left to the builder

- Exact helper names, file split inside `core/routines/` (e.g. `quietRun.ts`), and how much of `sideRun.ts` is
  reused vs. parameterised (a `tools: 'deny' | 'allow'` option is the expected shape).
- The exact fixed probe instruction and follow-up turn texts.
- Room specifics: the follow-up turn mentions `@agent` as routines do today.
- Tests: fake claude script that emits each verdict; runner tests for each branch; tool arg tests; an e2e probe run.
