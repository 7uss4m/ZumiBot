# Mute a chat, quiet hours, and quiet Night Shift chats

## Why

Notifications (`2026-10-31-notifications-design.md`) listed "quiet hours, do-not-disturb schedules, per-chat mute" as
non-goals. Night Shift makes that untenable: a shift runs several card chats overnight, and each one's `replied`,
`error` and `waiting` pushes to the user's phone at 3am, while the shift already promises one morning report. Outside
Night Shift, some chats (a chatty routine, a long room) are noise the user wants silenced without turning a kind off
everywhere.

## Goals

1. **Mute a chat or room (user):** a muted chat sends no push, desktop notification or channel message, ever, until
   unmuted.
2. **Quiet hours (user):** a nightly window in which nothing is sent. At its end, **one summary** of what is still
   unhandled (user picked "hold + summary"), built from current state, not from a queue (user picked approach B).
3. **Night Shift chats stay quiet (user):** a chat a shift started sends nothing from its start until that shift's report
   is filed. The report is the one thing the user gets.

## Non-goals

- A "snooze for 1 hour" / quiet-now switch. Schedule only.
- Per-device schedules. One schedule; each device only chooses whether it follows it.
- A list of everything that happened overnight (approach C, an Inbox entry). The summary is counts and one click target.
- Muting the in-app signals: unread dots, the tab-title count, the waiting chime still work for muted and quiet chats.
- Answering from the summary.

## Anti-goals

- A summary that wakes the user for things already handled on another device or by the agent.
- A summary lost because the server restarted overnight (deploys and syncs happen at night).
- A muted or shift chat leaking into the summary.
- Quiet hours silencing what the user set for that time: **reminders** and a workflow **Notify** step still go out.
- Any change to what a payload carries: the summary holds counts and one chat title, never prompt or reply text.

## Approaches (picked: B)

- **A. In-memory queue per device**, flushed at the window's end. Small, but a restart overnight loses the summary.
- **B. Block during the window, summarise from state at its end (picked).** Nothing is queued. At the end the server
  reads what is still open: chats with pending approvals or card questions, and chats whose `replyAt` falls inside the
  window and are still unread. Restart-safe (only "last summary sent" is stored), drops handled items by construction.
- **C. B plus an Inbox entry** listing each chat. Overlaps the shift report and the unread dots; the original spec
  rejected a notification inbox.

## Design

### Mute

- `ChatMeta.muted?: true` on the chat or the room's chat (absent = not muted). Server-wide: it is about the chat, not a
  device.
- RPC `chats:setMuted(chatId, muted: boolean)` (new `ZumiBotApi` method, chats handler, `net/api.ts` mapping), pushed as
  a meta change.
- `NotifyService` drops every chat-bound event (`waiting`, `replied`, `error`, `routine-failed` with a chat,
  `spend-cap` with a chat) for a muted chat, for devices and channel targets alike, before presence holds it. It does
  not touch `pending`/`asking` counting, so unmuting later behaves normally and a `waiting` that is still open after an
  unmute is not re-sent (it fired already, silently).
- A routine that opens a new chat each run: mute is on the chat, so it applies to that run's chat only. Muting a
  routine itself is out of scope (see Left to the builder).
- UI: chat row menu and room menu get **Mute notifications** / **Unmute notifications**; a muted row shows a small
  bell-off mark beside the title. A reminder targeting a muted chat still fires (rule above).

### Quiet hours

- Server-wide settings in a new data file `quiet-hours.json`:
  `{ enabled: boolean, start: "23:00", end: "07:00", days: number[] /* 0–6, the weekday the window starts on */, updatedAt: number }`.
  **Synced (user's choice):** `npm run sync` copies it newest-wins (`NEWEST_WINS` in `deploy/sync.mjs`), so the
  schedule is set once for every server. The "last summary sent" mark lives apart in `quiet-summary.json`
  (`{ lastSummaryAt }`), which never syncs: each server sends its own summary to its own devices, and one machine's
  mark never suppresses another's. A phone subscribed on two servers gets two summaries, as it gets two of anything today.
  `end <= start` crosses midnight. **No stored zone:** the zone is `capsTimeZone` (`AppSettings.timeZone`, else the
  server's), the one Night Shift and spend caps use, so the two windows can be compared. Window math: refactor Night
  Shift's `currentWindow`/`nextWindowStart` to take a plain `{start, end, days}` window (Night Shift passes `nights` as
  `days`), shared by both, not copied.
- Per device: a new boolean `quietHours` on the device record (default **on**; an old record reads it as on, the same
  `withToggleDefaults` pattern). It is a setting, not a notify kind toggle; `notify:setPrefs` grows to carry it.
- Per channel (Telegram, Slack): same `quietHours` switch in `channels.json`, default on.
- **During the window**, for a device or target that follows quiet hours, `waiting`, `replied`, `error`,
  `routine-failed`, workflow waiting/failed, `spend-cap` and `shift` are not sent. Presence holds are dropped too (a
  held event released mid-window is not sent). `reminder`, `workflow` (Notify step) and `test` pass.
- **At the window's end** (one timer: next window end; also checked on start-up so a restart past the end still sends
  the summary once, guarded by `quiet-summary.json`'s `lastSummaryAt >= windowEnd`), build one summary per device/target that follows quiet
  hours:
  - `waiting`: chats with `pending > 0` or in `asking` now (the service's own state), not muted, not in a running shift.
    After a restart `asking` is empty, so the builder also reads to-do cards whose task chat has open card questions
    (a dependency on the todos service, injected as a dep). Pending tool approvals do not survive a restart (the CLI
    died with it), so none are lost there.
  - `replied`: chats with `replyAt` in `[windowStart, windowEnd)` and `isUnread`, not muted, not shift chats, not
    already counted as waiting, and **following the live path's rules** where meta can tell: skip chats with
    `workflow`, `asked`, and routine chats whose last turn errored (reported as `routine-failed`). Council member turns
    land on the room, which the live path notifies once per round, so a council room counts once. No new marker.
  - `shift`: a Night Shift report filed inside the window and still new (`isNewReportEntry`, the Inbox's own read state).
  - **Channels with `shiftReport`** (Telegram, Slack) get the **full report** (head, lines, buttons) at the window's
    end, built live then, instead of the count line; the rest of their summary is the counts. Devices get the line.
  - Each count is kept only where that device's own toggle for the kind is on (`waiting`, `replied`, `nightShift`).
  - All zero: send nothing.
  - Text: title **While you were away** (or "quiet"; builder's wording call, matched to the UI's voice), body joined
    like `shiftHeadline`: "2 waiting · 3 replies · Night Shift report ready". Payload kind `quiet`, tag
    `quiet:<windowEnd>`, `chatId` = the click target chat, or `message` = the shift id when the target is the report
    (`buildPayload` keeps `message` for `quiet` too; `isPayload`, the service worker's `clickUrl` and the app's
    `desktopNotice` learn the `quiet` kind and route it like `shift` when `message` is set, else like a chat).
  - Click target, in order: the oldest waiting chat; else the shift report (`/inbox/<id>`); else the newest unread
    reply chat. Only that one chat's title may appear, as the notification's existing title-only rule allows.
- Rate cap applies to the summary as to any non-`waiting` kind.
- `NOTIFY_KINDS` gains `quiet`; an older desktop shell drops it (same note as `shift` and `reminder`: needs the update).

### Night Shift chats

- `NotifyServiceDeps.inShift?(chatId): boolean`, answered by `NightShift` from **every** unfiled shift's `chatsOf`
  (`unfiled()` can return several), plus the ids it records at send time, so a chat is covered from its first turn. A
  daytime **Start now** shift is covered too: its report is still the one thing. Wired in
  `wiring/nightShift.ts` / `wiring/notify.ts`.
- While true, every chat-bound event for that chat is dropped, for devices and channels, regardless of quiet hours.
  The shift's own `spend-cap` notice (a shift cap) is **not** chat-bound and still goes out (going on is the user's
  call), subject to quiet hours like any `spend-cap`.
- Once the report is filed, the chat notifies normally again; nothing is replayed.

### Settings and docs

- **Settings › Notifications** gets a **Quiet hours** section (switch, start, end, nights; same controls as Night
  Shift's window) and, per device row, **Follows quiet hours**. The channel settings get the same switch.
- When Night Shift is enabled and quiet hours are off or do not cover the shift window, the Night Shift panel shows one
  line: "Shift chats stay quiet; other chats may still notify overnight. Set quiet hours →".
- Update: `docs/architecture/notifications.md` (mute, quiet hours, `quiet` kind, shift silence), `night-shift.md`
  (chats silent until report), `data.md` (`quiet-hours.json`, `quiet-summary.json`, `muted`), `deploy-and-sync.md` (the synced file), `channels.md` (switch), the user docs page
  for notifications in `zumi-bot-docs/`, and strike the non-goal line in the 2026-10-31 spec with a pointer here.

### Tests

- Pure: window membership across midnight, days and time zones (reuse Night Shift's cases); summary building from a
  given state (counts, toggles, muted/shift exclusion, click-target order, all-zero sends nothing).
- `NotifyService`: muted chat sends nothing to devices or targets; shift chat sends nothing until filed then sends;
  quiet window blocks the listed kinds and passes `reminder`/`workflow`/`test`; held events released mid-window are
  dropped; summary sent once at the end and once after a restart past the end, never twice.
- Store: old device record and old `channels.json` read `quietHours` as on; `quiet-hours.json` missing or damaged
  reads as disabled; sync's file list includes `quiet-hours.json` and excludes `quiet-summary.json`.

## Calls made (not asked)

- One schedule, synced across servers (user's choice); per-device "follows" switch default on; channels follow too.
- Mute is server-wide on the chat; in-app signals unaffected.
- Reminders and Notify-step messages break through quiet hours.
- Shift silence starts at the shift's first send and ends at report filing; shift cap notices still go out.
- A shift report filed inside quiet hours is folded into the summary, not pushed at 4am; channels get the full report
  at the window's end.
- Zone is `capsTimeZone`, shared with Night Shift and caps.
- After a restart, waiting card questions are rebuilt from to-do cards; the replied count follows the live rules via
  chat meta, no new stored marker.

## Left to the builder

- Summary title wording.
- Whether "replies" splits out errors (needs the last item's kind per chat; do it only if cheap).
- Where the shared window helper lives (`shared/src/schedule.ts` or similar).
- Whether routine-level mute is worth a follow-up.
