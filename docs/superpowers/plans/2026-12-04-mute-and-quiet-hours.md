# Mute, Quiet Hours and Quiet Night Shift Chats Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the user mute a chat or room, set a synced quiet-hours window that sends one summary at its end, and keep Night Shift chats silent until their report is filed.

**Architecture:** All three are filters in `NotifyService` (`backend/src/core/notify/notifyService.ts`), on the one path devices and channel targets share. Quiet hours block delivery during a daily window (window math shared with Night Shift) and a timer builds one summary per device/target from current state at the window's end; only "last summary sent" is stored. Mute is `ChatMeta.muted`; shift silence asks `NightShift.inShift`.

**Tech Stack:** TypeScript, Node (backend), React 19 (frontend), vitest. npm workspaces, Node >= 22.

**Spec:** `docs/superpowers/specs/2026-12-04-mute-and-quiet-hours-design.md` (read it; where this plan and the spec differ, ask).

## Global Constraints

- **Never commit.** The user commits by hand. Each task ends at "verify", not at a commit.
- A payload never carries prompt, reply, tool input, answer or path text; the summary carries counts and at most one chat title.
- `reminder`, `workflow` (Notify step) and `test` are never blocked by quiet hours, mute or shift silence. A reminder for a muted chat still fires.
- Muted and shift chats keep in-app signals: unread dots, tab count, waiting chime. Only push, desktop `notify:show` and channel sends stop.
- Mute and shift silence do not change `pending`/`asking` bookkeeping in `NotifyService` (only delivery).
- Zone: `capsTimeZone()` (`wiring/caps.ts`), never a stored zone.
- `quiet-hours.json` syncs newest-wins; `quiet-summary.json` never syncs.
- Device `quietHours` and channel `quietHours` default **on**; an old record or old `channels.json` reads them as on.
- New API method = `ZumiBotApi` in `shared/src/types.ts` + its area handler (args checked with `rpc/args.ts`) + `frontend/src/net/api.ts`.
- Dependencies stay pinned; no new dependency.
- Comments are short and say why. Secrets/endpoints never in logs.
- Each area doc touched is updated in the same task; `CLAUDE.md` gets no feature detail (16 KB cap).

## Review Focus

1. **Restart after the window ends, before the timer fired:** start-up sends the summary exactly once (`lastSummaryAt < windowEnd`), and never a second time on a later restart. Task 6 test `sends a missed summary once after a restart`.
2. **Window crossing midnight on a non-chosen day:** a window that starts Friday 23:00 covers Saturday 03:00 even if Saturday is not in `days`. Task 1 test `belongs to the weekday it starts on`.
3. **Quiet hours disabled or no device follows:** no timer work, no summary, nothing blocked. Task 5 test `disabled quiet hours block nothing`; Task 6 `no summary when nobody follows`.
4. **Presence-held event released inside the window:** dropped, not delivered at release. Task 5 test `a held event released inside the window is not sent`.
5. **Chat removed or muted after it replied but before the window ends:** not counted in the summary. Task 6 test `excludes chats muted or removed since`.

---

### Task 1: Shared daily window helper

**Files:**
- Create: `zumi-bot-server/shared/src/dailyWindow.ts`
- Modify: `zumi-bot-server/shared/src/nightShift.ts:134-155` (`currentWindow`, `nextWindowStart` delegate)
- Test: `zumi-bot-server/shared/tests/dailyWindow.test.ts`

**Interfaces:**
- Produces:
  - `export interface DailyWindow { start: string; end: string; days: number[] }` (HH:MM; `days` = weekday the window starts on, 0 = Sunday)
  - `currentDailyWindow(w: DailyWindow, tz: string, now: number): { start: number; end: number } | null`
  - `nextDailyStart(w: DailyWindow, tz: string, now: number): number | null`
  - `lastDailyWindow(w: DailyWindow, tz: string, now: number): { start: number; end: number } | null` — the most recent window whose end is `<= now`, looking back at most 48 h; null if none.

- [ ] **Step 1: Write failing tests** in `dailyWindow.test.ts` (use `Europe/Berlin` and `UTC` like `nightShift.test.ts:90-130`):
  - `inside a window crossing midnight`: `{start:'23:00',end:'07:00',days:[0..6]}` at 03:00 → window 23:00 prev day → 07:00.
  - `belongs to the weekday it starts on`: `days:[5]` (Friday), Saturday 03:00 → inside; Saturday 23:30 → null.
  - `end equal to start is a 24 h window`.
  - `lastDailyWindow after the end`: at 07:05 → `{start: prev 23:00, end: 07:00}`; at 06:59 (inside tonight's) → yesterday's window ending 07:00 yesterday; with `days` empty of the last two days → null.
  - `invalid tz is null` for all three.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/shared/tests/dailyWindow.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement** by moving the body of `currentWindow` into `currentDailyWindow` (reading `w.days` for `nights`) and adding `lastDailyWindow` with the same bounded `nextRun` walk. Make `currentWindow(s, tz, now)` = `currentDailyWindow({start:s.start,end:s.end,days:s.nights}, tz, now)`; same for `nextWindowStart`.
- [ ] **Step 4: Run** `npx vitest run zumi-bot-server/shared` → PASS, including the unchanged `nightShift.test.ts`.

### Task 2: Mute a chat or room

**Files:**
- Modify: `shared/src/types.ts` (`ChatMeta.muted?: true`; `ZumiBotApi.chats.setMuted(chatId: string, on: boolean): Promise<ChatMeta>`)
- Modify: `backend/src/rpc/handlers/chatsHandlers.ts` (new `'chats:setMuted'` beside `'chats:archive'` ~line 554)
- Modify: `frontend/src/net/api.ts` (mapping)
- Modify: `backend/src/core/notify/notifyService.ts` (`deliver` and `spendCap` drop muted chats)
- Modify: `frontend/src/components/Sidebar.tsx` (row menu item near "Rename with AI" ~line 1287; bell-off mark), room menu where rooms get their menu, `frontend/src/styles/sidebar.css`
- Test: `backend/tests/rpc/` (the chats handler test file that covers `chats:archive`), `backend/tests/core/notifyService.test.ts`

**Interfaces:**
- Produces: `ChatMeta.muted?: true` (absent = not muted). `chats:setMuted(chatId, on)` → patched meta, pushed as `{kind:'meta'}`.

- [ ] **Step 1: Failing tests.**
  - Handler: `setMuted true sets muted and pushes meta`; `setMuted false removes the key` (not `muted: false`); `unknown chat throws "Chat not found: <id>"`; non-boolean `on` is rejected by `bool()`.
  - NotifyService: `a muted chat's replied, error and waiting reach no device and no target`; `a muted chat's spend-cap notice is not sent`; `a reminder for a muted chat still goes out`; `unmuting: a waiting still pending is not re-sent` (pending count unchanged, no emit).
- [ ] **Step 2: Run** `npx vitest run --project backend -t "muted"` → FAIL.
- [ ] **Step 3: Implement.** Handler mirrors `chats:archive` with `chats.patchInPlace`; muted false deletes the key. In `NotifyService.deliver`, after `view()` loads the chat, return when `chat.muted` (carry `muted` on `View`). In `spendCap`, when `o.chatId !== null`, load the meta and return if muted. Sidebar: menu label `Mute notifications` / `Unmute notifications`; a muted row shows a bell-off icon with `aria-label="Muted"` after the title.
- [ ] **Step 4: Run** `npx vitest run --project backend -t "muted"` and `npm run typecheck` → PASS.

### Task 3: Night Shift chats stay silent

**Files:**
- Modify: `backend/src/core/nightShift/nightShift.ts` (public `inShift`)
- Modify: `backend/src/core/notify/notifyService.ts` (`NotifyServiceDeps.inShift?`; slot setter)
- Modify: `backend/src/wiring/notify.ts` (late slot `setInShift`), `backend/src/wiring/nightShift.ts` (call it after building `NightShift`)
- Test: `backend/tests/core/nightShift/` (the main NightShift test), `backend/tests/core/notifyService.test.ts`

**Interfaces:**
- Produces: `NightShift.inShift(chatId: string): boolean` — true when any shift with `reportAt === null` (open or unfiled, including Start now) has the chat in `chatsOf(r)` or in the ids `sendOf` recorded for it. `NotifyServiceDeps.inShift?(chatId: string): boolean`. `wireNotify` returns `setInShift(fn: (chatId: string) => boolean)`.

- [ ] **Step 1: Failing tests.**
  - NightShift: `inShift is true for a card chat of the open shift`; `true for a chat of an ended, unfiled shift`; `false once the report is filed`; `true from the first send` (before `chatIds` is stored, via the `sendOf` record).
  - NotifyService: `a shift chat's replied/waiting/error reach no device and no target`; `after inShift turns false the next reply is sent`; `the shift's own spend-cap notice (chatId null) still goes out`.
- [ ] **Step 2: Run** `npx vitest run --project backend -t "inShift|shift chat"` → FAIL.
- [ ] **Step 3: Implement.** In `deliver` (and the chat branch of `spendCap`), return when `this.d.inShift?.(ev.chatId)`. Wiring: notify is built first, so `wireNotify` keeps `let inShift: ((id) => boolean) | null` and passes `inShift: (id) => inShift?.(id) ?? false`.
- [ ] **Step 4: Run** the same tests and `npx vitest run --project backend zumi-bot-server/backend/tests/core/nightShift` → PASS.

### Task 4: Quiet hours settings, follows switches, sync

**Files:**
- Create: `backend/src/core/notify/quietStore.ts`
- Modify: `shared/src/notify.ts` (types below; `DeviceSummary.followsQuiet`)
- Modify: `backend/src/core/notify/notifyStore.ts` (`DeviceRecord.quietHours?: false`; absent = follows)
- Modify: `backend/src/core/channels/channelStore.ts` (`ChannelSettings.quietHours: boolean`, default true, read field by field), `channelService.ts` (`setQuietHours`)
- Modify: `shared/src/types.ts` (`ZumiBotApi.notify.quietHours(): Promise<QuietHoursSettings>`, `notify.setQuietHours(s: QuietHoursInput): Promise<QuietHoursSettings>`, `notify.setFollowsQuiet(deviceId: string, on: boolean): Promise<NotifyStatus>`, `channels.setQuietHours(platform, on: boolean): Promise<void>`)
- Modify: `backend/src/rpc/handlers/notifyHandlers.ts`, the channels handler, `frontend/src/net/api.ts`
- Modify: `deploy/sync.mjs:84` (`NEWEST_WINS` gains `'quiet-hours.json'`)
- Test: `backend/tests/core/quietStore.test.ts`, `backend/tests/core/notifyStore.test.ts`, the channel store test, the sync file-list test if one exists (`grep -rl NEWEST_WINS zumi-bot-server`)

**Interfaces:**
- Produces (in `shared/src/notify.ts`):
  - `export interface QuietHoursSettings extends DailyWindow { enabled: boolean; updatedAt: number }`
  - `export type QuietHoursInput = Omit<QuietHoursSettings, 'updatedAt'>`
  - `export const DEFAULT_QUIET_HOURS: QuietHoursSettings = { enabled: false, start: '23:00', end: '07:00', days: [0,1,2,3,4,5,6], updatedAt: 0 }`
- Produces (`quietStore.ts`): `class QuietStore(dataDir)` with `settings(): Promise<QuietHoursSettings>`, `save(s: QuietHoursInput, now: number): Promise<QuietHoursSettings>`, `lastSummaryAt(): Promise<number>` (0 when none), `setLastSummaryAt(at: number): Promise<void>`. Files `quiet-hours.json` and `quiet-summary.json`, atomic writes, same `readJson` rule as `notifyStore.ts` (only ENOENT/SyntaxError = no data).

- [ ] **Step 1: Failing tests.**
  - QuietStore: `missing file reads as DEFAULT_QUIET_HOURS`; `damaged file reads as disabled`; `save stamps updatedAt`; `save rejects bad HH:MM, empty days, days outside 0–6` (handler validation may live here as `isQuietInput`); `lastSummaryAt is kept in quiet-summary.json, not quiet-hours.json`.
  - NotifyStore: `an old record without quietHours follows quiet hours`; DeviceSummary has `followsQuiet`.
  - ChannelStore: `an old channels.json reads quietHours as on`; `a bad value reads as on`.
  - Sync: `quiet-hours.json is newest-wins` and `quiet-summary.json is never copied`.
- [ ] **Step 2: Run** `npx vitest run --project backend -t "quiet"` → FAIL.
- [ ] **Step 3: Implement** the store, flags, handlers and mappings above. `setFollowsQuiet(id, true)` deletes the key; `false` stores `quietHours: false`. Saving settings broadcasts nothing new; the timer (Task 6) re-reads on save via a `changed()` callback.
- [ ] **Step 4: Run** `npx vitest run --project backend -t "quiet"` and `npm run typecheck` → PASS.

### Task 5: Block delivery during the window

**Files:**
- Modify: `backend/src/core/notify/notifyService.ts`, `backend/src/core/notify/decide.ts`
- Modify: `backend/src/wiring/notify.ts` (deps `quiet`)
- Test: `backend/tests/core/notifyDecide.test.ts`, `backend/tests/core/notifyService.test.ts`

**Interfaces:**
- Consumes: `currentDailyWindow` (Task 1), `QuietStore.settings` (Task 4), `capsTimeZone`.
- Produces:
  - `decide.ts`: `export function quietBlocks(kind: NotifyPayloadKind): boolean` — true for `waiting`, `replied`, `error`, `routine-failed`, `spend-cap`, `shift`; false for `quiet`, `reminder`, `workflow`, `test`, `paused`.
  - `NotifyServiceDeps.quietNow?(): Promise<{ start: number; end: number } | null>` — the current window when enabled, else null. Wired as settings + `capsTimeZone` + `currentDailyWindow`.

- [ ] **Step 1: Failing tests.**
  - `quietBlocks` table test over every `NOTIFY_KINDS` entry.
  - NotifyService: `inside the window a following device gets no replied`; `a device with quietHours false still gets it`; `a channel with quietHours off still gets it`; `reminder, workflow message and test pass inside the window`; `disabled quiet hours block nothing`; `a held event released inside the window is not sent`; `a shift report filed inside the window is not pushed to devices or channels`.
- [ ] **Step 2: Run** `npx vitest run --project backend -t "quiet|window"` → FAIL.
- [ ] **Step 3: Implement** one check in `deliverTo` (devices: `dev.quietHours !== false`) and one in `toTargets` (new `NotifyTarget.followsQuiet?(): Promise<boolean>`, absent = true; kept out of `ChannelNotifyToggles` because `isChannelToggles` checks an exact key set), both `if (quietBlocks(payload.kind) && await this.inQuiet())`. Cache `quietNow()` per event, not per device.
- [ ] **Step 4: Run** the same tests → PASS.

### Task 6: The summary at the window's end

**Files:**
- Create: `backend/src/core/notify/quietSummary.ts` (pure)
- Modify: `shared/src/notify.ts` (`'quiet'` in `NotifyPayloadKind` and `NOTIFY_KINDS`; `buildPayload` keeps `message` for `quiet`; `notifyText` case `quiet`)
- Modify: `backend/src/core/notify/notifyService.ts` (`quietEnded`), `backend/src/wiring/notify.ts` (timer + start-up check), `backend/src/core/nightShift/nightShift.ts` (expose filed reports since a time)
- Modify: `frontend/src/sw/clickTarget.ts`, `frontend/src/state/notifications.ts` (`desktopNotice`: `quiet` with `message` opens `inboxPath(message)`)
- Test: `backend/tests/core/quietSummary.test.ts`, `notifyService.test.ts`, `shared/tests/notify.test.ts`, the `clickTarget`/`notifications` frontend tests

**Interfaces:**
- Produces (`quietSummary.ts`):
  ```ts
  export interface QuietChat { id: string; title: string; replyAt?: number; seenAt?: number; mark?: UnreadMark; muted?: true; workflow?: unknown; asked?: unknown; routineErrored: boolean }
  export interface QuietInput {
    window: { start: number; end: number }
    waiting: { chatId: string; since: number }[]      // pending approvals + asking, live, plus card questions from to-do cards
    chats: QuietChat[]
    inShift: (chatId: string) => boolean
    reports: { id: string; at: number }[]              // filed inside the window and still new (isNewReportEntry)
    toggles: Pick<NotifyToggles, 'waiting' | 'replied' | 'nightShift'>
  }
  export interface QuietSummary { waiting: number; replies: number; report: string | null; target: { chatId: string } | { report: string } | null }
  export function buildQuietSummary(i: QuietInput): QuietSummary | null   // null when every count is zero
  export function quietBody(s: QuietSummary): string                        // "2 waiting · 3 replies · Night Shift report ready"
  ```
  Rules: waiting excludes muted/shift/removed; replies = `replyAt` in `[start, end)` && `isUnread` && not muted/shift/workflow/asked/routineErrored && not already waiting; each count zeroed where its toggle is off; target order: oldest waiting chat → report → newest reply chat. Singular forms: "1 waiting", "1 reply".
- Produces: `NotifyService.quietEnded(window: {start: number; end: number}): void`. Payload `{kind:'quiet', tag:'quiet:<end>', title:'While you were away', body: quietBody(s), chatId | message}`. Channels with `shiftReport` and a `report` in their summary get `t.shiftReport(...)` built live as in `shiftReport()`, then the counts without the report line.
- Wiring: timer at `lastDailyWindow`'s next end (`currentDailyWindow(...)?.end`, else next start + its end); on fire and at start-up: `w = lastDailyWindow(...)`; if `w && lastSummaryAt < w.end` → `setLastSummaryAt(w.end)` **then** `quietEnded(w)` (stamp first: a crash mid-send must not double-send). Re-arm on `QuietStore.save`. Timers `unref()`.

- [ ] **Step 1: Failing tests.**
  - `buildQuietSummary`: counts; `excludes chats muted or removed since`; shift chats excluded; workflow/asked/routine-errored replies excluded; a waiting chat not counted again as reply; toggle off zeroes its count; all zero → null; target order (3 cases).
  - `quietBody`: plural and singular, report line last, zero parts left out.
  - shared notify: `buildPayload keeps message for quiet`; `isPayload accepts quiet`; `notifyText(quiet)` returns title and body.
  - NotifyService: `quietEnded sends one quiet payload per following device`; `no summary when nobody follows`; `a channel with shiftReport gets the full report at the end`.
  - Wiring/timer (fake clock): `sends a missed summary once after a restart`; `does not send twice across two restarts`; `disabled: no timer`.
  - Frontend: `clickUrl(quiet with message)` → `/inbox/<id>`; with `chatId` → the chat's URL; `desktopNotice` same.
- [ ] **Step 2: Run** `npx vitest run -t "quiet"` → FAIL.
- [ ] **Step 3: Implement** as specified. `waiting` input: `NotifyService.state().pending` + `asking`, plus to-do items whose `task.chatId` has unanswered `questions` (inject `cardQuestionChats(): Promise<string[]>` from `TodoService` in wiring). `reports`: `NightShift` method `reportsFiledSince(at: number): {id; at}[]` filtered by `isNewReportEntry` with the Inbox `seenAt` from `workflowMessages`.
- [ ] **Step 4: Run** `npm test` → PASS. **Desktop shell:** `checkDesktopNotification` reads `NOTIFY_KINDS`, so nothing to change there; an old shell drops `quiet` (doc note in Task 8).

### Task 7: Settings, chat menu and Night Shift hint (UI)

**Files:**
- Modify: `frontend/src/components/NotificationsSettings.tsx` (Quiet hours section: switch, start, end, nights; reuse Night Shift panel's time/night controls; per-device "Follows quiet hours" switch)
- Modify: the channels settings component that calls `setNotify` (one "Follows quiet hours" switch per platform)
- Modify: `frontend/src/components/NightShiftPanel.tsx` (hint line)
- Create: `frontend/src/state/quietHours.ts`
- Test: `frontend/tests/state/quietHours.test.ts`

**Interfaces:**
- Produces: `quietCoversShift(q: QuietHoursSettings, ns: NightShiftSettings): boolean` — true when `q.enabled` and every chosen night's shift window lies inside a quiet window (same zone, compare minutes-of-week). The panel shows, when Night Shift is enabled and this is false: **"Shift chats stay quiet; other chats may still notify overnight. Set quiet hours →"** (link opens Settings › Notifications).

- [ ] **Step 1: Failing tests:** `quietCoversShift` — disabled → false; 23:00–07:00 covers 01:00–07:00 → true; 00:00–06:00 vs 01:00–07:00 → false; a shift night missing from `days` → false; midnight-crossing on both.
- [ ] **Step 2: Run** `npx vitest run --project frontend -t "quietCoversShift"` → FAIL.
- [ ] **Step 3: Implement** the helper and the UI. Save errors show inline, as the Night Shift panel does.
- [ ] **Step 4: Run** `npm test && npm run typecheck && npm run lint` → PASS. Then run the app (`run` skill) and check: mute a chat from its menu and see the mark; set quiet hours and reload (they persist); the Night Shift hint shows and hides.

### Task 8: Docs

**Files:**
- Modify: `docs/architecture/notifications.md` (mute, shift silence, quiet hours, `quiet` kind, old-shell note), `night-shift.md` (chats silent until filed), `data.md` (`quiet-hours.json`, `quiet-summary.json`, `ChatMeta.muted`), `deploy-and-sync.md` (synced/unsynced), `channels.md` (switch)
- Modify: `zumi-bot-docs/src/content/docs/automation/night-shift.mdx`, `get-started/phone.md` (or the page that documents notification settings: `grep -rl "Settings › Notifications" zumi-bot-docs`)
- Modify: `docs/superpowers/specs/2026-10-31-notifications-design.md:20` (strike the line, point to the new spec)

- [ ] **Step 1:** Write the doc changes; keep each fact in one place.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/shared/tests/repoDocs.test.ts` → PASS (CLAUDE.md size, doc links).
- [ ] **Step 3:** Hand over to the user with the list of changed files. Do not commit.
