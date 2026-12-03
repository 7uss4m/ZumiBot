# Reminders — Phase 2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reminders can be set on a to-do card (the bell) and on a chat message (**Remind me about this**). A message with an
open reminder shows a ⏰ chip, a card shows its bell with the time, and the command palette offers "New reminder…" and
"Show reminders".

**Architecture:**
- Phase 1 built `ReminderService`, the `reminders:*` RPC, the `reminder` notify kind and the Inbox.
- Phase 2 opens the `card` target (and `via` `message` and `card`) in the handler.
- A card ticked done or removed closes its reminders through a board-change sweep in the wiring.
- A notification for a card reminder carries the card id, so a click opens the card.
- The frontend gets one shared preset menu (`RemindMenu`) used by the message actions and the card. Pure helpers in
  `state/reminders.ts` map reminders to messages and cards.

**Tech Stack:** TypeScript, Node 22, React 19, vitest (node environment).

**Spec:** `docs/superpowers/specs/2026-12-03-reminders-design.md` (Phase 2). Phase 1 plan:
`docs/superpowers/plans/2026-12-03-reminders-phase-1.md`. Area doc: `docs/architecture/reminders.md`.

## Global Constraints

- **Never commit.** The user commits by hand. Every task ends with a check, not a commit.
- All Phase 1 constants hold:
  - text at most 300 characters (`REMINDER_TEXT_MAX`);
  - 200 open (`REMINDER_OPEN_MAX`);
  - 365 days ahead;
  - presets `20m | 1h | 3h | tomorrow | next-week` with labels `In 20 min`, `In 1 hour`, `In 3 hours`, `Tomorrow 9:00`,
    `Next Monday 9:00` (`SNOOZE_LABELS`).
- Preset phrases (new, in `shared/src/reminders.ts`):
  `SNOOZE_PHRASES: Record<SnoozePreset, string> = { '20m': 'in 20m', '1h': 'in 1h', '3h': 'in 3h', tomorrow: 'tomorrow 9am', 'next-week': 'next week' }`.
  A preset reminder is added as `reminders.add({ text: SNOOZE_PHRASES[p] + ' ' + text, … })`; the server's `parseRemind`
  reads it.
- Default text:
  - a card reminder's text is the card's title;
  - a message reminder's text is the message's first non-empty line, cut to 300 characters, or `Check this message` when
    the message has no text.
- A card counts as closed when it is removed or done. Read `shared/src/todos.ts` to see which fields mark that (`removed`,
  `done`, and whether the Done column sets `done`), and use the board's own open test (`openTodos` or equivalent). Do not
  invent one.
- Notification payload: a card reminder carries `card: <card id>` (a new optional payload field allowed only for the
  `reminder` kind) and `chatId: null`, with no `inbox`. A click opens `todosPath(card)`.
- Logs name ids only, never reminder or card text.
- UI logic goes in pure modules under `frontend/src/state/`; components stay thin. Test ids are exactly as listed in the
  tasks.
- It must work on a phone: menus fit the screen (reuse `useFitInViewport` and `useDismiss` as the reaction picker does).
- Docs: update `docs/architecture/reminders.md` (Phase 2 section), `docs/architecture/todos.md` (the card bell, one
  short paragraph), `docs/architecture/ui.md` (message actions and palette entries) and the user page
  `zumi-bot-docs/src/content/docs/projects/reminders.md`. `CLAUDE.md` is at its 16 KB limit: do not grow it.
- `npm run lint` is broken by `.claude/worktrees` configs (pre-existing). Run `npx eslint <changed src files>` instead.

## Review Focus

1. **A card moved to Done or removed by an agent (not the user).** Its reminders close too. Pinned in Task 1
   (`sweep closes reminders of a card an agent ticked`).
2. **A board change that fails to load.** The sweep logs and never throws into `onChanged`. Pinned in Task 1
   (`sweep failure is logged, onChanged still broadcasts`).
3. **A reminder on a card from before the sweep existed, whose card is already gone.** The first sweep after start closes
   it. Pinned in Task 1 (`recover-time sweep closes reminders of missing cards`).
4. **A long message, or one with only an attachment.** The default text is cut, or falls back. Pinned in Task 2
   (`messageReminderText`).
5. **A notification click for a card reminder on desktop and on push.** It opens the card, not the Inbox. Pinned in Task 1
   (`clickUrl of a card reminder`, `desktopNotice of a card reminder`).

---

### Task 1: Card targets on the server, the sweep, and the card payload

**Files:**
- Modify: `zumi-bot-server/shared/src/notify.ts`. Add `card?: string` to `NotifyPayload`, to `PAYLOAD_KEYS` and to
  `isPayload`. `buildPayload` keeps `card` only for `kind === 'reminder'`.
- Modify: `zumi-bot-server/shared/src/reminders.ts`. Add `SNOOZE_PHRASES` (Global Constraints).
- Modify: `zumi-bot-server/backend/src/core/notify/notifyService.ts`. `reminder(r)`: a card target sets `card: r.target.id`,
  with `chatId: null` and no `inbox`. Chat and none targets are unchanged.
- Modify: `zumi-bot-server/backend/src/core/reminders/reminderService.ts`. Add
  `closeCardsNotIn(open: ReadonlySet<string>): Promise<number>`, which marks every open reminder whose target is a card not
  in `open` as `done: {how: 'target-closed'}`, through the same `persist` and serialize path as `closeTarget`. It returns
  the count, and calls `changed()` once when the count is above 0.
- Modify: `zumi-bot-server/backend/src/rpc/handlers/remindersHandlers.ts`:
  - `target` also accepts `{kind:'card', id: string}`, so the refusal text becomes `'target must be none, chat or card'`;
  - `via` also accepts `message` and `card`;
  - a card target must name an open card on the board, else throw `'That card is done or gone'`. Read the board through
    the handler deps' to-do service, using whatever read `todosHandlers.ts` uses.
- Modify: `zumi-bot-server/backend/src/wiring/todos.ts` and `zumi-bot-server/backend/src/app.ts`. After every board change,
  sweep:
  - `wireTodos` takes a `reminders: Pick<ReminderService, 'closeCardsNotIn'>` need;
  - its `onChanged` still broadcasts first, then runs
    `void sweep()`, where `sweep` reads the board's open card ids and calls `reminders.closeCardsNotIn(ids)`;
  - failures are caught and logged as `reminders: card sweep failed` with no text;
  - sweeps never overlap: a sweep asked for while one runs is coalesced into one more run afterwards;
  - `app.ts` passes `reminders` (wired earlier, at about line 291) into `wireTodos`;
  - after `reminders.recover()` (about line 1241), run one sweep, so reminders on cards removed while the server was off
    close.
- Modify: `zumi-bot-server/frontend/src/sw/clickTarget.ts`, so a `card` opens `todosPath(card)`.
- Modify: `zumi-bot-server/frontend/src/state/notifications.ts`, so `desktopNotice` sets `open = todosPath(card)` for a card,
  and `notificationTarget` routes a todos path. Add `{kind:'todos'; taskId: string}` to `NotificationTarget` and handle it
  where `App.tsx` acts on a `NotificationTarget` (it opens the card as `todosPath` does).
- Test:
  - `shared/tests/notify.test.ts`;
  - `backend/tests/core/reminderService.test.ts`;
  - `backend/tests/rpc/remindersHandlers.test.ts`;
  - a new `backend/tests/core/reminderCardSweep.test.ts` (if the sweep lives in a small exported helper, put it in
    `backend/src/core/reminders/cardSweep.ts` and test that);
  - `backend/tests/core/notifyService.test.ts`;
  - `frontend/tests/clickTarget.test.ts`;
  - `frontend/tests/notifications.test.ts`.

**Interfaces:**
- Produces:
  - `SNOOZE_PHRASES`;
  - `ReminderService.closeCardsNotIn`;
  - `createCardSweep(d: { openCardIds(): Promise<ReadonlySet<string>>; close(ids: ReadonlySet<string>): Promise<number>; log(line: string): void }): () => void`
    (calling it schedules a coalesced sweep);
  - the `card` payload field;
  - the `NotificationTarget` `todos` kind.

- [ ] **Step 1: Write the failing tests**
  - `buildPayload keeps card for reminder, drops it for replied`; `isPayload accepts card on a reminder`
  - `closeCardsNotIn closes only card reminders whose card is missing; chat and none untouched; changed once`
  - `reminders:add accepts an open card; refuses a done or unknown card with 'That card is done or gone'`; `accepts via message and card`
  - `sweep closes reminders of a card an agent ticked` (wire a real `TodoService` over a temp store, tick the card as an agent, await the sweep: the reminder is `target-closed`)
  - `sweep failure is logged, onChanged still broadcasts`
  - `two board changes during one sweep cause exactly one more sweep`
  - `recover-time sweep closes reminders of missing cards`
  - `reminder for a card target carries card and no inbox`
  - `clickUrl of a card reminder opens /todos/<id>`; `desktopNotice of a card reminder opens the card`
- [ ] **Step 2: Run them and see them fail.** `npx vitest run --project shared --project backend --project frontend -t "card"`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Check.** `npm run typecheck && npm run build:server`, and `npx eslint` on the changed src files. Do not
  commit.

---

### Task 2: The preset menu, Remind me about this on messages, and the message chip

**Files:**
- Modify: `zumi-bot-server/frontend/src/state/reminders.ts`. Add:
  - `messageReminderText(text: string): string`, following the Global Constraints default;
  - `presetRest(p: SnoozePreset, text: string): string` (`SNOOZE_PHRASES[p] + ' ' + text`);
  - `remindersByItem(list: readonly Reminder[], chatId: string): Map<string, Reminder>` (open reminders on that chat's
    items, the soonest per item);
  - `cardReminder(list: readonly Reminder[], cardId: string): Reminder | null` (the soonest open one).
- Create: `zumi-bot-server/frontend/src/components/RemindMenu.tsx`. A popover with the five preset buttons
  (`remind-preset-<preset>`, with the `SNOOZE_LABELS` text) and a **Custom…** row (`remind-custom`). Custom is one input,
  taking time words only, with the `remindPreview('/remind ' + value + ' x')` time line under it; Enter adds.
  - Props: `{ text: string; target: ReminderTarget; via: 'message' | 'card'; onDone(): void; anchor }`. Shape `anchor` the
    same way the reaction picker positions itself.
  - It calls `api.reminders.add({ text: presetRest(p, text) | value + ' ' + text, target, via, timeZone: browserZone() })`.
  - An error shows inline in the menu. The menu stays open on error and closes on success.
  - One request at a time: buttons are disabled while one is in flight.
  - Use `useDismiss` and `useFitInViewport`, as the reaction picker in `MessageActions.tsx` does.
- Modify: `zumi-bot-server/frontend/src/components/MessageActions.tsx`. Add a bell button
  (`data-testid="remind-button"`, `aria-label="Remind me about this"`, `data-tip` the same) to `MessageActions` and to
  `UserMessageActions`, shown only when an `onRemind?: () => void` prop is given. It opens `RemindMenu` with
  `messageReminderText(text)` and `{kind:'chat', chatId, itemId}`.
- Modify: `zumi-bot-server/frontend/src/components/MessageList.tsx`:
  - pass `onRemind` (absent in read-only views, the island popup, and fleet foreign views);
  - under a message with an open reminder, render a chip `data-testid="message-reminder"`, `⏰ <reminderWhen(...)>`;
  - a click on the chip opens the Inbox with the Reminders filter, through an `onOpenReminders` prop.
- Modify: `zumi-bot-server/frontend/src/App.tsx`. Pass `remindersByItem(reminders.list, chatId)` into the chat view, and
  `onOpenReminders`, which opens the Inbox with its filter set to `reminders`. If `InboxPage` has no way to take an opening
  filter, add an optional `openFilter` request prop shaped like `showRequest` (`{filter, n}`) that `InboxPage` applies once.
  Keep the logic in `state/inbox.ts` (`filterOnOpen`).
- Modify: the stylesheet that holds `.msg-actions` (find it with `grep -rln "msg-actions" frontend/src/styles`), adding the
  chip and menu styles there.
- Test: `zumi-bot-server/frontend/tests/reminders.test.ts` and `inbox.test.ts`.

**Interfaces:**
- Consumes: `SNOOZE_PHRASES` (Task 1) and `api.reminders.add`, which takes `via: 'message' | 'card'` once Task 1 has
  widened it. Widen the frontend `ZumiBotApi` type in `shared/src/types.ts` (the `via` union) if Task 1 did not.
- Produces:
  - `RemindMenu`;
  - `messageReminderText`, `presetRest`, `remindersByItem`, `cardReminder`;
  - the Inbox `openFilter` request, if added.

- [ ] **Step 1: Write the failing tests**
  - `messageReminderText: first non-empty line; cut at 300; "Check this message" for empty or whitespace`
  - `presetRest('tomorrow', 'x') === 'tomorrow 9am x'`, and `parseRemind` of each preset's rest reads as expected (the
    `tomorrow` preset gives 09:00 local)
  - `remindersByItem keeps open reminders on that chat's items, soonest per item; skips done, other chats, none and card targets`
  - `cardReminder returns the soonest open one or null`
  - `filterOnOpen honours an openFilter request` (if added)
- [ ] **Step 2: Run them and see them fail.** `npx vitest run --project frontend`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run --project frontend && npm run typecheck && npm run build:server`.
- [ ] **Step 5: Check.** `npx eslint` on the changed src files. Do not commit.

---

### Task 3: The card bell

**Files:**
- Modify: `zumi-bot-server/frontend/src/components/TodoCard.tsx`, and whatever threads props into it (`TodoBoard.tsx`,
  `TodoGrid.tsx`, `TodosPanel.tsx`; follow the existing props):
  - A card with no open reminder shows a bell button (`data-testid="card-remind"`, `aria-label="Remind me about this card"`)
    in the card's action row. It opens `RemindMenu` with the card title and `{kind:'card', id}`, `via: 'card'`.
  - A card with an open reminder shows a chip (`data-testid="card-reminder"`) `⏰ <reminderWhen(...)>`, with the class
    `card-reminder due` once fired, styled red with the existing error color token.
  - A click on the chip opens a small menu: the five presets as **Snooze** when fired, or **Move** when not
    (`card-reminder-preset-<preset>`, which calls `reminders.snooze`); **Done** (`card-reminder-done`); **Cancel**
    (`card-reminder-cancel`). Errors show inline. There is one request at a time.
  - Done and removed cards show neither the bell nor the chip.
- Modify: `zumi-bot-server/frontend/src/App.tsx`. Pass the reminders list into the board views.
- Modify: `zumi-bot-server/frontend/src/components/InboxReminder.tsx` and `InboxReminders.tsx`. **Open** also shows for a
  card target and opens `todosPath(card id)`, the way the app opens a card today.
- Modify: `zumi-bot-server/frontend/src/state/reminders.ts`. Add
  `cardReminderView(r: Reminder | null, now: number, tz: string): { kind: 'none' } | { kind: 'set'; label: string; due: boolean }`.
- Test: `zumi-bot-server/frontend/tests/reminders.test.ts`.

**Interfaces:**
- Consumes: `RemindMenu`, `cardReminder`, `reminderWhen` and `SNOOZE_LABELS` (Task 2 and Phase 1); `api.reminders.snooze`,
  `done` and `cancel`.

- [ ] **Step 1: Write the failing tests**
  - `cardReminderView: none for null; set with label and due=false before firing; due=true after`
- [ ] **Step 2: Run them and see them fail.** `npx vitest run --project frontend`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run --project frontend && npm run typecheck && npm run build:server`.
- [ ] **Step 5: Check.** `npx eslint` on the changed src files. Do not commit.

---

### Task 4: Command palette entries, docs, and the e2e check

**Files:**
- Modify: `zumi-bot-server/frontend/src/state/commandPalette.ts`:
  - add the `PaletteAction`s `'new-reminder'` (label `New reminder`, keywords `remind reminder alarm later ping`, icon
    `bell`) and `'show-reminders'` (label `Show reminders`, keywords `remind reminders upcoming due`, icon `bell`);
  - both go in the `create` group as the other actions do. Check that `PaletteGroup` and the icon map know `bell`; it is
    already used by the Notifications settings row.
- Modify: `zumi-bot-server/frontend/src/App.tsx`, where palette actions are handled:
  - `show-reminders` opens the Inbox with the `reminders` filter (Task 2's `openFilter`);
  - `new-reminder` does the same and focuses the New reminder box. Add a `focusNew` flag to the request, applied once by
    `InboxReminders` (`autoFocus` on the `reminder-new` input when it is asked for).
- Modify: `docs/architecture/reminders.md`:
  - add a Phase 2 section: card targets and the sweep (coalesced, after every board change and once after recover), the
    `card` payload field, the message menu and chip, the card bell, and the palette entries;
  - update the "what later phases add" list.
- Modify: `docs/architecture/todos.md` (one short paragraph on the card bell and that a done or removed card closes its
  reminders), `docs/architecture/notifications.md` (the `card` payload field, which a click opens) and
  `docs/architecture/ui.md` (the message actions' bell and the two palette entries).
- Modify: `zumi-bot-docs/src/content/docs/projects/reminders.md` (setting a reminder from a message and from a card, and
  the palette), plus a link from the to-dos user page only if it is a new line in a page you are already allowed to edit.
  `todos-and-board.mdx` is committed now, so a one-line link is fine.
- Modify: `zumi-bot-server/e2e/reminders.e2e.mjs`. Add one step: on a seeded chat's message, open `remind-button`, click
  `remind-preset-20m`, and see `message-reminder` appear under that message. Read `docs/architecture/e2e.md` for how the
  suite seeds a chat with the fake claude.
- Test: `zumi-bot-server/frontend/tests/commandPalette.test.ts` (the two actions are listed and found by "remind") and
  `shared/tests/repoDocs.test.ts`.

- [ ] **Step 1: Write the failing palette test.**
- [ ] **Step 2: Implement the palette actions and docs.**
- [ ] **Step 3: Run** `npm test && npm run typecheck && npm run build:server`, then `npm run e2e:reminders` (it waits
  about a minute; kill nothing that is not yours; check no Chrome or server process is left).
- [ ] **Step 4: Check.** `npx eslint` on the changed src files. Do not commit.
