# Reminders — Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A user can type `/remind <when> <text>` anywhere they have a composer, or use the Inbox's New reminder box. At
that time ZumiBot notifies every device and paired channel, and the reminder waits in Inbox › Waiting until it is Done or
Snoozed.

**Architecture:** `reminders.json` is held by a `ReminderStore`. A `ReminderService` keeps one timer for the soonest open
reminder, writes `firedAt` before it delivers, and delivers through a new `reminder` kind in `NotifyService`. It is a new
RPC area, `reminders:*`, with a `reminders:changed` event. The frontend adds a `useReminders` hook, a `reminder` Waiting
entry, an Inbox › Reminders chip, and the `/remind` route next to `/later`.

**Tech Stack:** TypeScript, Node 22, React 19, vitest (node environment), npm workspaces.

**Spec:** `docs/superpowers/specs/2026-12-03-reminders-design.md` (read it first; this plan covers its Phase 1 only).

## Global Constraints

- **Never commit.** The user commits by hand (global CLAUDE.md). Every task ends with a check, not a commit.
- Text: at most 300 characters (`REMINDER_TEXT_MAX = 300`). At most 200 open reminders (`REMINDER_OPEN_MAX = 200`). At
  most 365 days ahead (`REMINDER_MAX_MS = 365 * 86_400_000`).
- A tombstone (a done reminder) is pruned 30 days after its `done.at` (`REMINDER_TOMBSTONE_MS = 30 * 86_400_000`).
- A reminder fired more than 2 minutes past `at` is `late` (`REMINDER_LATE_MS = 120_000`). The timer never waits longer
  than 60 s per tick (reuse `TICK_MAX_MS` from `core/routines/scheduler.ts`).
- A day with no clock time means 09:00 (`REMIND_DEFAULT_HOUR = 9`).
- Notification title: `⏰ Reminder`, or `⏰ Reminder (late)`. Body: the text cut at 140 characters
  (`REMINDER_BODY_MAX = 140`). Tag: `reminder:<id>`.
- Device toggle `reminders` defaults to on. Channel toggle `reminders` defaults to on, unlike every other channel toggle.
- Logs name reminder ids only, never their text. Error messages never echo the text.
- `reminders.json` is written 0600 through `writeFileAtomic` (`backend/src/core/fsutil.ts`). A corrupt file is moved
  aside as `reminders.json.bak-<epoch ms>` and read as empty.
- Dependencies: none new.
- Docs: a new area means `docs/architecture/reminders.md`, one index line in `CLAUDE.md` (the file must stay under 16 KB;
  `shared/tests/repoDocs.test.ts` checks it), and the pointer `backend/src/core/reminders/CLAUDE.md`.
- Duplicate firing across PC and VPS after a sync is accepted (spec, Sync). Do not add a `home` server.

## Review Focus

1. **A reminder due while the server was down.** It must fire once at start, marked late, never twice. Pinned in Task 3
   (`recover fires a missed reminder once, late`).
2. **A crash between the `firedAt` write and the delivery.** The reminder is shown in the Inbox, and the next start must
   not notify it again. Pinned in Task 3 (`recover does not re-notify a fired reminder`).
3. **A device record or channel file from before this change.** `reminders` must read as on, not as a damaged record that
   is dropped. Pinned in Task 4 (`old device record reads reminders on`, `old channel file reads reminders on`).
4. **Time words with the time last** (`/remind call Ali at 5pm`, `/remind check CI tomorrow`). These must not swallow
   words from the text or read "at" as part of it. Pinned in Task 1.
5. **Deleting a chat a reminder points at.** The reminder closes (`target-closed`) and stops showing. Pinned in Task 5
   (`chats:remove closes its reminders`).

---

### Task 1: Shared model and `/remind` parser

**Files:**
- Modify: `zumi-bot-server/shared/src/later.ts` (extract the time reader; `parseLater`'s behaviour is unchanged)
- Create: `zumi-bot-server/shared/src/reminders.ts`
- Test: `zumi-bot-server/shared/tests/reminders.test.ts` (and the existing `later` tests must still pass)

**Interfaces:**
- Produces, in `later.ts`:
  - `readWhen(src: string, now: number, timeZone: string, o?: { defaultClock?: { h: number; mi: number } }): { at: number; rest: string } | { error: string }`.
    This is the time-first reader `parseLater` uses today, with nothing changed in its rules. With `defaultClock`, a day
    word with no clock time (`tomorrow`, `mon`) is read at that time instead of failing.
  - `parseLater` calls `readWhen`.
  - Add `remind` to `ROUTED`, so a `/later` message cannot start with `/remind`. `LATER_NESTED`'s text becomes
    `'A /later message cannot start with /later, /remind, /btw or /run-workflow'`.
- Produces, in `reminders.ts`:
  - The types `ReminderTarget`, `Reminder` and `ReminderVia`, exactly as in the spec's Model section.
  - The constants listed in Global Constraints.
  - `REMIND_NAME = 'remind'`.
  - `REMIND_DESCRIPTION = 'Get a reminder at a set time: /remind tomorrow 9am check the PR'`.
  - `REMIND_ERRORS = { noTime: 'Say when: in 20m, 5pm, tomorrow 9am or dec 24', badTime: 'That is not a time of day', passed: 'That time has already passed', noText: 'Say what to remind you about', tooFar: 'A reminder can be at most a year ahead', tooLong: 'A reminder can be at most 300 characters' }`.
  - `remindRest(text: string): string | null`, with the same boundary rule as `laterRest`.
  - `parseRemind(rest: string, now: number, timeZone: string): { at: number; text: string } | { error: string }`.
  - `type SnoozePreset = '20m' | '1h' | '3h' | 'tomorrow' | 'next-week'`, `SNOOZE_PRESETS: readonly SnoozePreset[]`, and
    `snoozeAt(p: SnoozePreset, now: number, timeZone: string): number`.
  - `isReminder(v: unknown): v is Reminder`: a strict shape check, used by the store.
  - `isOpen(r: Reminder): boolean` (`done === null`) and `isDue(r: Reminder): boolean` (open and `firedAt !== null`).

`parseRemind` rules, in order:
1. Drop one leading `me to `, `me ` or `to ` (case-insensitive).
2. **Time first:** try `readWhen` on the start with `defaultClock` 09:00, plus two extra forms: `next week` (next Monday
   09:00, or a week from today if today is Monday) and `<mon> <day>` (`jan`…`dec`, full names too), optionally followed by
   a clock time, defaulting to 09:00. A month and day already past this year means next year. If it reads and leaves text,
   use it.
3. **Time last:** otherwise, scan word boundaries from the right. For each suffix starting at ` at `, ` in `, a day word,
   `next week` or a month word, try the time-first reader of step 2 on the suffix (dropping a leading `at `). It must
   consume the whole suffix. The first one that does wins. The text is the prefix, trimmed, with one trailing ` at`
   removed.
4. The text must not be empty and must be at most 300 characters. The time must be ahead of now and within 365 days.

- [ ] **Step 1: Write the failing tests** in `shared/tests/reminders.test.ts`. Use fixed `now = Date.UTC(2026, 11, 3, 10, 0)`
  (a Thursday) and `tz = 'Europe/Berlin'` (11:00 local). Assert the local wall clock with `wallClock` from `shared/src/schedule.ts`.

```ts
test('time first', () => {
  expect(local(parseRemind('in 20m check CI', now, tz))).toEqual({ text: 'check CI', at: '2026-12-03 11:20' })
  expect(local(parseRemind('tomorrow check CI', now, tz))).toEqual({ text: 'check CI', at: '2026-12-04 09:00' })
  expect(local(parseRemind('me to call Ali 5pm', now, tz))).toEqual({ text: 'call Ali', at: '2026-12-03 17:00' })
  expect(local(parseRemind('next week plan sprint', now, tz))).toEqual({ text: 'plan sprint', at: '2026-12-07 09:00' })
  expect(local(parseRemind('dec 24 buy gifts', now, tz))).toEqual({ text: 'buy gifts', at: '2026-12-24 09:00' })
  expect(local(parseRemind('jan 5 2pm taxes', now, tz))).toEqual({ text: 'taxes', at: '2027-01-05 14:00' })
})
test('time last', () => {
  expect(local(parseRemind('me to call Ali at 5pm', now, tz))).toEqual({ text: 'call Ali', at: '2026-12-03 17:00' })
  expect(local(parseRemind('check CI tomorrow', now, tz))).toEqual({ text: 'check CI', at: '2026-12-04 09:00' })
  expect(local(parseRemind('check CI in 2h', now, tz))).toEqual({ text: 'check CI', at: '2026-12-03 13:00' })
  expect(local(parseRemind('meet at the cafe mon 9am', now, tz))).toEqual({ text: 'meet at the cafe', at: '2026-12-07 09:00' })
})
test('refusals', () => {
  expect(parseRemind('check CI', now, tz)).toEqual({ error: REMIND_ERRORS.noTime })
  expect(parseRemind('in 20m', now, tz)).toEqual({ error: REMIND_ERRORS.noText })
  expect(parseRemind('in 400d x', now, tz)).toEqual({ error: REMIND_ERRORS.tooFar })
  expect(parseRemind('in 1h ' + 'x'.repeat(301), now, tz)).toEqual({ error: REMIND_ERRORS.tooLong })
  expect(parseRemind('5 things', now, tz)).toEqual({ error: REMIND_ERRORS.noTime }) // a bare number is no time, as in /later
})
test('snoozeAt', () => {
  expect(local({ at: snoozeAt('20m', now, tz), text: '' }).at).toBe('2026-12-03 11:20')
  expect(local({ at: snoozeAt('tomorrow', now, tz), text: '' }).at).toBe('2026-12-04 09:00')
  expect(local({ at: snoozeAt('next-week', now, tz), text: '' }).at).toBe('2026-12-07 09:00')
})
test('a DST change keeps 09:00 local', () => {
  const sat = Date.UTC(2027, 2, 27, 12, 0) // the day before Europe's spring change
  expect(local(parseRemind('tomorrow x', sat, tz)).at).toBe('2027-03-28 09:00')
})
test('remindRest boundary', () => {
  expect(remindRest('/remind in 1h x')).toBe('in 1h x')
  expect(remindRest('/reminders')).toBeNull()
})
test('isReminder rejects a wrong shape', () => {
  expect(isReminder({ ...valid, target: { kind: 'card' } })).toBe(false)
})
```

(`local` is a test helper that maps `{at, text}` to `{text, at: 'YYYY-MM-DD HH:MM'}` in `tz`, and passes `{error}` through.)

- [ ] **Step 2: Run them and see them fail**
  Run: `npx vitest run zumi-bot-server/shared/tests/reminders.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Extract `readWhen` in `later.ts`, then write `reminders.ts`** to the interfaces above.
- [ ] **Step 4: Run the shared project**
  Run: `npx vitest run --project shared`. Expected: PASS, including the existing `later` tests.
- [ ] **Step 5: Check**
  Run: `npm run typecheck`. Expected: exit 0. Do not commit.

---

### Task 2: `ReminderStore`

**Files:**
- Create: `zumi-bot-server/backend/src/core/reminders/reminderStore.ts`
- Create: `zumi-bot-server/backend/src/core/reminders/CLAUDE.md` (a pointer to `docs/architecture/reminders.md`, in the
  style of the other folder pointers)
- Test: `zumi-bot-server/backend/tests/core/reminderStore.test.ts`

**Interfaces:**
- Consumes: `Reminder`, `isReminder`, `REMINDER_TOMBSTONE_MS` (Task 1).
- Produces:
  - `REMINDERS_FILE = 'reminders.json'`.
  - `class ReminderStore { constructor(file: string, o?: { now?: () => number; log?: (l: string) => void }); load(): Promise<void>; list(): Reminder[]; get(id: string): Reminder | null; put(r: Reminder): Promise<void>; update(id: string, fn: (r: Reminder) => Reminder | null): Promise<Reminder | null>; rev(): number }`.
- File body: `{ v: 1, rev, items }`. `rev` goes up by one on each write. Writes are queued, the in-memory state first, as in
  `CapStore`. `update` returning null leaves the item unchanged and writes nothing.

- [ ] **Step 1: Write the failing tests**
  - `load of a missing file is empty and makes no file`
  - `put then a new store's load reads it back; the file mode is 0o600`
  - `a corrupt file is moved to reminders.json.bak-<now> and reads empty` (assert both files exist)
  - `an item failing isReminder is dropped on load, the rest kept`
  - `a tombstone older than 30 days is pruned at load; one 29 days old is kept`
  - `writes keep order: put a, then update a, then the file holds the update; rev is 2`
- [ ] **Step 2: Run and see them fail.** `npx vitest run zumi-bot-server/backend/tests/core/reminderStore.test.ts`
- [ ] **Step 3: Implement it.**
- [ ] **Step 4: Run and see them pass.**
- [ ] **Step 5: Check.** `npm run typecheck`. Do not commit.

---

### Task 3: `ReminderService` (timer, fire, actions)

**Files:**
- Create: `zumi-bot-server/backend/src/core/reminders/reminderService.ts`
- Test: `zumi-bot-server/backend/tests/core/reminderService.test.ts`

**Interfaces:**
- Consumes: `ReminderStore` (Task 2), and `parseRemind`, `snoozeAt` and the constants (Task 1).
- Produces:

```ts
export interface ReminderServiceDeps {
  store: Pick<ReminderStore, 'list' | 'get' | 'put' | 'update'>
  deliver(r: Reminder): void          // NotifyService.reminder; fire-and-forget
  changed(): void                     // broadcasts reminders:changed
  now(): number
  newId(): string
  setTimer?(fn: () => void, ms: number): { clear(): void }
  log?(line: string): void
}
export class ReminderService {
  constructor(d: ReminderServiceDeps)
  list(): Reminder[]                                            // open + done within the last 24 h, soonest `at` first
  add(o: { rest: string; timeZone: string; target: ReminderTarget; via: ReminderVia; setBy?: string }): Promise<Reminder> // rest: what follows /remind, read by parseRemind
  edit(id: string, o: { text?: string; when?: string; timeZone: string }): Promise<Reminder>
  snooze(id: string, how: SnoozePreset | { when: string }, timeZone: string): Promise<Reminder>
  done(id: string): Promise<void>
  cancel(id: string): Promise<void>
  closeTarget(t: ReminderTarget): Promise<number>              // marks matching open ones done {how:'target-closed'}; returns how many
  recover(): Promise<void>
  stop(): void
}
```

- Errors are thrown as `Error` with the fixed texts: the `REMIND_ERRORS` ones from `parseRemind`;
  `REMINDER_GONE = 'That reminder was already done or cancelled'` (add it to `reminders.ts`); and
  `` `You can have at most ${REMINDER_OPEN_MAX} open reminders` ``.
- `when` in `edit` and `snooze` is a time-only phrase. Parse it with `parseRemind(when + ' x', …)` and keep its `at`.
- In `snooze`, a reminder that has not fired just moves. In every case `firedAt = null` and `late = false`. `snoozes`
  goes up by one only if it had fired.
- A chat target matches `closeTarget({kind:'chat', chatId})` whatever its `itemId`.
- Firing (the algorithm the signature does not determine):

```ts
// At each timer: every open, unfired reminder with at <= now, soonest first:
//   1. await store.update(id, r => ({...r, firedAt: now, late: now - r.at > REMINDER_LATE_MS, updatedAt: now}))
//   2. only after that write resolves: deliver(updated); then changed() once for the batch
// Then arm(): the soonest open unfired `at`; wait min(at - now, TICK_MAX_MS), at least 0.
```

- Every mutation calls `changed()` and re-arms. After `stop()`, no timer fires and `add` throws `'Server is shutting down'`.

- [ ] **Step 1: Write the failing tests**, with a fake clock and timer (as in `tests/core/laterSends.test.ts`) and an
  in-memory store:
  - `add parses, stores, re-arms and calls changed`
  - `fires once at its time: firedAt set before deliver` (the fake store records the order of `update` and `deliver`)
  - `recover fires a missed reminder once, late` (`at` is 10 min in the past, so `late: true`; `deliver` is called once)
  - `recover does not re-notify a fired reminder` (`firedAt` set, still open: `deliver` is never called)
  - `a long wait ticks at most 60 s and still fires on time` (a reminder 3 days ahead; advance 3 days in 60 s steps)
  - `snooze 20m clears firedAt and late, sets at, counts the snooze`
  - `snooze of an unfired reminder moves it and does not count`
  - `done and cancel tombstone it; a second done throws REMINDER_GONE`
  - `closeTarget closes a chat target's open reminders only` (one with a different chat id stays open)
  - `the 201st open reminder is refused`
  - `list hides tombstones older than 24 h, sorts by at`
  - `after stop no timer fires and add throws`
- [ ] **Step 2: Run and see them fail.** `npx vitest run zumi-bot-server/backend/tests/core/reminderService.test.ts`
- [ ] **Step 3: Implement it.**
- [ ] **Step 4: Run and see them pass.**
- [ ] **Step 5: Check.** `npm run typecheck`. Do not commit.

---

### Task 4: The `reminder` notification kind and toggle

**Files:**
- Modify: `zumi-bot-server/shared/src/notify.ts`
  - add `'reminder'` to `NotifyPayloadKind` and `NOTIFY_KINDS`;
  - add `reminders: boolean` to `NotifyToggles`, `true` in `DEFAULT_TOGGLES` and in `DEFAULT_CHANNEL_TOGGLES`;
  - in `notifyText`: `case 'reminder': return { title: p.title, body: p.body ?? '' }`;
  - in `buildPayload`: allow `inbox` for `reminder` as well as `waiting`.
- Modify: `zumi-bot-server/backend/src/core/notify/notifyStore.ts`. Generalise `withNightShift` to fill every missing
  toggle from `DEFAULT_TOGGLES` (rename it `withToggleDefaults`).
- Modify: `zumi-bot-server/backend/src/rpc/handlers/notifyHandlers.ts`. `toggles()` copies six booleans; its error text
  becomes `'toggles must be six booleans'`.
- Modify: `zumi-bot-server/backend/src/core/notify/notifyService.ts`:
  - add `reminder(r: Reminder): void`;
  - `toTargets` accepts the kind `'reminder'` (gated on `toggles.reminders`).
- Modify: `zumi-bot-server/frontend/src/components/NotificationsSettings.tsx`. Add the row
  `{ name: 'reminders', label: 'Reminders', hint: 'A reminder you set is due.', testId: 'reminders' }`.
- Modify: `zumi-bot-server/frontend/src/components/ChannelsSettings.tsx`. Add the row
  `['reminders', 'Reminders', 'A reminder you set is due: its text goes to this chat.']`.
- Modify: `zumi-bot-server/frontend/src/sw/clickTarget.ts` and the `desktopNotice` in
  `zumi-bot-server/frontend/src/state/notifications.ts`. `inbox === true` already opens `/inbox`, so only check that a
  `reminder` payload with `chatId` opens the chat and one with `inbox` opens the Inbox.
- Test: `zumi-bot-server/shared/tests/notify.test.ts`, `zumi-bot-server/backend/tests/core/notifyService.test.ts`,
  `zumi-bot-server/backend/tests/core/notifyStore.test.ts`, `zumi-bot-server/backend/tests/rpc/notifyHandlers.test.ts`,
  `zumi-bot-server/backend/tests/core/channelStore.test.ts`, and the frontend `notifications` and `clickTarget` tests
  (extend the existing files; use `grep -l` to find their exact names).

**Interfaces:**
- Consumes: `Reminder`, `REMINDER_BODY_MAX` (Task 1).
- Produces: `NotifyService.reminder(r: Reminder): void`. It builds
  `buildPayload({ kind: 'reminder', tag: 'reminder:' + r.id, chatId: r.target.kind === 'chat' ? r.target.chatId : null, title: r.late ? '⏰ Reminder (late)' : '⏰ Reminder', at: now, body: r.text.slice(0, REMINDER_BODY_MAX), ...(r.target.kind === 'chat' ? {} : { inbox: true }) })`
  and sends it to every device with `toggles.reminders`, through `deliverTo(dev, payload, true)`, never held by presence.
  It then sends to the targets via `toTargets('reminder', …)`. The rate cap applies as for any kind.

- [ ] **Step 1: Write the failing tests**
  - shared: `notifyText of a reminder shows its body`; `buildPayload keeps inbox for reminder`; `isPayload accepts a reminder payload`.
  - store: `old device record reads reminders on` (a record whose toggles lack `reminders` and `nightShift` loads with both `true`).
  - handlers: `setPrefs refuses five booleans; takes six`.
  - channel store: `old channel file reads reminders on` (a notify object without `reminders` reads `true`; one with `reminders: false` stays false).
  - service: `reminder goes to devices with the toggle, not to one with it off`; `reminder is not held while the chat is looked at`; `reminder goes to a paired channel by default, with title and text`; `a late reminder's title says late`.
  - frontend: `clickUrl of a reminder with inbox opens /inbox`; `desktopNotice of a reminder with chatId has no open (opens the chat)`.
- [ ] **Step 2: Run and see them fail.** `npm test`, which will fail in the files above.
- [ ] **Step 3: Implement it.**
- [ ] **Step 4: Run all projects.** `npm test`. Expected: PASS. Fix every existing test that built `NotifyToggles` with five
  keys, by adding `reminders`.
- [ ] **Step 5: Check.** `npm run typecheck && npm run lint`. Do not commit.

---

### Task 5: RPC area, wiring and the chat-delete hook

**Files:**
- Modify: `zumi-bot-server/shared/src/types.ts`. Add `reminders` to `ZumiBotApi`:

```ts
reminders: {
  list(): Promise<Reminder[]>
  add(o: { text: string; target: ReminderTarget; via: 'composer' | 'inbox'; timeZone: string }): Promise<Reminder> // text: what follows /remind
  edit(id: string, o: { text?: string; when?: string; timeZone: string }): Promise<Reminder>
  snooze(id: string, how: SnoozePreset | { when: string }, timeZone: string): Promise<Reminder>
  done(id: string): Promise<void>
  cancel(id: string): Promise<void>
  onChanged(cb: () => void): () => void
}
```

- Modify: `zumi-bot-server/shared/src/rpc.ts`. Add the event
  `{ event: 'reminders:changed'; payload: Record<string, never> }` (no text: tabs refetch).
- Create: `zumi-bot-server/backend/src/rpc/handlers/remindersHandlers.ts`, with
  `createRemindersHandlers(d: Pick<HandlerDeps, 'reminders'>): AreaHandlers`. It checks every argument with
  `rpc/args.ts`:
  - `target` must be `{kind:'none'}`, or `{kind:'chat', chatId}` with a string `chatId`. Phase 1 refuses `card` with
    `'target must be none or chat'`.
  - `via` must be `composer` or `inbox`.
  - `timeZone` must pass `isTimeZone`.
  - a preset must be in `SNOOZE_PRESETS`.
  - `add` passes the whole text after `/remind` as `rest` to `ReminderService.add`, which parses it.
- Modify: `rpc/handlers/deps.ts` and the handler aggregation (wherever `createCoachHandlers` is spread) so the area is
  served.
- Create: `zumi-bot-server/backend/src/wiring/reminders.ts`, with
  `wireReminders(ctx: Pick<WiringContext, 'dataDir' | 'broadcast'>, needs: { notify: NotifyService }): Promise<{ reminders: ReminderService }>`.
  It builds and loads the store, and builds the service with `deliver: (r) => needs.notify.reminder(r)` and
  `changed: () => ctx.broadcast({ event: 'reminders:changed', payload: {} })`.
- Modify: `zumi-bot-server/backend/src/app.ts`:
  - call `wireReminders` after notify is wired;
  - add `step('recovering reminders', () => reminders.recover())` next to the `/later` recover step (line ~1081);
  - add `reminders.stop()` next to `laterSends.stop()` (line ~1028).
- Modify: `zumi-bot-server/backend/src/rpc/handlers/chatsHandlers.ts` `'chats:remove'`. After the chat is removed, call
  `void d.reminders.closeTarget({ kind: 'chat', chatId }).catch(log)`. The log names the chat id only, and a failure never
  fails the remove.
- Modify: `zumi-bot-server/frontend/src/net/api.ts`. Map `reminders.*` to `call('reminders:<verb>', …)`, and `onChanged`
  to the `reminders:changed` event, as `coach.onChanged` does.
- Test: `zumi-bot-server/backend/tests/rpc/remindersHandlers.test.ts`, plus the existing `handlerKeys.test.ts`, which
  must pass with the new keys.

**Interfaces:**
- Consumes: `ReminderService` (Task 3) and `NotifyService.reminder` (Task 4).
- Produces: `api.reminders.*` for Tasks 6 and 7.

- [ ] **Step 1: Write the failing tests**
  - `reminders:add refuses a card target`
  - `reminders:add refuses a bad time zone`
  - `reminders:snooze refuses an unknown preset`
  - `reminders:add passes rest, target, via and zone to the service`
  - `chats:remove closes its reminders` (a fake `reminders` records the `closeTarget` call; a rejecting one still lets the
    remove resolve)
- [ ] **Step 2: Run and see them fail.**
  `npx vitest run zumi-bot-server/backend/tests/rpc/remindersHandlers.test.ts zumi-bot-server/backend/tests/rpc/handlerKeys.test.ts`
- [ ] **Step 3: Implement the edits above.**
- [ ] **Step 4: Run all projects.** `npm test`. Expected: PASS.
- [ ] **Step 5: Check.** `npm run typecheck && npm run lint && npm run build:server`. Expected: exit 0. Do not commit.

---

### Task 6: `/remind` in the composer

**Files:**
- Create: `zumi-bot-server/frontend/src/state/reminders.ts`:
  - `remindPreview(text, now, tz): { text: string; error: boolean } | null`: "Reminds you <dayAt(...)>", using `dayAt`
    from `state/limitNotice`, or the hint, or the error;
  - `remindSendError(text, now, tz): string | null`;
  - `REMIND_HINT = 'Say when, then what: /remind tomorrow 9am check the PR'`;
  - `REMIND_FILES = 'A reminder cannot carry files'`.
- Modify: `zumi-bot-server/frontend/src/state/sideQuestions.ts`. `routeSend` returns `{ kind: 'remind' }` when
  `remindRest(text) !== null`, checked before `/later`.
- Modify: `zumi-bot-server/frontend/src/state/commandInput.ts`:
  - add the builtin `remind` next to `later`, with option `remind?: boolean`;
  - hide an agent command named `remind`, as `later` is hidden.
- Modify: `zumi-bot-server/frontend/src/App.tsx`. Add `scheduleRemind(chatId: string | null, text: string)`, which calls
  `api.reminders.add({ text: remindRest(text)!, target: chatId ? { kind: 'chat', chatId } : { kind: 'none' }, via: 'composer', timeZone: browserZone() })`,
  then clears the draft. Then:
  - route `remind` from both `sendFromComposer` and `startChat`. Unlike `/later`, the new-chat screen and the island's
    new chat accept it, with target `none`, and leave the composer empty;
  - refuse it with `REMIND_FILES` when files are attached;
  - show `remindPreview` under the box wherever `laterPreview` shows.
- Modify the composer component that renders `later-preview` (find it with `grep -rn "later-preview" frontend/src`).
  Render the remind preview with `data-testid="remind-preview"`.
- Test: `zumi-bot-server/frontend/tests/state/reminders.test.ts`, plus the existing `sideQuestions` and `commandInput`
  tests.

**Interfaces:**
- Consumes: `remindRest` and `parseRemind` (Task 1), and `api.reminders.add` (Task 5).

- [ ] **Step 1: Write the failing tests**
  - `remindPreview: hint on the bare command; "Reminds you tomorrow at 09:00" for "/remind tomorrow x"; the parse error, marked error`
  - `remindSendError: null for a good one, REMIND_ERRORS.noTime for "/remind"`
  - `routeSend("/remind in 1h x") is remind; "/reminders" is send`
  - `the command menu offers remind for "re"; an agent's own remind command is hidden`
- [ ] **Step 2: Run and see them fail.** `npx vitest run --project frontend`
- [ ] **Step 3: Implement it.**
- [ ] **Step 4: Run and see them pass.** `npx vitest run --project frontend`
- [ ] **Step 5: Check.** `npm run typecheck && npm run lint`. Do not commit.

---

### Task 7: Inbox — due reminders in Waiting, the Reminders chip, the rail badge

**Files:**
- Create: `zumi-bot-server/frontend/src/net/useReminders.ts`. `useReminders(connected: boolean): { list: Reminder[]; reload: () => void }`
  is built exactly like `net/useCoach.ts`: fetch on connect and on a debounced `reminders:changed`, where an older answer
  never replaces a newer one.
- Modify: `zumi-bot-server/frontend/src/state/inbox.ts`:
  - add `| { kind: 'reminder'; key: string; reminder: Reminder; since: number }` to `WaitingEntry`. The key is
    `reminder:<id>` and `since` is `firedAt`;
  - `waitingEntries` takes `reminders?: readonly Reminder[]` and adds every `isDue` one;
  - `InboxFilter` gets `'reminders'`.
- Modify: `zumi-bot-server/frontend/src/state/reminders.ts`:
  - `upcoming(list: readonly Reminder[]): Reminder[]`: open and unfired, soonest first;
  - `reminderWhen(r: Reminder, now: number, tz: string): string`: "Tomorrow at 09:00", or "Due since 09:00" once fired.
- Create: `zumi-bot-server/frontend/src/components/InboxReminder.tsx`. One Waiting row, `data-testid="inbox-reminder"`:
  - the text and `reminderWhen`;
  - **Done** (`reminder-done`);
  - **Snooze ▾** (`reminder-snooze`), a menu of the five presets labelled `In 20 min`, `In 1 hour`, `In 3 hours`,
    `Tomorrow 9:00`, `Next Monday 9:00`;
  - **Open** (`reminder-open`), shown only for a chat target, which opens the chat.
- Create: `zumi-bot-server/frontend/src/components/InboxReminders.tsx`. The Reminders chip's section:
  - a New reminder box (`reminder-new`, one line, `<when> <what>`, Enter to add, the `remindPreview` of `'/remind ' + value`
    under it, `via: 'inbox'`);
  - then `upcoming()` rows (`reminder-row`), each with `reminderWhen`, the text, **Edit** (inline time and text,
    `reminder-edit`) and **Cancel** (`reminder-cancel`).
- Modify: `zumi-bot-server/frontend/src/components/InboxPage.tsx`:
  - add a `Reminders N` chip (N = the upcoming count, hidden at 0);
  - render `InboxReminder` for `reminder` entries;
  - render the section under the chip.
- Modify: `zumi-bot-server/frontend/src/App.tsx`. Call `useReminders(connected)` and pass `reminders: reminders.list` to
  `waitingEntries`. The rail badge (`inboxCount(merged)`) then counts due reminders. **Fleet:** check `railState.ts`,
  `serverView.ts` and `fleetRelay.ts`. Reminder entries are local only and must not be relayed or answered across servers,
  so filter `kind === 'reminder'` out of whatever the fleet relays, and add a test for it in the matching fleet test.
- Test: `zumi-bot-server/frontend/tests/state/inbox.test.ts` and `zumi-bot-server/frontend/tests/state/reminders.test.ts`
  (extend both), plus the fleet test named above.

**Interfaces:**
- Consumes: `api.reminders.*` (Task 5) and `isDue` (Task 1).

- [ ] **Step 1: Write the failing tests**
  - `waitingEntries adds one entry per due reminder, keyed reminder:<id>, since firedAt; skips unfired and done ones`
  - `entries sort with a reminder among cards by since`
  - `upcoming returns open unfired ones soonest first`
  - `reminderWhen says "Due since 09:00" once fired`
  - `the fleet relay leaves out reminder entries`
- [ ] **Step 2: Run and see them fail.** `npx vitest run --project frontend`
- [ ] **Step 3: Implement it.**
- [ ] **Step 4: Run all projects.** `npm test`. Expected: PASS.
- [ ] **Step 5: Check by hand.** `npm run typecheck && npm run lint && npm run build:server`, then use the `run` skill to
  start the app:
  - type `/remind in 1m test it` in a chat;
  - see the preview, the Reminders chip showing 1, and after a minute the notification and the Waiting row;
  - Snooze 20 min moves it back to upcoming;
  - Done removes it.
  Kill any browser or MCP processes afterwards (global CLAUDE.md). Do not commit.

---

### Task 8: Docs and the e2e check

**Files:**
- Create: `docs/architecture/reminders.md`. Describe the area the way the other area docs do: model, file, caps, parser,
  timer and fire order, delivery, Inbox, RPC, sync (duplicates accepted), and what Phase 2 to 4 add.
- Modify: `CLAUDE.md`. Add one index line,
  `- [Reminders](docs/architecture/reminders.md): \`core/reminders/\`, \`shared/src/reminders.ts\`, \`InboxReminder*.tsx\`, \`/remind\``,
  and stay under 16 KB.
- Modify: `docs/architecture/notifications.md`. Add the `reminder` kind and the `reminders` toggle (device default on,
  channel default on), and the exception that the body carries the reminder's own text.
- Modify: `docs/architecture/inbox.md`. Add the `reminder` Waiting entry and the Reminders chip.
- Modify: `docs/architecture/agent-commands.md`. Describe `/remind`, and that `/later` refuses a message starting with
  `/remind`.
- Modify: `docs/architecture/data.md`. Add `reminders.json`.
- Modify: `docs/architecture/channels.md`. Add the `reminders` toggle.
- Create or modify the user page in `zumi-bot-docs/src/content/docs/`. Put it next to the to-dos page; see
  `docs/architecture/user-docs.md` for where and how.
- Create: an e2e check in `zumi-bot-server/e2e/`, following `docs/architecture/e2e.md` and using
  `ZUMIBOT_TEST_WAIT_SCALE`. It types `/remind in 1m e2e`, waits for the Inbox entry `inbox-reminder`, clicks
  `reminder-done`, and sees it gone.
- Test: `shared/tests/repoDocs.test.ts`.

- [ ] **Step 1: Write the docs and the e2e check.**
- [ ] **Step 2: Run** `npx vitest run --project shared` (repoDocs: PASS, including the 16 KB check), then the e2e script
  named in `docs/architecture/e2e.md` for the new check. Expected: PASS.
- [ ] **Step 3: Final check.** `npm test && npm run typecheck && npm run lint && npm run build:server`. All must exit 0. Do
  not commit.
