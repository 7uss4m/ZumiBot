# Night Shift: the board runs itself overnight

Status: design, approved approach A (own service). Date: 2026-11-28.

## Intent

"Go to sleep, wake up to PRs." The user queues cards in the evening, sets a time window (say 01:00–07:00) and a
budget, and goes to bed. Agents work the queue highest priority first, each card in its own worktree, a few at a time.
A finished card gets a pull request and its CI is watched; a failing check goes back to the agent. Everything stops at
the shift's budget and waits out usage limits. In the morning one report in the Inbox (and on Telegram, with buttons)
says "7 done, 2 blocked on questions, $18", and each card shows its diff, PR and CI result with one-tap **Approve**,
**Retry** or **Reply**.

It is also the best demo story for zumibot.run, so the first-run path (set a priority, press **Start now**) must work
without reading docs.

## Goals

- A per-machine Night Shift that starts at a set time on chosen nights, works the prioritised queue with a concurrency
  limit, and ends at a set time.
- A priority on cards; only cards with a priority are ever taken.
- Parallel attempts for cards the user flags.
- PR opened and CI watched automatically for cards the shift started; failing checks sent back to the agent, bounded.
- A shift budget: no new starts past it, running chats paused at it.
- A morning report in the Inbox, pushed to devices, and to Telegram (and Slack) with Approve and Retry buttons and
  reply-to-card.
- Local mode keeps the PC awake for the window.

## Non-goals

- No merging. Approve marks the card Done; the user merges on GitHub.
- No unassigned cards: the shift never picks an agent or a folder for a card.
- No rooms: a shift card is a single-agent task chat, as attempts are.
- No auto-resume past a spend cap, ever. Usage-limit waits continue as they already do.
- No change to what happens outside a shift: the PR button, Send to agent and task cards behave exactly as today for
  cards the shift did not start.

## Anti-goals (would make it a failure even if it works)

- A card the user did not prioritise runs and spends money overnight.
- An agent gets push rights, or anything is pushed with `--force`, to a default branch, or from a dirty tree.
- The shift loops: retries, CI fixes or commit nudges that never end, or spend past the budget.
- Two machines (Local PC and VPS) both run the same night and start every card twice.
- A summary that reports success while PRs were refused or CI is red.

## Constraints from the existing design

- **The PR rule.** `review-loop.md` says push and PR creation happen "only on the user's click: no agent tool, no
  workflow step, no routine and no poll". Night Shift is a deliberate, fenced exception: the **server** (never an agent
  tool) pushes and opens PRs only for cards a shift the user enabled has started (`TodoItem.shift`), with every existing
  refusal (uncommitted changes, default branch, never `--force`, never `--force-with-lease`, never a branch delete).
  `review-loop.md` gets the exception written next to the rule.
- **Spend caps.** Going on past a cap is always the user's act (`spend-caps.md`). Agents' `dailySpendCap:` still apply
  inside a shift; the shift budget is one more cap.
- **Usage limits.** Task chats already continue after a usage-limit reset by themselves (`limitResumes`). The shift adds
  nothing there except not starting new cards while a wait stands.
- **Approvals.** A shift is only as autonomous as the user's permission mode and remembered approvals. A tool approval
  shows the card as Blocked on the board only (`boardColumn`, `shared/src/todos.ts`); the stored status stays and the
  turn stays `inFlight`, since a permission prompt has no timeout. So the shift reads waiting approvals itself
  (`ChatService.pendingCounts`): a chat with one pending takes **no slot** and counts as settled for filing the report,
  and the report says "waiting for approval". It keeps waiting past the window end for the user's morning answer.
  Never `--dangerously-skip-permissions` or `bypassPermissions`.
- **Engines.** Only agents with `bridges` can take cards (`givableAgents`), so ACP and remote agents never run in a
  shift. Every engine with `bridges` also reports `cost`, so the budget always holds; no extra refusal is needed.
- **Where things are built.** `TaskCards` and `AttemptSets` are built inside `createHandlers` (`rpc/handlers.ts`), with
  `placeAgent`, `isolate` and `archiveChat` as closures there, while `onTurnEnd` lives in `app.ts`. NightShift needs
  both, so the builder lifts their construction into `app.ts` (passing them into `HandlerDeps`), or builds NightShift
  in `createHandlers` and hands `app.ts` its hooks.
- Three places per new RPC (`shared/src/types.ts`, `rpc/handlers.ts`, `frontend/src/net/api.ts`); handlers validate
  every argument. New card fields optional. Pure logic in `shared/src` and `frontend/src/state` with tests. No new
  dependency. Docs in the same change.

## Approaches considered

- **A. Its own service, `core/nightShift/` (picked).** A minute tick and its own file; drives `TaskCards`,
  `AttemptSets`, `PullRequests`, `TaskQueue.pause` and the channel services directly. Deterministic slots, budget and
  window end; picks up a card prioritised at 03:00; the PR exception stays in one place. Most new code, and its own
  report rather than the workflow run view.
- **B. Workflow steps** ("Start card", "Open PR", a built-in Night Shift workflow with For each). Reuses the per-run cap,
  run view and Notify, but For each fixes its list at start, a step waiting hours on a card does not fit the engine,
  Telegram buttons are not workflow-shaped, and any user workflow could then push. Rejected.
- **C. A night-manager agent on a routine** using the to-do tools and `gh`. Least code, but spends tokens to schedule,
  cannot hold slots or budget deterministically, and gives an agent push rights. Rejected.

The user picked A.

## Decisions taken with the user

1. **Which cards:** a card is queued when it is in **New**, has a **priority**, and either has an agent assignee with a
   folder, or has saved night attempt picks with a folder. Priority is the opt-in; no priority, never taken.
2. **Approve** marks the card Done. It never merges.
3. **Telegram gets buttons:** Approve and Retry on each card's line, and a reply to a line goes to that card's agent.
4. Approach A.
5. **The PR exception lasts until the card is moved by hand:** it covers a shift card on the machine that ran the
   shift, through the morning's Retry and Reply, and ends at Done, a hand move or a reassign.

## Design

### Card fields (`shared/src/todos.ts`, all optional)

```ts
export type TodoPriority = 'urgent' | 'high' | 'medium' | 'low'
export interface TodoItem {
  // ...existing
  priority?: TodoPriority            // absent = none: never taken by a shift
  nightAttempts?: { agents: string[]; folder: string } // 2–5 picks and their folder, same rules as attempts:start
  shift?: { id: string; at: number }  // the shift that started it (set by the shift, kept through a Retry from its report)
}
```

- Setting or clearing priority and night attempt picks is a restamp (same rev), like assigning: agents are not told.
- `shift` is a restamp too. It is what fences the PR exception (decided with the user): auto-PR and auto-push apply
  only when **all** hold: the card's `shift` is set, that shift id is in **this machine's** `night-shift.json`
  records (so a synced mark never makes the other machine push), Night Shift is enabled here, and `openPrs` is on.
- `shift` **clears** when the user takes the card over by hand: it goes to Done (Approve included), or is dragged or
  has its status changed by hand, or is reassigned. Retry and Reply from the report keep it, so the fix that follows a
  morning Reply still reaches the PR. Moves the card's own chat makes (In progress, In review, Blocked) never clear it.
- An agent rename moves names in `nightAttempts.agents` (`ChatStore.renameAgent`). Sync merges these fields with the
  item, as every card field.
- RPCs: `todos:setPriority(id, priority | null)`, `todos:setNightAttempts(id, agents | null)` (validated as
  `attempts:start` validates picks, folder included).

### Board UI

- A **Priority** pill on the card hero (next to Status and Assignee): None, Urgent, High, Medium, Low, each with a small
  icon. The Kanban card shows a priority tag; the Grid gets a **Priority** column (sortable); the Kanban ⋯ menu gets
  **Priority ›**. Filters gain priority.
- New sorts by priority (urgent first, none last), then oldest first. Other columns keep their order.
- A card with a priority but no way to run (no assignee and no night attempts, or an agent without a folder) shows
  "Night Shift skips this: assign an agent" under the pill.
- The **Run attempts…** dialog gets **Run tonight** beside **Run**: it saves the picks and the dialog's folder as
  `nightAttempts` instead of starting. The folder lives there, not in the card's `folder`: `assignTodo` drops `folder`
  whenever the assignee is not an agent, and the attempts design leaves an unassigned card's folder alone. The card's Attempts box then reads
  "Runs as 3 attempts in tonight's shift" with **Clear**.

### Settings and status (`night-shift.json`, per machine, never synced)

```ts
interface NightShiftSettings {
  enabled: boolean           // off by default; only the machine that should run the night turns it on
  start: string              // "01:00", in AppSettings.timeZone (else the server's)
  end: string                // "07:00"; end <= start means the window crosses midnight
  nights: number[]           // 0–6, the weekday the window starts on; default every night
  maxAtOnce: number          // 1–10, default 2
  budgetUsd: number          // parseSpendCap rules, default 20
  openPrs: boolean           // default true
  sendFailingChecks: boolean // default true; at most CI_FIX_MAX (2) sends per card per shift
}
interface NightShiftFile { v: 1; settings: NightShiftSettings; shifts: ShiftRecord[] } // newest 30 shifts kept
```

Per machine, like `spend-caps.json` and channels' `run`: `npm run sync` never copies it, so after a sync only the
machine where the user turned it on runs the night. Nothing can stop the user turning it on on both machines (sync is
by hand, so neither sees the other's shift in time), so the switch carries the line "Turn this on on one machine only:
sync copies cards, not this switch." The file is 0600 through `writeFileAtomic`; `data.md` lists it.

**Where the user sees it:** a **Night Shift** button in the board's head (a moon icon, with a dot while a shift runs)
opens a panel:

- the switch, window, nights, max at once, budget, Open PRs, Send failing checks back;
- **Tonight:** "5 cards queued · starts 01:00 · budget $20", or while running "Running · 2 working, 3 queued · $4.10 of
  $20 · ends 07:00", with **Stop shift**;
- **Start now**: a shift from now until the next window end (or 6 hours when no window is set), for a first try and the
  demo;
- **Send the morning report to Telegram / Slack**: the channel's `shift` notify toggle (below), shown only when paired;
- a note when the folder of a queued card is not a git repo ("skipped: not a git repository").

RPCs: `nightShift:get()` → `{settings, active: ShiftRecord | null, queue: string[]}` (queue = todo ids in pick order),
`nightShift:save(settings)`, `nightShift:startNow()`, `nightShift:stop()`, `nightShift:reports()` → the kept shift
records, `nightShift:retry(todoId)`. Changes broadcast `nightShift:changed` with an empty payload; the client refetches.

### The shift record

```ts
interface ShiftRecord {
  id: string
  startedAt: number
  endsAt: number             // planned end
  endedAt: number | null     // when it ended (window end, Stop shift, or the budget with nothing left running)
  budgetUsd: number          // the cap at start
  limitUsd: number           // budget, or higher after a Resume raised it (raisedLimit)
  cards: ShiftCard[]         // in start order
  capHitAt: number | null
  reportAt: number | null    // when the report was filed
  summary: ShiftSummary | null // the counts frozen at report time
  costUsd: number | null     // frozen at report time
}
interface ShiftCard {
  todoId: string
  startedAt: number
  chatIds: string[]          // the task chat, or every attempt chat
  attempts: boolean
  ciSends: number            // failing checks sent back this shift
  nudged: boolean            // the one "commit your work" message was sent
  pr?: { state: 'opened' | 'pushed' | 'refused'; line?: string } // the last auto-PR outcome
}
```

### The loop (`core/nightShift/nightShift.ts`)

Built in `app.ts` beside `TaskCards` and `AttemptSets`. One timer: wake at the next window start, else every 60 s while
a shift runs. Each tick, under one per-service queue:

1. **Open a shift** when enabled, tonight is a chosen night, now is inside the window and no shift is open → new
   `ShiftRecord`. **Start now** opens one at once.
2. **Close it** at `endsAt` or **Stop shift**: no new starts from then on, no more CI sends or nudges. Running turns
   finish their current turn (nothing is stopped). The report is filed when every shift chat is idle or waits only on
   approvals, or 30 minutes after the end, whichever comes first. **Stop shift** files it at once.
3. **Pick and start** while: the shift is open, spent < limit, no shift chat (or any chat) has a usage-limit wait
   standing (`ChatMeta.resume`), and free slots > 0. Slots = `maxAtOnce` minus the shift's chats that are running or
   whose card is To do / In progress, leaving out chats with a pending approval. Candidates: `queuedCards(board)`
   (pure, `shared/src/nightShift.ts`): New, not done/removed, priority set, runnable (agent + folder, or night attempts),
   not already in this shift, its agents' daily caps not tripped today (`SpendCaps.gate`), sorted by priority then
   `updatedAt` oldest first. A card already started this shift and back in New (failed) is not picked again: one try
   per card per shift.
   - **Task card:** set `shift`, then start it with **forced isolation** (below). A card that already has a live task
     chat from earlier work (a stopped or failed turn leaves one) continues in that chat when the chat runs in a
     worktree, as `TaskCards.start` does today; when it does not (it runs in the source checkout, where `createPr`
     refuses with `NO_WORKTREE`), the shift starts it fresh as Retry does (`TaskCards.restart`).
   - **Attempt card:** needs as many free slots as picks; a set larger than `maxAtOnce` starts only when nothing else
     of the shift runs. `AttemptSets.start(id, picks, folder)`; then set `shift`.
   - A start that throws (folder gone, not a repo, agent broken) is recorded on the shift as skipped with its sentence,
     and the card stays in New.
4. **Restart.** At server start, an open shift whose `endsAt` has passed is closed and reported; one still inside its
   window resumes ticking with the same id.

**Forced isolation.** "Each card in its own worktree" holds even when the folder's "Isolate in worktree" toggle is off:
`TaskCardsDeps.place` grows an `isolate: true` option for shift starts, so `place` makes a worktree for any git repo.
A folder that is not a git repo is skipped. (Attempts already require isolation and keep their refusal.)

**Slots count only the shift's own chats.** A task the user starts by hand at night does not take a slot.

### The task chat's prompt

`taskNote` gains one paragraph for a card with `shift` set while its shift is open: "This card runs in the Night
Shift. Nobody is watching: ask with `ask_user` only when you cannot go on, otherwise make the call yourself and say so
in your summary. Commit all your work on this branch before you call `ready_for_review`; ZumiBot pushes the branch and
opens the pull request." The note sits at the message's end, so the prompt cache is unaffected.

### PRs and CI (the fenced exception)

Hooked on the card reaching **In review** (`TodoService` already moves it at `turnEnded`; NightShift subscribes to the
same turn end). Only inside the fence above (`card.shift` set, its shift on this machine, Night Shift enabled here,
`openPrs` on):

- **No PR yet:** `PullRequests.draftPr(chatId)` for the title and body, then `createPr(chatId, {title, body,
  draft: false})`. The body ends with a line "Opened by ZumiBot Night Shift". Every existing refusal applies.
- **PR exists, branch ahead of the remote:** a new `PullRequests.pushBranch(chatId)` (the same push as `createPr`'s
  step 3, its refusals included) so the PR carries the agent's fix.
- **Refused for uncommitted changes**, inside the window, first time this shift: one message to the agent ("Commit all
  your changes on this branch, then call `ready_for_review` again."), `nudged = true`. Any other refusal, or a second
  dirty one, is recorded on the shift card (`pr.state = 'refused'`, git's or gh's own line) and shown in the report.
- Attempt cards open no PR while the set runs. The user's **Keep this one** in the morning opens the winner's PR when
  the card has `shift` set (the Keep is the user's click).
- **CI:** the existing `PrWatcher` polls only while checks are `pending` (`prUnfinished`), so it would never watch a
  fresh PR whose checks are not registered yet (an empty rollup) nor a branch just pushed after a `failing` read. A
  shift create or push therefore arms it with a grace (`watch(meta, { graceMs: 10 min })`): it polls on the usual
  backoff while the rollup is empty or still shows the pre-push result, until checks report, then follows the normal
  rules. A new `onChange(chatId, pr)` dep tells NightShift; when checks turn
  `failing`, the card has `shift`, the shift is open, `sendFailingChecks` is on and `ciSends < 2`:
  `PullRequests.sendCheck(chatId, firstFailing)`, `ciSends++`. The agent's turn moves the card In progress → In review,
  which pushes again (above).
- A **Retry** or **Reply** from the report keeps `shift` set, so its next In review still opens or pushes the PR. CI
  sends and nudges happen only while the shift is open.

### Shift budget (a fourth cap kind)

- `CapScope` gains `{ kind: 'shift'; shiftId: string }`; `CapPause.label` is "Night Shift".
- Spent = the exact cost stored for the shift's chats since `startedAt` (a new `UsageService.chatsSpend(chatIds, from)`)
  plus their live estimates (`SpendCaps.live`). `SpendCaps.check` judges it for any chat of the open shift.
- At the limit: `capHitAt` is set, no new starts, every running shift chat pauses with the cap (`TaskQueue.pause(chatId,
  cap)`), one `spend-cap` notification. **Resume** on a chat (or **Allow more** in the Night Shift panel) is the user's
  act and raises the shift's `limitUsd` by one budget's worth (`raisedLimit`), after which starts go on if the window
  is still open.
- **Agents' daily caps hold shift turns too.** Today a tripped day pauses only automated turns (routine and workflow
  messages, `SpendCaps.check`), and a shift start goes in as a user message. So a shift's messages (the card, the
  continue, CI sends, the nudge) are marked automated for the caps (as a routine run's are), and the picker skips an
  agent whose day is tripped (above).

### The morning report

Filed once per shift (`reportAt`), skipped when the shift started no card.

- **Summary (frozen at filing):** counts by outcome, read from each card's state (`shiftOutcome`, pure):
  `review` (In review: "ready"), `done`, `blocked` (questions), `approval` (approval cards waiting), `failed` (back in
  New after a stopped or failed turn), `running` (still going at filing), `attempts` (a set to compare), `skipped`
  (couldn't start), plus `notStarted` (queued but never reached: time or budget), and `costUsd`. Headline:
  "7 ready · 2 blocked on questions · 1 failed · $18.40" (`shiftHeadline`).
- **Inbox:** a new entry in **Messages**, "Night Shift · Fri 28 Nov", merged into the stream by `reportAt` and counted
  new against the same `seenAt`. It renders live (`ShiftReport.tsx`, pure rows in `state/nightShift.ts`): one row per
  card with priority, title, agent, diff stats since base (`chats:gitChanges(chatId, 'base')`), PR link and state, CI
  (passing / failing / pending), the cost, and:
  - In review: **Approve** (`todos:move(id, 'done')`), **Retry**, **Reply** (a line, `todos:reply`).
  - Blocked: the questions answered in place (`CardQuestions`), as the Inbox's waiting entry does.
  - Failed: **Retry**, **Open chat →**.
  - Attempts: "3 attempts ready" with **Compare →** (opens the card).
  - A refused PR shows its line.
  Archive and Delete work as for other messages (stored on the shift record: `archivedAt`, `deletedAt`, the same
  tombstone and Undo rules as `workflow-messages.json`).
- **Push:** a new notify kind `shift` ("Night Shift report", the headline as body, click opens the report), under a new
  device toggle "Night Shift report", on by default.
- **Retry** (`nightShift:retry`): starts the card over now in a **fresh** chat and worktree (`TaskCards.restart`: the
  card's `task` link is replaced, its questions dropped; the old chat and branch stay untouched). An attempt card's
  Retry runs its picks again as a new set. It is an ordinary start (no slot, no shift budget) but keeps `shift` (above).

### Telegram and Slack

- Channel notify toggles gain `shift` (`ChannelNotifyToggles`, `isChannelToggles` takes six booleans), off by default,
  set from Settings › Channels and the Night Shift panel.
- At filing, each paired target with `shift` on gets: the headline message (title "Night Shift", the counts, the
  Inbox link on a VPS), then one message per card that needs the user: In review (Approve, Retry), Failed (Retry),
  Blocked ("answer in the app" link), Attempts (link). Each line: priority, the card title (vault-scrubbed, as chat
  titles already go), the agent, `+a −r · n files`, the PR link, CI state. No review summary, no agent text, no paths.
- Buttons: a new `ButtonAction` `{ kind: 'shift'; todoId: string; act: 'approve' | 'retry' }` through `ButtonTokens`
  (24 h, `once` per message). A press re-reads the card and refuses with a sentence when it moved meanwhile ("Already
  done", "The card changed since the report", "Card removed"); on success the line is edited to "✓ Approved" /
  "↻ Retrying". Tokens are in memory, so after a restart a press reads "This button expired. Open the report in the
  app."
- **Reply to a card's line** goes to `TaskCards.reply` for that card, so the agent gets the text in its chat; the bot
  answers "Sent to @agent". Reply routing today maps a bot message to a chat id (`channel-state.json` `msgs`), and a
  Retry replaces the card's chat, so a shift line's entry carries the todo id instead (an optional field on the entry;
  older entries read as before).
- Rate: lines go through the existing outbox (about one a second).
- Both platforms share the channel interface; if Slack's buttons turn out costly, Telegram ships first and Slack gets
  the summary and links only.

### Keep-awake (desktop, Local mode)

- The control channel answers a new line `awake` with `1` while the PC must stay up: Night Shift is enabled and now is
  between six hours before tonight's window start and its end, or a shift is open (`stayAwake`, pure).
- `localServer.ts` asks every 60 s and holds `powerSaveBlocker.start('prevent-app-suspension')` while it reads `1`,
  released when it reads `0`, on server switch and on quit. An older server answers `error`, read as `0`.
- Limits, said in the panel: a closed laptop lid still sleeps on most setups; VPS mode needs nothing.

### Data folder

`night-shift.json` (new, per machine, never synced). New optional fields on `todos.json` items (`priority`,
`nightAttempts`, `shift`). Channel notify toggles gain `shift` in `channels.json`. Device notify toggles gain `shift` in
the notify store.

### Tests

- `shared/tests/nightShift.test.ts`: `queuedCards` (eligibility, order, one try per shift), slot counting with attempt
  sets, window math across midnight and time zones and chosen nights, `stayAwake`, `shiftOutcome`, `shiftHeadline`.
- `backend/tests/core/nightShift/`: a hand-driven clock and fake deps: open/close, Start now, Stop shift, restart
  recovery, the budget hold and Resume raising it, no starts while a usage-limit wait stands, forced isolation and the
  not-a-repo skip, auto-PR against a temp repo with a local bare remote and the fake gh (open, push again, dirty
  nudge once, default-branch refusal recorded), CI sends capped at 2 and only while open, report filing timing.
- Channel tests: the shift button action, refusals, reply-to-line routing, the six-toggle parse.
- Frontend `state/` tests: report rows, priority sort, the panel's status line.
- An e2e `e2e:night-shift` with fake claude and fake gh: Start now, two prioritised cards, one ends In review → PR
  opened, one asks → Blocked, Stop shift → report in the Inbox with the right counts.

## Left to the builder

- Exact icon set and copy beyond what is quoted here; the panel's layout (follow the board's tokens and the Settings
  look).
- How NightShift subscribes to turn ends and card moves (a hook beside `TodoService.turnEnded` in `app.ts` is the
  obvious place).
- Whether `pushBranch` is its own method or a flag on `createPr`.
- The report's empty and loading states.
- Splitting the work into phases (suggested: 1 priority + queue + loop + budget + keep-awake; 2 auto-PR and CI; 3
  report in Inbox + push; 4 channels with buttons).

## Calls made by the designer (the user may overrule)

- Four priority levels; New sorts by priority.
- Defaults: max 2 at once, $20 budget, every night, Open PRs and Send failing checks on.
- Forced worktree isolation for shift cards; non-repo folders skipped.
- One try per card per shift; CI sends capped at 2; one commit nudge.
- Window end lets running turns finish; report filed when all are idle or 30 minutes after the end.
- No new starts while any usage-limit wait stands (one account limit).
- Slots count only the shift's own chats; an attempt set takes one slot per attempt.
- Attempts open no PR until Keep; Keep opens the winner's PR for a shift card.
- Retry = fresh chat and worktree, now; keeps the card's `shift` mark so the PR still opens.
- PRs open ready (not draft).
- Report as an Inbox Messages entry; new push kind on by default; Telegram toggle off by default.
- Keep-awake from six hours before the window to its end.
- Slack gets the same lines and buttons through the shared interface, Telegram first if Slack proves costly.
- A chat waiting on a tool approval takes no slot and keeps waiting past the window for the morning.
- A queued card with an earlier task chat continues it when it has a worktree, else starts fresh.
- Shift messages count as automated for agents' daily caps; the picker skips tripped agents.
- Two machines: a warning on the switch, no guard (sync is by hand).
- Night attempt picks keep their own folder.
