# Reminders — ZumiBot pings you to check something at a set time

## Intent

"Remind me tomorrow at 9 to check the CI on this PR." At 09:00 the user gets a notification on every device and paired
channel, and the reminder stays in front of them until they mark it done or snooze it. Unlike `/later`, nothing is sent to
an agent: a reminder costs no turn and no tokens.

Modelled on Slack's reminders: *Remind me about this* on a message (20 min, 1 h, 3 h, tomorrow, next week, custom),
`/remind me to X at Y`, a Slackbot message at the time with **Mark complete / Snooze / Open**, and the *Later* list where
an overdue reminder stays until it is handled.

## Goals

- A reminder can be set from everywhere the user works:
  - the composer (`/remind <when> <text>`), in any chat, room, the new-chat screen and the island;
  - a chat message's menu (**Remind me about this**);
  - a to-do card (bell button);
  - a Telegram or Slack channel (`/remind`, `!remind` on Slack);
  - an agent, when the user asks it in words ("remind me tomorrow to check this").
- Quick picks everywhere a menu fits: In 20 min · In 1 hour · In 3 hours · Tomorrow 9:00 · Next Monday 9:00 · Custom…
- It reaches the user everywhere: push (browser or installed app), the desktop shell, and each paired Telegram or Slack chat.
- A reminder that has fired stays visible (Inbox › Waiting, the rail badge, the card's bell turning red) until it is
  **Done** or **Snoozed**.
- It survives a restart. A reminder missed while the server was down fires as soon as the server is back, marked late.
- Never fires twice on the same server, and is never lost.

## Non-goals

- Repeating reminders (routines do that).
- Reminding other people. There is one user.
- Snooze buttons inside the push notification. The rule today is that a notification never answers anything, and support
  for notification actions differs across browsers. Snooze lives in the Inbox, on the card, and on the channel message.
  Kept for a later version.
- Natural-language dates beyond the `/later` grammar plus the few forms added below.

## Anti-goals

- A reminder that silently never fires.
- A time read in the server's time zone when the user lives in another one (a VPS often does).
- Reminder text leaking a vault value into a notification, log or channel.

## Approaches

1. **A reminder store of its own, armed by one service (picked).** `reminders.json`, and a `ReminderService` with one timer
   for the next due reminder (the routine scheduler's pattern). A reminder optionally points at a target (a card, a chat or
   a chat message), so "works everywhere" needs no hidden cards. It delivers through `NotifyService` as a new `reminder`
   kind.
2. **A field on to-do cards only.** Small, but free-text and message reminders would need hidden cards that leak into the
   board, its caps and the agents' `list`.
3. **A hidden one-off routine.** It drags in runs, policies and the Routines list. It also starts an agent turn, which is
   exactly what a reminder must not do.

## Design

### Model (`shared/src/reminders.ts`, pure)

```ts
type ReminderTarget =
  | { kind: 'none' }
  | { kind: 'card'; id: string }
  | { kind: 'chat'; chatId: string; itemId?: string }   // itemId: a message in that chat

interface Reminder {
  id: string
  text: string                 // ≤ 300 chars, vault-scrubbed when an agent writes it
  at: number                   // epoch ms, next time it fires
  target: ReminderTarget
  setBy: 'user' | string       // agent handle when set through the tool
  via: 'composer' | 'message' | 'card' | 'channel' | 'agent' | 'inbox'
  createdAt: number
  firedAt: number | null       // set before delivery; cleared by snooze
  late: boolean                // fired after the server was down past `at`
  snoozes: number
  done: { at: number; how: 'done' | 'cancelled' | 'target-closed' } | null
  updatedAt: number
}
```

- File: `<data>/reminders.json`, `{v, rev, items}`, 0600, written on one queue. Done items are kept as tombstones for 30
  days (sync never deletes, as with to-dos), then pruned.
- Caps: 300 characters of text, 200 open reminders, at most 365 days ahead (`REMINDER_MAX_MS`). That is longer than
  `/later`'s 30 days: a reminder can be for next month.
- Pure helpers: `parseRemind(rest, now, tz)`, `dueReminders(items, now)`, `snoozeAt(preset, now, tz)`,
  `reminderLabel(r, now, tz)` ("today at 09:00", "overdue since 09:00").

### Time

- `parseRemind` reuses `parseLater`'s grammar and adds:
  - an optional leading `me` / `me to` (`/remind me to call Ali at 5pm`, where the time may also come last);
  - `next week` (next Monday 09:00);
  - `<mon> <day>` dates (`dec 24 9am`).
- The max is `REMINDER_MAX_MS`, not `LATER_MAX_MS`. `parseLater` gets an option for the max rather than a fork.
- **The user's time zone.** `/remind` from a browser carries `Intl`'s zone, as `/later` does. Channels and agents have no
  browser, so they read the zone every page already reports on connect (`app:setTimeZone`, stored as `settings.timeZone`,
  the one spend caps use as `capsTimeZone`). The server's own zone is the fallback until a page has loaded once.
- Snooze presets: 20 min, 1 h, 3 h, Tomorrow 09:00, Next Monday 09:00, Custom (the same parser).

### Firing (`core/reminders/reminderService.ts`)

- One timer for the soonest open reminder. Every change re-arms it, as the routine scheduler does (`TICK_MAX_MS` ticks, so
  a sleeping laptop catches up).
- At `at`, under the store queue:
  1. set `firedAt = now` (and `late` if more than 2 min past `at`);
  2. write the file;
  3. then deliver.
  A crash after the write leaves a fired reminder visible in the Inbox but not notified. That is acceptable: shown, never
  sent twice. A crash before the write fires it again at the next start.
- `recover()` at start fires every reminder that is already due, then arms the next one. `stop()` disarms at shutdown.
- **Target closed.** A card ticked done or removed, or a chat deleted, marks its open reminders
  `done: {how: 'target-closed'}`. Archiving a chat does not. Hooks: the `TodoService` change path and the chat delete path.

### Delivery (`NotifyService.reminder(r)`)

- New payload kind `reminder`, tag `reminder:<id>`. It is never held by presence (it is not tied to a chat being watched,
  like `shift`) and it counts against the per-device rate cap.
- Title: "⏰ Reminder" (or "⏰ Reminder (late)"). Body: the reminder's text, cut at 140 characters. **This is a deliberate
  exception to "title only":** the text is the user's own note, or one an agent wrote and the vault scrub already cleaned,
  and a reminder with no text is useless. The payload never carries chat item text, even for a message target.
- A click opens the target (the card on the board, the chat scrolled to the message, the chat), or `/inbox` for
  `none`. Service worker `clickUrl` and desktop `desktopNotice` both learn the kind.
- **Device toggle** `reminders`, default on. A device record saved before this change reads it as on (`withReminders`, as
  `withNightShift`). `notify:setPrefs` takes the extra boolean.
- **Channels.** Toggle `reminders`, **default on** (the user asked for everywhere; other channel toggles stay off by
  default). The message is `⏰ <text>` with buttons **Done · 20 min · 1 hour · Tomorrow · Open**. A press goes through the
  existing `ButtonPress` path (`reminders:done` / `reminders:snooze`), then `clearButtons` and replies "Snoozed until
  tomorrow 09:00". The buttons' `callback_data` is `r:<id>:<action>`, which fits Telegram's 64 bytes.
- **Desktop shells.** `checkDesktopNotification` takes its kinds from `NOTIFY_KINDS`, so an installed shell older than
  this change drops a reminder. Settings › Notifications says to update, as for Night Shift.

### Where reminders show

- **Inbox › Waiting.** Each fired, open reminder is one entry (`reminder:<id>`, `since` = `firedAt`) with **Done**,
  **Snooze ▾** (the presets) and **Open**. It counts in the rail's Inbox badge.
- **Inbox › Reminders** (a new chip beside Waiting and Messages). The upcoming list, soonest first, each with time, text,
  target link, **Edit** (time and text), **Cancel**, and a **New reminder** box at the top that takes the same
  `<when> <text>` line.
- **To-do card.** A bell chip with the time ("⏰ Tomorrow 09:00"). It turns red once fired. Opening the chip gives the
  presets, Done and Cancel. Several reminders on one card show the soonest.
- **Chat message.** A small ⏰ chip under a message that has an open reminder. Hovering shows the time, and a click opens
  the reminder's Inbox row.
- **Command palette.** "New reminder…" and "Show reminders".

### Entry points

| Where | How | Target | Text |
|---|---|---|---|
| Composer | `/remind <when> <text>`, a built-in like `/later` (reserved name; composer preview "Reminds you tomorrow at 09:00") | current chat, or `none` on the new-chat screen | the rest of the line |
| Message menu | **Remind me about this** → presets | `chat` + `itemId` | first line of the message, editable in Custom |
| Card | bell → presets | `card` | the card's title |
| Inbox | **New reminder** box | `none` | typed |
| Channel | `/remind <when> <text>` (`!remind` on Slack), `/reminders` lists open ones with Done/Cancel buttons | the channel's current chat if any, else `none` | the rest of the line |
| Agent | tool `remind {text, when, cardId?}` | `card` if `cardId`, else the calling chat | as given, scrubbed |

- `/remind` never reaches an agent. It is routed like `/later` (`routeSend` → `{kind: 'remind'}`) and costs nothing. That
  is the free, instant path, and the reason both the command and the agent tool exist.
- **The agent tool lives in the `zumibot_todos` MCP server**, so no new `--mcp-config` is needed. It changes the tool
  definitions once (one prompt-cache miss per session after the update, then stable). `TODO_SYSTEM` gets one line: use
  `remind` only when the user asks to be reminded; `when` uses the `/remind` time words; the answer states the time read.
  The server parses `when` in `settings.timeZone` and answers the parse error to the agent, so the agent can retry. The
  call shows a `reminder` touch on the turn's last item ("⏰ Reminder set for tomorrow 09:00") instead of a tool row, like
  the to-do touches. It is auto-allowed like the other `mcp__zumibot_todos__*` tools.

### RPC

- `reminders:list()` → open reminders plus tombstones from the last 24 h
- `reminders:add({text, when, target, timeZone, via})` → `Reminder` or a parse error
- `reminders:edit(id, {text?, when?, timeZone})`
- `reminders:snooze(id, preset | when, timeZone)` → sets `at`, clears `firedAt`, `snoozes += 1`
- `reminders:done(id)`
- `reminders:cancel(id)`
- Push event `reminders:changed {rev}` to every tab; clients refetch on every event, as with `todos:changed`.

A new area: `rpc/handlers/remindersHandlers.ts`, `wiring/reminders.ts` (one `wireReminders(ctx, needs)` call in
`startServer`), `docs/architecture/reminders.md`, an index line in `CLAUDE.md`, and the pointer `core/reminders/CLAUDE.md`.

### Sync

`reminders.json` syncs like `todos.json`: newer `updatedAt` wins per item, and tombstones keep a done reminder done. The
risk is that both servers fire the same reminder if both run with a copy where it is due and unfired. `npm run sync`
refuses while the app runs locally, so this needs the PC to start on a copy synced before the VPS fired it. A second
notification is a nuisance, not harm. **Decided: accepted.** There is no `home` server; whichever server runs fires it.

## Errors and edge cases

- A bad time in the composer shows the parse error as the box's notice (as `/later` does). In a channel, the bot answers
  the error. An agent gets the error back.
- `/remind` with attachments is refused (`REMIND_FILES`).
- A reminder whose target was deleted fires anyway if it is still open (deletion closes it first, so this is only a race).
  Its Open falls back to `/inbox`.
- Snoozing a reminder that is not yet fired just moves it.
- Done on a channel button for a reminder already done answers "Already done".
- Reaching the 200 open cap is refused with a message naming the cap.
- Every text an agent writes is vault-scrubbed (`scrubbedTodos` path) before it is stored. Logs name reminder ids only,
  never text.

## Testing

- `shared`: `parseRemind` (all `/later` forms plus `me to`, `next week`, `dec 24 9am`, the 365-day cap, DST through
  `zonedToUtc`), `snoozeAt` presets, `dueReminders`, `reminderLabel`.
- `backend`:
  - `ReminderService` with a fake clock: fires once; `firedAt` is written before delivery; `recover` fires missed ones as
    late; a re-arm after add, snooze and cancel; target-closed on a card ticked done or removed, and on a chat deleted;
    the cap; the corrupt file set aside as `.bak-<time>`.
  - `NotifyService` reminder delivery: not held by presence; the device toggle; the channel toggle default on; the rate
    cap.
  - Channel `/remind` and the button presses (fake adapter).
  - The `remind` tool through `todoIpc` (parse error answered; scrubbed text; the touch).
- `frontend` (pure modules): the composer's `remindPreview`, the Inbox `waitingEntries` with reminders, the board bell
  state.
- `e2e`: set `/remind in 1m` with `ZUMIBOT_TEST_WAIT_SCALE`, see the push and Inbox entry, snooze, then Done.

## Phases

1. Model, parser, store, `ReminderService`, the `reminder` notify kind (devices, and channels as plain text with no
   buttons yet), the `/remind` composer command, Inbox › Waiting and Reminders, the rail badge, docs.
2. The card bell, the message menu **Remind me about this**, the message chip, the command palette.
3. Channels: buttons on the `reminder` message, `/remind` and `/reminders`.
4. The agent tool `remind` in `zumibot_todos`, the `TODO_SYSTEM` line, the touch.
