# Reminders — Phase 3 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A reminder that fires reaches the paired Telegram or Slack chat as `⏰ <text>` with **Done · 20 min · 1 hour ·
Tomorrow** buttons (and an **Open** link on a VPS). A press acts, clears the buttons and says what happened. `/remind`
(`!remind` on Slack) sets a reminder from the channel, and `/reminders` (`!reminders`) lists the open ones with **Done** and
**Cancel** buttons.

**Architecture:**
- Phase 1 sends a fired reminder to a channel as plain text through `NotifyTarget.send`. Phase 3 gives `NotifyTarget` an
  optional `reminder(r)` (as `shiftReport` is), so a channel can send the whole reminder with buttons. A target without it
  keeps the plain text.
- All reminder logic on a channel lives in a new `core/channels/reminders.ts` (`ChannelReminders`, built like `ChannelShift`:
  deps in, no platform code). `ChannelService` only routes to it: a press, two new commands, and the notify target.
- **Buttons carry `r:<id>:<act>`, not a `ButtonTokens` token.** `ButtonTokens` is in memory with a 24 h life, and a reminder
  message is pressed days later or after a restart. `onPress` reads an `r:` token before it asks `ButtonTokens`. The
  paired-user gate (`ours`) is already above that line, so a stranger's press changes nothing.
- A press calls the `ReminderService` the RPC handler uses (`done`, `cancel`, `snooze`); a command calls `add` with
  `via: 'channel'`. Nothing reaches an agent.

**Tech Stack:** TypeScript, Node 22, vitest (node environment), the fake Telegram and Slack servers in `backend/tests/fixtures/`.

**Spec:** `docs/superpowers/specs/2026-12-03-reminders-design.md` (Phase 3: the Channels bullet, the Channel row of the
"Where" table, the time-zone paragraph, "Errors and edge cases"). Earlier plans: `docs/superpowers/plans/2026-12-03-reminders-phase-1.md`
and `-phase-2.md`. Area docs: `docs/architecture/reminders.md`, `docs/architecture/channels.md`.

## Global Constraints

- **Never commit.** The user commits by hand. Every task ends with a check, not a commit.
- Facts checked in the code, which the tasks rely on:
  - A reminder id is `randomUUID()` (36 chars). `r:` + 36 + `:` + the longest act (`tomorrow`, 8) is **47 bytes**; Telegram's
    `callback_data` limit is 64. Slack's button `value` takes 2000 characters.
  - Adapters pass `Button.token` through untouched (`callback_data` on Telegram, `value` on Slack), so an `r:` string needs
    no adapter change. `Button` has no URL form, so **Open is a link line in the message text**, as every other channel link
    is (`shiftHeadText`'s `d.link`, `chatUrl`). A link needs a public address: `chatUrl` returns null unless
    `config.mode === 'vps' && config.origin`. With none, the Open line is left out; nothing is invented.
  - Slack has its own `/remind` command, which its composer swallows. `!remind` is the only form that reaches the bot there;
    the docs say so.
  - `ReminderService` has no single-reminder read, and `REMINDER_GONE` covers both "done" and "missing". Task 1 adds `get`.
- Act table, exact (one source, `shared/src/channelReminders.ts`):
  - fired message: `done` "Done", `20m` "20 min", `1h` "1 hour", `tomorrow` "Tomorrow" (one row);
  - list row: `done` "Done", `cancel` "Cancel" (one row).
  `3h` and `next-week` are never encoded and an `r:` token naming them is refused (`parseReminderToken` returns null).
- Replies, exact strings (`REMINDER_REPLY` and helpers):
  - `Done`; `Cancelled`; `Snoozed until <dayAt>` (e.g. `Snoozed until tomorrow at 09:00`);
  - `Already done` (done or closed with its target); `Already cancelled`; `That reminder is gone` (pruned or never existed);
  - `That did not work.` (any other failure; the buttons stay so the user can try again);
  - `/remind` success `Reminding you <dayAt>: <text>`; bare `/remind` `Say when, then what: <prefix>remind tomorrow 9am check the PR`;
  - `/reminders`: `No open reminders.`, head `You have N open reminder(s):` (with more than 10: `You have N open reminders, the next 10:`),
    tail `K more in the Inbox.` (+ `Open: <url>` on a VPS);
  - `/reminders` in a shared Slack channel: `Reminders are listed in your direct chat with the bot.`
- `dayAt` is `today at 09:00` / `tomorrow at 09:00` / `Dec 24 at 09:00`. It lives in `frontend/src/state/limitNotice.ts`
  today and moves to shared (Task 1); the frontend re-exports it, so no frontend import changes.
- Time zone: `settings.timeZone()` (the page-reported zone), else the server's zone
  (`Intl.DateTimeFormat().resolvedOptions().timeZone`). Resolved per command and per press, never cached.
- Target of a channel `/remind`: `{kind:'chat', chatId}` when the conversation has a current chat that still exists, else
  `{kind:'none'}`. No `itemId`.
- Text never goes into logs: ids only (`channels: reminder press failed for <id>`). Reminder text does go into channel
  messages, but every outbound string goes through `scrub` (vault values) and the dialect's `escape`.
- Only the paired user: `onPress` and `onMessage` already drop everyone else before these paths. A reminder press also
  requires `p.direct`.
- The fired message is **not** remembered with `remember`: a reply to it is an ordinary message to the current chat, never
  routed to the reminder's target chat.
- A channel message is never edited when the reminder is closed elsewhere (the web, the Inbox). A late press says
  `Already done`. This matches "Not done" in `channels.md`.
- `CLAUDE.md` is at its 16 KB limit: do not touch it.
- `npm run lint` is broken by `.claude/worktrees` configs (pre-existing). Run `npx eslint <changed src files>` instead.

## Review Focus

1. **A press days later or after a restart.** `r:` tokens are not in memory. A reminder pruned after 30 days answers
   `That reminder is gone`, not "no longer active". Pinned in Task 2 (`an r: press works on a fresh ChannelService`).
2. **A stranger, or the owner outside the direct chat, pressing an `r:` button.** Nothing is read or changed. Pinned in Task 1
   (`a press outside the direct chat is refused`) and Task 2 (`a stranger's r: press changes nothing`).
3. **Reminder text leaking a vault value** into the fired message, a list row, the confirmation or an error. Pinned in Task 1
   (`scrubs and escapes the text`) and Task 3 (`an add error is scrubbed`).
4. **Double tap.** The first press clears the buttons; a second reaches the service and gets `Already done`. No second snooze
   is counted on a done reminder. Pinned in Task 1 (`a second Done answers Already done`).
5. **Snooze on a reminder already snoozed in the Inbox** (open, unfired, in the future). The service just moves it; the reply
   names the new time. Pinned in Task 1 (`snoozing an unfired reminder moves it`).
6. **Telegram's 64-byte limit** for every act and a 36-char id; an id too long for it sends the text with no buttons.
   Pinned in Task 1 (`reminderToken stays within 64 bytes`).
7. **Redelivered `/remind`.** The command's update id is recorded first, so one reminder is made. Pinned in Task 3.
8. **A shared Slack thread.** `!remind` works there (the user typed it in public already); `!reminders` is refused so a list
   of private reminders never lands in a channel others read. Pinned in Task 3.
9. **A reminder that fires while the channel is unpaired, stopped or the bot runs on the other machine.** Nothing is sent
   (`toggles()` null); it is still in the Inbox. Pinned in Task 2.
10. **The 200-open cap and the 365-day cap** reach the channel as the service's own message. Pinned in Task 3.

---

### Task 1: Shared pieces, `ReminderService.get`, and `ChannelReminders` (the fired message and the press)

**Files:**
- Create: `zumi-bot-server/shared/src/dayAt.ts`. Move `dayAt` (with `DAY_MS` and `dayKey`) out of
  `frontend/src/state/limitNotice.ts` unchanged. In `limitNotice.ts` replace the definition with
  `export { dayAt } from '@zumibot/shared/dayAt'` and keep the file's own uses working (import it for them too).
- Modify: `zumi-bot-server/shared/src/reminders.ts`. Move `reminderWhen(r, now, timeZone)` here from
  `frontend/src/state/reminders.ts` (it imports `dayAt` from `./dayAt`); the frontend file does
  `export { reminderWhen } from '@zumibot/shared/reminders'`. Add
  `reminderPath(t: ReminderTarget): string` → `${CHAT_PREFIX}${encodeURIComponent(chatId)}` for a chat,
  `${TODOS}/${encodeURIComponent(id)}` for a card, `INBOX` for none (constants from `./appPaths`).
- Create: `zumi-bot-server/shared/src/channelReminders.ts` (pure):
  - `type ReminderAct = 'done' | 'cancel' | '20m' | '1h' | 'tomorrow'`;
  - `REMINDER_TOKEN_MAX = 64`;
  - `reminderToken(id: string, act: ReminderAct): string | null` → `r:<id>:<act>`, null when over 64 UTF-8 bytes or when `id`
    is not `[A-Za-z0-9-]{1,48}`;
  - `parseReminderToken(s: string): { id: string; act: ReminderAct } | null` (the same id rule, the five acts only);
  - `FIRED_ACTS: { label: string; act: ReminderAct }[]` and `LIST_ACTS` (the act table above);
  - `REMINDER_LIST_MAX = 10`;
  - `reminderFiredText(r: Reminder, link: string | null, d: Dialect): ChannelPart`: first line `⏰ <text>` (escaped);
    when `r.late`, a line `Late: ZumiBot was off when it came due.`; when `link` is a safe http(s) URL, a last line with
    the dialect's `d.link(link, 'Open')` (plain form `Open: <url>`);
  - `reminderLineText(r: Reminder, now: number, tz: string, d: Dialect): ChannelPart`: `d.bold(escape(reminderWhen(...)))`,
    newline, the escaped text (plain form: the two lines unmarked);
  - `snoozedLine(at, now, tz)`, `remindedLine(at, text, now, tz)`, `remindUsage(prefix)`, `REMINDER_REPLY` (the strings above).
- Modify: `zumi-bot-server/backend/src/core/reminders/reminderService.ts`. Add `get(id: string): Reminder | null`
  (`this.d.store.get(id)`; the store's `get` is already in the deps' `Pick`).
- Create: `zumi-bot-server/backend/src/core/channels/reminders.ts`:

```ts
export interface ChannelRemindersDep {            // what ReminderService offers, narrowed
  get(id: string): Reminder | null
  list(): Reminder[]
  add(o: { rest: string; timeZone: string; target: ReminderTarget; via: 'channel' }): Promise<Reminder>
  snooze(id: string, how: SnoozePreset, timeZone: string): Promise<Reminder>
  done(id: string): Promise<void>
  cancel(id: string): Promise<void>
}
export interface ChannelRemindersDeps {
  adapter(): ChannelAdapter | null                // null once closed
  dialect: Dialect
  prefix: string                                  // '/' or '!'
  reminders: ChannelRemindersDep
  timeZone(): Promise<string>
  appUrl(path: string): string | null             // null in Local mode
  scrub(text: string): string
  now(): number
  log(line: string): void
}
class ChannelReminders {
  send(conv: string, r: Reminder): Promise<boolean>          // the fired message; false with no adapter
  press(p: ButtonPress, t: { id: string; act: ReminderAct }): Promise<void>
  // Task 3 adds: add(conv, rest, target) and list(conv)
}
```

  - `send`: text from `reminderFiredText({...r, text: scrub(r.text)}, appUrl(reminderPath(r.target)), dialect)`; buttons
    one row of `FIRED_ACTS` built with `reminderToken`; a token that is null drops all buttons (text only). Sends to `conv`
    and does **not** `remember` the message.
  - `press` order: `ackPress(p)` (no text; Telegram wants it fast); refuse with `ackPress(p, 'That button is no longer active.')`
    instead when `!p.direct`; `r = reminders.get(id)`; null → clear buttons, send `That reminder is gone`; closed
    (`r.done !== null`) → clear buttons, send `Already cancelled` when `done.how === 'cancelled'` else `Already done`; open →
    run the act (`done`, `cancel`, `snooze(id, act, tz)`), then `clearButtons(p.conv, p.msg)` (when `p.msg`), then send the
    reply. The service throwing `REMINDER_GONE` (a race after `get`) reads as `Already done`, buttons cleared. Any other throw:
    log the id, send `That did not work.`, **keep** the buttons.
- Test: `shared/tests/channelReminders.test.ts`, `shared/tests/reminders.test.ts` (`reminderWhen`, `reminderPath`),
  `backend/tests/core/reminderService.test.ts` (`get`), a new `backend/tests/core/channels/channelReminders.test.ts` (a fake
  adapter and fake service, as `shiftReport.test.ts` does), and the existing `frontend/tests/limitNotice.test.ts` and
  `reminders.test.ts` untouched and still green.

**Interfaces:**
- Consumes: `ButtonPress`, `ChannelAdapter`, `Button` (`adapter.ts`), `Dialect` and `ChannelPart` (`channelText.ts`),
  `SnoozePreset`, `REMINDER_GONE`.
- Produces: `dayAt` and `reminderWhen` in shared, `reminderPath`, the `channelReminders.ts` helpers, `ReminderService.get`,
  `ChannelReminders` (`send`, `press`).

- [ ] **Step 1: Write the failing tests**
  - `reminderToken stays within 64 bytes for every act with a UUID id; null for an id over 48 chars or with a colon`
  - `parseReminderToken round-trips the five acts; null for r:x:3h, r:x:next-week, a missing act, an extra part and other text`
  - `reminderFiredText: ⏰ text; a late one adds the Late line; a link adds Open (Telegram <a>, Slack <url|Open>); no link, no Open; a javascript: link is dropped; <, & and * in the text are escaped`
  - `reminderLineText shows the when in bold and the text under it; a fired reminder reads Due since`
  - `reminderPath: chat, card and none; an id with a slash is encoded`
  - `reminderWhen (shared) gives the same strings the frontend tests pin` (move the two existing assertions' inputs; the frontend test file stays)
  - `ReminderService.get returns an open one, a done one, and null for an unknown id`
  - `ChannelReminders.send: one row Done, 20 min, 1 hour, Tomorrow with tokens r:<id>:done|20m|1h|tomorrow, text ⏰ …, and no remember call`
  - `send adds the Open link from appUrl for a chat, a card and no target, and none when appUrl returns null`
  - `send scrubs and escapes the text` (a vault value in the text never reaches the adapter)
  - `send with an id whose token does not fit sends the text and no buttons`; `send returns false with no adapter`
  - `press Done: service.done called, the buttons cleared, reply Done`; `press Cancel: reply Cancelled`
  - `press 20m: snooze(id, '20m', tz) called, reply Snoozed until today at HH:MM`; `press tomorrow in Asia/Tokyo at 23:30 local: reply Snoozed until tomorrow at 09:00`
  - `snoozing an unfired reminder moves it` (open, `firedAt` null: the service is called and the reply names the new time)
  - `a second Done answers Already done and does not call the service`
  - `a cancelled reminder answers Already cancelled; a target-closed one answers Already done; an unknown id answers That reminder is gone; buttons cleared in all three`
  - `a REMINDER_GONE thrown after get reads as Already done`
  - `any other failure answers That did not work., keeps the buttons and logs the id only` (the log never contains the text)
  - `a press outside the direct chat is refused and calls nothing`
- [ ] **Step 2: Run them and see them fail.**
  `npx vitest run --project shared --project backend -t "reminderToken|parseReminderToken|reminderFiredText|ChannelReminders|reminderPath|ReminderService.get"`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS (including the frontend `limitNotice` and `reminders` tests, which now read the
  moved functions through their re-exports).
- [ ] **Step 5: Check.** `npm run typecheck && npm run build:server`, and `npx eslint` on the changed src files. No commit (user rule).

---

### Task 2: The fired reminder reaches the channel with buttons, and `onPress` routes `r:` tokens

**Files:**
- Modify: `zumi-bot-server/backend/src/core/notify/notifyService.ts`:
  - `NotifyTarget` gets `reminder?(r: Reminder): Promise<boolean>` (the whole reminder with buttons, instead of the title-only
    notice; a target without it gets `send` as before);
  - `reminder(r)` passes a `deliver` to `toTargets`:
    `(t, payload) => (t.reminder ? t.reminder(r) : t.send(payload))`. The toggle, the rate cap and the not-held rule stay in
    `toTargets` as now.
- Modify: `zumi-bot-server/backend/src/core/channels/channelService.ts`:
  - `ChannelServiceDeps` gains `reminders: ChannelRemindersDep`, `timeZone(): Promise<string>` and
    `appUrl(path: string): string | null`;
  - the constructor builds `this.reminders = new ChannelReminders({ adapter: () => (this.closed ? null : this.adapter), dialect: this.dl, prefix: this.cmd, reminders: d.reminders, timeZone: d.timeZone, appUrl: d.appUrl, scrub: d.scrub, now: d.now, log: d.log })`;
  - `notifyTarget()` adds `reminder: (r) => this.sendReminder(r)`; `sendReminder` mirrors `sendShiftReport`: paired, adapter
    present and not closed, else false; the send runs on `this.queue` so it never overtakes a stream's lines;
  - `onPress`: right after the `ours` check and **before** `this.buttons.take`, `const rt = parseReminderToken(p.token); if (rt) return this.reminders.press(p, rt)`.
- Modify: `zumi-bot-server/backend/src/wiring/channels.ts` and `zumi-bot-server/backend/src/app.ts`:
  - `ChannelsNeeds` gains `reminders: Pick<ReminderService, 'get' | 'list' | 'add' | 'snooze' | 'done' | 'cancel'>`, and
    `settings` becomes `Pick<SettingsStore, 'get' | 'timeZone'>`;
  - `makeChannel` passes `reminders`,
    `timeZone: async () => (await settings.timeZone()) ?? Intl.DateTimeFormat().resolvedOptions().timeZone`, and
    `appUrl: (path) => (config.mode === 'vps' && config.origin ? `${config.origin}${path}` : null)`;
  - `app.ts` passes the `reminders` it wired at about line 291 into `wireChannels` (about line 825).
- Modify: `zumi-bot-server/frontend/src/components/ChannelsSettings.tsx` (line 13): the Reminders row's help reads
  `A reminder you set is due: its text goes to this chat, with Done and snooze buttons.`
- Test: `backend/tests/core/notifyService.test.ts`, `backend/tests/core/channels/channelsUnits.test.ts`,
  `backend/tests/channelsApp.test.ts`, `backend/tests/slackApp.test.ts`.

**Interfaces:**
- Consumes: Task 1's `ChannelReminders`, `parseReminderToken`.
- Produces: `NotifyTarget.reminder`, the channel's reminder notification with buttons, `r:` press routing.

- [ ] **Step 1: Write the failing tests**
  - `notifyService`: `a reminder goes to a channel target through its reminder() with the whole reminder, not send`;
    `a target without reminder() gets the plain notice as before`; `the channel reminders toggle off skips the target`;
    `the rate cap still applies to a channel reminder`
  - `channelsUnits` (the `setup` harness of the Night Shift block, with a fake `reminders` dep):
    - `notifyTarget().reminder sends nothing while unpaired, and returns false`;
    - `an r: press works on a fresh ChannelService with no tokens issued` (a second service over the same state, the press
      reaches the fake `done`);
    - `a stranger's r: press changes nothing and answers with an empty acknowledgement`;
    - `an r: press is read before the in-memory table: a token that is also a valid r: string never reaches ButtonTokens`
  - `channelsApp` (Telegram): after `paired()`, stop the server, seed `reminders.json` with
    `{v:1, rev:1, items:[{id:'<uuid>', text:'check CI', at: Date.now() - 600_000, target:{kind:'none'}, setBy:'user', via:'composer', createdAt, firedAt:null, late:false, snoozes:0, done:null, updatedAt}]}`,
    boot again (as `neither replays nor drops an update across a restart` does) and wait for the message:
    `a due reminder reaches the paired chat as ⏰ text with Late, and four buttons with r:<uuid>:<act> data under 64 bytes`;
    then `Tomorrow snoozes it: the buttons are cleared, the reply is Snoozed until tomorrow at 09:00 and reminders:list has the new at`;
    and `Done on a second reminder closes it (reminders:list marks it done) and a second press on the same message answers Already done`
  - `channelsApp`: `with the channel reminders toggle off nothing is sent`; `Local mode: no Open line` (the harness is local mode)
  - `slackApp`: the same fired-message case with `sl.press(user, channel, ts, 'r:<uuid>:20m')`; `the reminder in a DM carries
    Block Kit buttons whose value is r:<uuid>:done`
- [ ] **Step 2: Run them and see them fail.**
  `npx vitest run --project backend -t "reminder"`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Check.** `npm run typecheck && npm run build:server`, and `npx eslint` on the changed src files. No commit (user rule).

---

### Task 3: `/remind` and `/reminders` in channels

**Files:**
- Modify: `zumi-bot-server/shared/src/channels.ts`:
  - `ChannelCommand` gains `{ kind: 'remind'; rest: string }` and `{ kind: 'reminders' }`;
  - `parseChannelCommand`: `case 'remind'` → `{ kind: 'remind', rest: arg }` (arg trimmed, may span lines), `case 'reminders'`
    → `{ kind: 'reminders' }` (any argument ignored). Slack's `!remind` and a `/remind` that does arrive both parse;
  - `CHANNEL_COMMANDS` gains `{ name: 'remind', about: 'Remind me: /remind tomorrow 9am check the PR' }` and
    `{ name: 'reminders', about: 'Open reminders, with Done and Cancel' }`, placed before `help`. The help text swaps `/` for
    the platform's prefix already, and Telegram's `setMyCommands` takes the list as is.
- Modify: `zumi-bot-server/backend/src/core/channels/reminders.ts`: add
  - `add(conv: string, rest: string, target: ReminderTarget): Promise<void>`:
    - empty `rest` → send `remindUsage(prefix)`;
    - else `reminders.add({ rest, timeZone: await timeZone(), target, via: 'channel' })`; success → send
      `remindedLine(r.at, r.text, now, tz)` (text scrubbed and escaped); a throw → send the scrubbed message cut to 500
      (the parse errors, the 200-open cap and the 365-day cap are the service's own sentences), log nothing but "channels: /remind refused";
  - `list(conv: string): Promise<void>`: `reminders.list().filter(isOpen)` soonest first (the service already sorts, ties by
    `createdAt`). None → `No open reminders.` Else the head, then up to `REMINDER_LIST_MAX` rows, one message each
    (`reminderLineText`) with one row of `LIST_ACTS` buttons, then the `K more in the Inbox.` tail (with `Open: <url>` from
    `appUrl(INBOX)` when set). Rows are sent in one queued run so they stay together; a row that fails to send is logged by id
    and does not stop the next (as `ChannelShift.send` does).
- Modify: `zumi-bot-server/backend/src/core/channels/channelService.ts#onCommand`:
  - `case 'remind'`: target from `currentChat()` (`{kind:'chat', chatId: c.id}` or `{kind:'none'}`), then `this.reminders.add`;
  - `case 'reminders'`: when `adapter.isShared(conv)` → `Reminders are listed in your direct chat with the bot.`, else
    `this.reminders.list(conv)` on `this.queue`;
  - files or a voice note attached to the command message are ignored, as for every other command (a command returns before
    attachments are read).
- Test: `shared/tests/channels.test.ts`, `backend/tests/core/channels/channelReminders.test.ts`,
  `backend/tests/channelsApp.test.ts`, `backend/tests/slackApp.test.ts`.

**Interfaces:**
- Consumes: Task 1's `ChannelReminders` and helpers, Task 2's deps.
- Produces: the two commands on both platforms, `ChannelReminders.add` and `.list`.

- [ ] **Step 1: Write the failing tests**
  - `shared`: `parseChannelCommand reads /remind and /reminders with their rest; !remind on Slack; /remind@my_bot in a group form; a multi-line rest is kept; /reminders with an argument ignores it`;
    `CHANNEL_COMMANDS lists remind and reminders and every entry's about is at most 256 characters` (Telegram's description limit)
  - `channelReminders` (fake adapter and service):
    - `add: bare remind answers the usage line with the platform's prefix (/ and !)`
    - `add: success answers Reminding you tomorrow at 09:00: check CI and calls add with via channel and the resolved zone`
    - `add: an error from the service is answered scrubbed and cut to 500`
    - `add: the target is passed through unchanged`
    - `list: none answers No open reminders.`
    - `list: soonest first, a fired one reads Due since, each row has Done and Cancel with r:<id>:done and r:<id>:cancel`
    - `list: 14 open send the head, 10 rows and 4 more in the Inbox., with the link only when appUrl gives one`
    - `list: a done reminder is not listed`
    - `list: a row that fails to send is logged by id and the next still goes`
  - `channelsApp` (Telegram, real server):
    - `/remind in 20m check CI answers Reminding you today at HH:MM: check CI; reminders:list holds one with via channel and target none (no current chat)`
    - `with a current chat (/new tester first) the target is that chat, and no turn runs: the chat's items are unchanged and the fake claude was not called`
    - `/remind with no time answers the error text and stores nothing`
    - `a redelivered /remind (the same update id) makes one reminder`
    - `a stranger's /remind and /reminders get no answer and store nothing`
    - `the time zone is settings.timeZone: after app:setTimeZone('Asia/Tokyo'), /remind tomorrow 9am x stores 09:00 JST; with none set it falls back to the server's zone`
    - `/reminders lists two reminders soonest first with Done and Cancel; pressing Cancel on one answers Cancelled, clears that row, and reminders:list shows it cancelled; Done on the other closes it`
    - `the 200-open cap: the 201st /remind answers the service's cap message` (seed 200 open in `reminders.json` before boot)
  - `slackApp`: `!remind in 1h x in a DM answers the confirmation and stores it; /remind that does arrive works too`;
    `!reminders in a DM sends rows with Block Kit buttons`; `in a shared channel thread: !remind works (target is the thread's chat) and !reminders is refused with the direct-chat sentence`;
    `!help lists !remind and !reminders`
- [ ] **Step 2: Run them and see them fail.**
  `npx vitest run --project shared --project backend -t "remind"`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Check.** `npm run typecheck && npm run build:server`, and `npx eslint` on the changed src files. No commit (user rule).

---

### Task 4: Docs

**Files:**
- Modify: `docs/architecture/channels.md`:
  - the Commands table: rows `/remind <when> <text>` (a reminder; target the conversation's current chat, else none; `!remind`
    on Slack, since Slack's composer swallows its own `/remind`; the answer states the time read) and `/reminders` (open ones,
    soonest first, up to 10, each with Done and Cancel; refused in a shared Slack channel); `/help` lists both;
  - the Buttons paragraph (about line 331): reminder buttons are the one exception to opaque tokens. They carry
    `r:<id>:<act>` (at most 47 bytes), so they work after a restart and past 24 hours, and `onPress` reads them before
    `ButtonTokens`; the paired-user gate still applies;
  - the Notifications section: replace the `reminders` toggle bullet ("with no buttons yet") with the buttons, the Open link
    (VPS only), the Late line, no reply routing, and the full text (up to 300) instead of push's 140; add a subsection
    "**Reminders**" with `core/channels/reminders.ts`: the fired message, the press outcomes (exact strings), `/remind`,
    `/reminders`, the time zone rule and that the channel never edits a closed reminder's message; add one line under "Not done";
  - the Tests section: name the new test files.
- Modify: `docs/architecture/reminders.md`:
  - header: "This doc covers phase 1 … phase 2 … and phase 3 (channels)" and the phase 3 plan link;
  - **Delivery**: replace "it has no buttons in phase 1" with a pointer to the Channels section; **Entry points** gets a short
    "Channel (phase 3)" paragraph (`via: 'channel'`, target rule, never reaches an agent, the zone);
  - "Still to build": remove the channel part (the agent tool stays);
  - **Tests**: add the channel tests.
- Modify: `docs/architecture/notifications.md`: line 4 ("all off by default except `reminders`") stays; in the Reminders
  paragraph replace "A channel gets the title and the text as plain text, with no buttons in phase 1." with the buttons and
  the pointer; mention `NotifyTarget.reminder`.
- Modify: `zumi-bot-docs/src/content/docs/projects/reminders.md`: a new section "From Telegram or Slack" (the buttons on the
  message and what each answers, `/remind` and `!remind` with a note that Slack's own `/remind` is not the bot's, `/reminders`
  and its two buttons, the zone, the link only on a server), and the "When it fires" section mentions the channel message.
- Modify: `zumi-bot-docs/src/content/docs/connect/telegram-and-slack.mdx`: two rows in the commands table
  (`/remind <when> <text>`, `/reminders`); the "Notifications in Telegram or Slack" section: add **Reminders** (on by default)
  and say "All start off" now means all but Reminders; the Notifications paragraph gains one sentence on the reminder message.
  Also check `zumi-bot-docs/src/content/docs/connect/notifications.mdx` for a list of channel switches and add Reminders there
  if it has one.
- Do not touch `CLAUDE.md`.
- Test: `zumi-bot-server/shared/tests/repoDocs.test.ts` (it reads `CLAUDE.md`'s size and the docs' pointers).

- [ ] **Step 1: Write the docs.**
- [ ] **Step 2: Run** `npm test && npm run typecheck && npm run build:server`.
- [ ] **Step 3: Hand run, only after the user agrees** (a real bot is a real account; see `docs/architecture/channels.md`,
  "Sources and what was verified"): `/remind in 1m x` on a test Telegram bot, wait for the message, press 20 min and Done.
  No test reaches a real platform.
- [ ] **Step 4: Check.** `npx eslint` on any changed src files. Confirm `git status` shows no change to `CLAUDE.md`. Do not commit.
