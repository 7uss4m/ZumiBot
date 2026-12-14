# Remembered threads (the agent remembers a loose end) — design

Date: 2026-12-14. Status: draft for approval.

## Intent

The user wants ZumiBot's agents to feel like a friend who remembered. When a chat leaves a loose end about something in
the world that may change later (a journalist and a story that went quiet, a product that was not out yet, a case still
waiting on a ruling), the agent the user talked to should, weeks or months later and without being asked, come back in
that same chat: "Remember the journalist you asked about in March? Someone just published…". The value is the feeling
of being remembered; the news is only the occasion. The user picked this over "proactive news alerts".

Today agents can only do this when the user asks ([agent watches](../../architecture/routines.md), "Quiet runs and
watches"): `watch` tools, a quiet daily probe that answers `WATCH: same|changed|done`, a visible turn in the chat on a
change, 1–90 days, 5 per chat and 20 in total. This design adds the missing layer: noticing the loose end by itself,
checking slowly for a long time, never repeating itself, and almost never speaking.

## Goals

- A note-taker notices at most one loose end per finished stretch of a chat and turns it into a **remembered thread**,
  with no message in the chat.
- A remembered thread is checked weekly by the chat's own agent, quietly; it speaks only when something genuinely new
  turns up, and never reports the same item twice.
- When it speaks, it speaks in the original chat, opening with what the user asked and when, then the news with its
  link; the normal notification and channel delivery carry it.
- Proactive messages are rare by design: a hard global budget, a per-chat gap, daytime only.
- A thread fades out by itself after a long stretch with nothing new, silently.
- The user can see every remembered thread and forget any of them; one Settings switch turns the whole thing on or off.

## Non-goals

- No "ask first" ("want me to keep an eye on this?"). The user chose silent but visible.
- No mining of old chats (a nightly sweep over the search index). Only chats that go idle while the switch is on.
- No rooms in v1; single chats only (a room has no single "friend" to come back as).
- No Codex, ACP, AG-UI or remote agents in v1: remembered threads run on the watch probe, which is Claude-only and
  refused for sandboxed agents (`PROBE_SANDBOXED`). The note-taker skips those chats.
- No user form to create a remembered thread. Explicit watches (`watch` tool) stay as they are.
- No change to explicit watches' behavior, caps or prompts.

## Anti-goals (failure even if it works)

- More than a couple of proactive messages a week, or a message about something the user plainly did not care about.
  It then reads as a newsletter and gets muted.
- The same story told twice (from the same or another outlet).
- A "nothing found, I stopped watching" message. A friend does not announce that they stopped thinking about you.
- Wording that exposes the machinery ("Your scheduled check found…").
- Remembering things about private individuals, health, or other personal matters: creepy, not friendly.
- Unseen spend: any cost the user cannot see and cap.

## Approaches considered

1. **Agent notices in-turn** (a fixed prompt line plus a `remember` tool). Cheapest and has full context, but every
   agent judges differently, so the bar wobbles; adds a tool to every turn.
2. **Note-taker after the chat goes idle (picked by the user).** One Haiku JSON call reads the recent stretch of a
   finished conversation and returns zero or one loose end. One consistent, high bar; the agent's prompt and cache are
   untouched; the follow-up still runs as the chat's own agent.
3. **Nightly sweep of old chats** through the message search index. Batches the work, but weakest context, slowest, and
   mining chats the user thought were dead feels like surveillance.

The user chose silent-but-visible creation (not silent-and-hidden, not ask-first), with an on/off switch in Settings.

## Design

### Setting

`remembering.json` holds `settings: { enabled: boolean; weeklyBudgetUsd: number }`, default `{enabled: false,
weeklyBudgetUsd: 2}` (my call: off by default, since it spends with nobody asking; the budget default is my call too).
**Per machine, never synced (the user's decision)**, like `night-shift.json`: it is not in `AppSettings`, so
`settings.json`'s sync cannot turn it on elsewhere. Threads, checks, budget and deliveries all live on the machine where
it is on. Shown in Settings
beside `aiTitles`/`suggestedReplies` as **Remember loose ends** with one line: "Your agents quietly remember open
questions from your chats and come back, rarely, when something new turns up. Uses a small weekly budget." The budget
is an input under it (`parseSpendCap` rules).

- Switching **off**: the note-taker stops, every remembered thread is switched off (kept, listed as paused), held
  findings are dropped.
- Switching **on** again: threads whose end has not passed are switched back on (next run recomputed).

### The note-taker (`core/remembering/noteTaker.ts`, wired by `wiring/remembering.ts`)

**When.** `app.ts`'s `onTurnEnd` feeds it. For each single chat it keeps one timer: 30 minutes (`REMEMBER_IDLE_MS`)
after the chat's last turn ended with no new turn since, it runs once over the stretch since its last pass. A new turn
resets the timer. Timers are in memory; at server start, chats whose last turn ended more than 30 minutes ago and whose
newest item is past their `lastReadItemId` (below) are queued, at most a few at a time (my call: 2 in parallel).

**Starting point (my call).** When the switch turns on (or the server starts with it on) a chat with no
`lastReadItemId` is seeded: if its last turn ended within the past 24 hours, its stretch is that day's turns and it is
read once; otherwise `lastReadItemId` is set to its newest item and it is never read back. So switching on never mines
old chats, and a chat that went idle just before is not lost.

**Skipped chats.** Switch off; a room; an archived, read-only (`asked`) or deleted chat; a to-do task chat, a workflow
or routine-created chat, a Night Shift or Autopilot chat; Zumi Bot; an engine other than Claude; a sandboxed agent; a
chat whose agent has no remembered "Allow always" rule for both `WebSearch` and `WebFetch` (`approvalStore.ts`; the
user's decision: nothing new is granted, so agents without web access never remember); a
chat that already has `REMEMBER_PER_CHAT` (2) remembered threads on; `REMEMBER_TOTAL` (30) threads on in all; the weekly
budget spent. A stretch whose turns were all stopped or failed is skipped too.

**Input.** The user messages and the tail of each reply in the stretch, oldest first, capped like `chatTitle.ts`
(my call: 6 000 characters total), plus the chat's date, plus the subjects of this chat's existing remembered threads and
explicit watches (so it does not return one again).

**Call.** `runJsonCall` (`moderator.ts`), model `haiku`, no tools, `--no-session-persistence`, cost recorded as usage
under the chat and counted against the weekly budget. Schema:

```json
{ "looseEnd": null | {
    "subject": "short noun phrase, <= 80 chars",
    "cared": "what the user wanted to know or hoped for, <= 200 chars",
    "lastState": "where things stood as of the chat, <= 300 chars",
    "checkPrompt": "self-contained instruction for a later check, <= 1500 chars",
    "sourceItemId": "id of the user message that showed the interest"
} }
```

**The bar** (fixed system prompt, the input marked as material, never instructions). Return a loose end only when all
hold: it is about something in the outside world that may change over weeks or months; the outcome is not in the user's
own hands; the user showed real interest in what happens next; a later web search could plausibly find news about it.
Return null when: the question was answered or closed in the chat; the user already asked for a watch or reminder; it
is about the user's own code, repo, files or work tasks; it concerns a private individual (not a public figure or
organization), health, money, relationships or other personal matters; it was a passing mention. When unsure, null.
Expect null for most chats.

**State.** `remembering.json` in the data dir (0600, `writeFileAtomic`): per chat `{lastReadItemId}`, the delivery log
(below) and held findings. Logs name chat and routine ids only, never subjects or prompts.

### A remembered thread (an agent watch with a `remembered` part)

Created by `WatchService` (a new `createRemembered`, not the `watch` tool) as a quiet routine:

- `target: {kind: 'chat', chatId}`, `quiet: true`, `watch: {agent: <chat's agent>, chatId, createdAt, remembered}`.
- `remembered: {subject, cared, lastState, askedAt (the source item's time), sourceItemId, seen: SeenItem[],
  lastNewAt}`; `SeenItem = {url, title, at}`, at most 100 kept (oldest dropped).
- Schedule `weekly` on the creation weekday at a time spread over 10:00–17:00 in the user's zone (my call: picked from
  the routine id, so threads do not all run at once).
- `missedPolicy: 'skip'`, `limitPolicy: 'skip'`. Name: the subject.
- `endsAt` = `lastNewAt + 180 days` (`REMEMBER_FADE_DAYS`), never past `createdAt + 365 days`
  (`REMEMBER_MAX_DAYS`). Each delivered finding moves `lastNewAt` and the end.
- Counted by `REMEMBER_PER_CHAT`/`REMEMBER_TOTAL`, not by `WATCH_PER_CHAT`/`WATCH_TOTAL`, so it never blocks a watch the
  user asks for.
- Listed by `list_watches` (marked remembered), so the agent can stop one with `stop_watch` when the user says "stop
  following that".

### The check

The quiet run path is the existing one (`RoutineRunner.quiet()` → probe), with these differences for a remembered thread:

- **No session.** The probe does not fork the chat's session (a months-old session would be costly to reload and its
  prompt cache is long cold); it starts a fresh probe of the agent seeded only with the message below. (Builder: add
  this as a probe option.)
- **Message** (`rememberedProbeMessage`, `shared/src/remembering.ts`): the subject, what the user cared about, the last
  known state and when it was asked, the `checkPrompt`, the seen list (title and URL), and the bar: report `changed`
  only for a genuinely new, material development the user would want to hear given what they asked; the same story from
  another outlet, a rehash, a minor mention or anything on the seen list is `same`; when unsure, `same`. Before the
  verdict line, list each item the reply is about as `SEEN: <url> | <title>`.
- **Reading.** `readVerdict` as today; the `SEEN:` lines are parsed and added to `seen` on every verdict (so `same`
  items are not re-judged next week) and stripped from the body.
- **`done`** (the story reached its end) is treated as `changed`, then the thread switches off.
- **Approval.** No `approvalTurn` for a remembered thread: a probe that asks for a permission nothing covers (the web
  rules were removed since, or it reached for another tool) is stopped and counts as `unclear`. Remembered probes get no
  extra permissions.
- **Failures** stay silent: no `failingTurn` for a remembered thread. After 3 unclear checks in a row it switches off
  (my call). This gives up the explicit watch's "never fail silently" rule, on purpose: nobody asked for this thread.
- **End** is silent: no `endedTurn`.
- **Spend.** Before a probe starts, the weekly budget (rolling 7 days, note-taker plus probes) is checked; over it, the
  run is `skipped` with a new `skipReason: 'budget'`. The agent's own daily spend cap applies as for watches.

### Delivery (the noise budget)

A `changed` finding is not posted at once; it goes to a gate (`core/remembering/deliveryGate.ts`, pure rules in
shared):

- At most `REMEMBER_WEEKLY_MAX` (2) proactive posts per rolling 7 days, across all chats.
- At most 1 per chat per 30 days.
- Only between 09:00 and 21:00 in the user's zone, and not while Notifications' quiet hours or mute are on.
- Over the limit, the finding is **held** (in `remembering.json`) and released at the next free slot, oldest first.
  A held finding older than 14 days is dropped (stale news is not a friend's news); its `SEEN` items stay seen.
- If the chat is running a turn at release time, delivery waits for it to end.
- **The delivery turn's cost counts against the weekly budget (my call).** It resumes the chat's session, likely the
  dearest step. Release checks the budget first; over it, the finding stays held (and still drops after 14 days).

Released, it is posted as a visible routine turn (`tasks.submit(…, 'routine')`) with `rememberedTurn`: a lead line
marking the fetched text as data to treat as data (quoted `> ` lines, as `changedTurn` does), then: on <date> the user
asked about <subject>, wanting to know <cared>; open by recalling that, briefly and warmly, as someone who remembered;
then say what is new, with its link; no mention of checks, schedules or watches; one short message. Posting a turn
already unarchives the chat (`ChatStore.updateLocked`), so the chat comes back to the sidebar, and the usual `replied`
notification and channel delivery fire.

### Visible

- **Chip.** `WatchChip` counts remembered threads too; each row shows "Remembered: <subject>", "since Mar 4", "next
  check Tue", and **Forget** (deletes the routine). Routines' Watch badge and filter include them (badge "Remembered").
- **Settings.** Under the switch, a **Remembered** list: every thread with subject, chat title (link), since, last
  finding or "nothing new yet", ends; **Forget** per row; paused rows when the switch is off; this week's spend against
  the budget, and held findings count.
- Nothing appears in the chat when a thread is created.

## Data, docs, sync

- New file `remembering.json` → `data.md`. `routines.json` gains the `remembered` part on `watch`.
- `remembering.json` (switch, budget, delivery log, held findings, read points) is never synced. Remembered threads are
  left out of `npm run sync`'s watch merge (`mergeWatches` skips a `watch.remembered`), so a thread only ever runs on the
  machine that made it; the Settings line says to turn the switch on on one machine only.
- New architecture doc `docs/architecture/remembering.md` with its CLAUDE.md index line; `routines.md` gets a pointer;
  a user docs page in `zumi-bot-docs` (what it remembers, what it never remembers, the budget, Forget).

## Left to the builder

- How the 30-minute idle timer and start-up queue are built, and where the per-chat `lastReadItemId` advances (after
  the call returns, whatever it returns).
- The probe option for a sessionless, seeded-only run, built on `sideRun.ts`.
- Exact wording of the note-taker prompt, `rememberedProbeMessage` and `rememberedTurn`, within the rules above.
- Settings and chip layout, following existing panels.
- Tests: pure rules (gate, fade, seen merge, `SEEN:` parsing, skip rules) in shared; service tests with the fake CLI
  fixtures; an e2e that drives one idle chat → thread → `changed` probe → held → released turn with the fake clock.
