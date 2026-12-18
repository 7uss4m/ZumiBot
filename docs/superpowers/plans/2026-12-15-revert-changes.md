# Revert Changes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One click reverts every file an agent reply (and every later reply) changed, with a preview first, skipping files changed since; reverts are recorded so they chain, and the agent is told.

**Architecture:** Pure logic in `shared` (`fileRevert.ts`: turns, plan, button state) on top of the existing `restorePlan`. The server (`core/files/revertFiles.ts`) runs preview and revert under a chat claim, reusing a check-and-put helper extracted from `restoreFile.ts`, and records each revert (and each single-file Restore) as a `reverted` notice item carrying `FileChange`s, which `listChatFiles` turns into steps. The next prompt of each agent gets a one-line note listing reverted files.

**Tech Stack:** TypeScript, Node, vitest, React 19.

**Spec:** `docs/superpowers/specs/2026-12-15-revert-changes-design.md`

## Global Constraints

- Paths are relative to `zumi-bot-server/` unless they start with `docs/` or `zumi-bot-docs/`.
- Never commit unless the user asks (user's CLAUDE.md). Commit steps below are skipped until then.
- Paths and snapshot ids come only from the chat's stored items, never from the client. The client sends `chatId`, `fromItemId`, `paths`; `paths` only filters the server's own plan.
- Never write while the chat runs: take `ChatService.claim(chatId)` for the whole revert (it throws when running → `RESTORE_REFUSALS.running`), `release` in `finally`.
- Skip, never overwrite: a file is written only if its disk sha256 equals the plan's `expect.id` (or is absent for `{absent: true}`).
- Logs carry error codes only, never paths or contents.
- Refusal and skip texts reuse `RESTORE_REFUSALS`; new user-facing copy is exactly as written in this plan.
- `docs/architecture/files-panel.md` stays under 16 KB (`repoDocs.test.ts`).
- After each task: `npm run typecheck` and `npm test` pass.

## Review Focus

1. **A reply whose files were partly edited by hand since** — preview shows those rows as skipped ("The file was changed since. Nothing was restored."), revert writes only the rest. Test in Task 3.
2. **Revert, then Revert to here on an earlier reply** — second revert writes every file (no false "changed since"). Test in Task 2 (plan) and Task 3 (disk).
3. **A file the reply created** — goes to Trash; a later "Revert to here" expects it absent, not changed. Test in Task 3.
4. **Chat starts running between preview and confirm** — revert refuses whole, writes nothing, adds no item. Test in Task 3.
5. **Room with interleaved members** — reverting member X's turn includes member Y's changes made after X's turn started, not before. Test in Task 2.

---

### Task 1: `reverted` notice carries file changes

**Files:**
- Modify: `shared/src/types.ts` (add `'reverted'` to `NoticeKind`, `NOTICE_TEXT.reverted`, `changes?` and `shown?` on the notice variant)
- Modify: `shared/src/chatFiles.ts` (`listChatFiles` reads notice changes)
- Test: `shared/tests/chatFiles.test.ts`

**Interfaces:**
- Produces: notice item `{ type: 'notice'; kind: 'reverted'; text: string; changes?: FileChange[]; shown?: string[]; ... }` (`shown`: the reverted files as `shownPath` gives them, set by the server since shared has no cwd/home at note time). `NOTICE_TEXT.reverted = 'Files were reverted.'` (stand-in; each carries its own text, like `worktree`). Steps from it have no `agent` and `itemId` = the notice id.

- [ ] **Step 1: Failing test** `it('a reverted notice adds its changes as steps, with no agent')`: items = tool item with change `{id:'c1', path:'/w/a', before:'b0', after:'a1', ts:1}` by agent `dev`, then notice `{kind:'reverted', id:'n1', ts:2, changes:[{id:'r1', path:'/w/a', op:'update', before:'a1', after:'b0', ts:2, patch:null}]}`. Expect `changed[0].changes.map(s => [s.id, s.itemId, s.agent])` toEqual `[['c1', <tool id>, 'dev'], ['r1', 'n1', undefined]]`.
- [ ] **Step 2: Run** `npx vitest run shared/tests/chatFiles.test.ts` — FAIL.
- [ ] **Step 3: Implement** the type changes and, in `listChatFiles`, an `else if (item.type === 'notice' && item.changes)` branch adding steps like the tool branch with `agent: undefined`. Check every `switch` on `NoticeKind` (`npm run typecheck` finds them); catch-up and seeds treat `reverted` like `worktree`.
- [ ] **Step 4: Run** tests and typecheck — PASS.
- [ ] **Step 5: Commit** (only if asked).

### Task 2: Pure revert logic

**Files:**
- Create: `shared/src/fileRevert.ts`
- Test: `shared/tests/fileRevert.test.ts`

**Interfaces:**
- Consumes: `restorePlan`, `RestorePlan`, `RestoreRefusal` (`shared/src/fileRestore.ts`); `ChatFileList` (`shared/src/files.ts`).
- Produces:
  - `interface ReplyTurn { endItemId: string; agent?: string; anchorIndex: number; endIndex: number }`
  - `replyTurns(items: readonly ChatItem[]): ReplyTurn[]` — one per item with `end`. `anchorIndex` = index of the first item after the same agent's previous `end` item (or index 0) whose `agent` equals this turn's agent (single chat: both undefined match).
  - `interface RevertRow { path: string; shown: string; agent?: string; plan: RestorePlan | null; refused?: RestoreRefusal; fromId: string; toId: string }`
  - `interface RevertPlan { rows: RevertRow[]; laterReplies: number; ranCommands: boolean; askedAgents: string[] }`
  - `revertPlan(items: readonly ChatItem[], files: ChatFileList, fromItemId: string): RevertPlan | null` — `fromItemId` is a turn's `endItemId`, or `'*'` for "before all changes" (anchor 0; Files panel). Null when `fromItemId` names no turn.
  - `type ReplyRevertState = 'none' | 'revert' | 'revertToHere' | 'reverted'`
  - `replyRevertState(items: readonly ChatItem[], files: ChatFileList, endItemId: string): ReplyRevertState`
  - `revertNote(items: readonly ChatItem[], agent?: string): string | null`

**Rules the tests pin:**
- Row per file with ≥1 step whose item index ≥ anchor (index from `items.findIndex(it => it.id === step.itemId)`). `fromId` = first such step, `toId` = file's last step; `plan`/`refused` from `restorePlan`. `agent` = agent of the first such step.
- `laterReplies` = turns after this one (by `endIndex`) that have ≥1 changed-file step.
- `ranCommands` = any `tool` item named `Bash` at index ≥ anchor. `askedAgents` = distinct `input.agent` strings of tool items where `isAskTool(name)` (`shared/src/agentAsk.ts`) at index ≥ anchor.
- `replyRevertState`: `'none'` if the turn's own range (anchor..endIndex) has no change steps. `'reverted'` if for every file changed in that range, the file's last step comes from a `reverted` notice and its after equals the `before` of the file's first step in the range (or the first step is a `create` and the last step's `why.after === 'deleted'`). Else `'revert'` when no later turn has change steps, `'revertToHere'` otherwise.
- `revertNote(items, agent)`: the `reverted` notices after the last item with `end` whose agent equals `agent` (or after index 0 when none). Null when none. Else exactly: `The user reverted these files since your last reply; read them again before editing: <paths>.` where `<paths>` = the notices' `shown` lists joined with `, `, de-duplicated, in order.

- [ ] **Step 1: Failing tests** in `fileRevert.test.ts`:
  - `replyTurns: room anchors at the member's first item after its previous end` — items `[u1, A1(agent a), B1(agent b), A2(a, end), B2(b, end)]` → turn for `B2` has `anchorIndex` 2.
  - `revertPlan: last reply reverts its files; earlier steps stay` — file with steps s1 (turn 1), s2 (turn 2); `revertPlan(..., end2)` row `fromId:'s2', toId:'s2'`.
  - `revertPlan: revert to here includes later replies and counts them` — from turn 1 → `fromId:'s1', toId:'s2'`, `laterReplies: 1`.
  - `revertPlan: room includes the other member's later changes only` (Review Focus 5) — B's change before A's anchor not in rows; after it, in rows with `agent:'b'`.
  - `revertPlan: chains after a recorded revert` (Review Focus 2) — steps s1 (turn1, b0→a1), s2 (turn2, a1→a2), revert notice r1 (a2→a1); from turn 1 → plan `{expect:{id:'a1'}, put:{id:'b0'}}`.
  - `revertPlan: flags Bash and asked agents` — `ranCommands: true`, `askedAgents: ['reviewer']`.
  - `replyRevertState: none / revert / revertToHere / reverted` — one case each; `reverted` after a revert notice back to the turn's before; a created file reverted to deleted counts.
  - `revertNote: lists files reverted since this agent's last reply, null otherwise` — expect the exact sentence above.
- [ ] **Step 2: Run** `npx vitest run shared/tests/fileRevert.test.ts` — FAIL.
- [ ] **Step 3: Implement** the functions above in `shared/src/fileRevert.ts` (no `node:` imports; shared runs in the browser).
- [ ] **Step 4: Run** tests and typecheck — PASS.
- [ ] **Step 5: Commit** (only if asked).

### Task 3: Server: preview, revert, recording

**Files:**
- Modify: `backend/src/core/files/restoreFile.ts` (extract helper; record a notice)
- Create: `backend/src/core/files/revertFiles.ts`
- Modify: `backend/src/core/chat/chatService.ts` only if `claim`/`release` need exporting through a narrow type (use `Pick<ChatService, 'claim' | 'release'>`)
- Test: `backend/tests/core/restoreFile.test.ts`, create `backend/tests/core/revertFiles.test.ts`

**Interfaces:**
- Consumes: `revertPlan`, `RevertRow`, `RevertPlan` (Task 2); notice `reverted` with `changes`, `shown` (Task 1).
- Produces:
  - `applyPlan(d: ApplyDeps, chatId: string, path: string, plan: RestorePlan): Promise<{ done: 'written' | 'trashed' | 'unchanged' } | { skipped: RestoreRefusal }>` in `restoreFile.ts` — the existing hash check + write/trash, returning `changed`/`failed`/`noBefore` as `skipped` instead of throwing.
  - `revertChange(path: string, plan: RestorePlan, done: 'written' | 'trashed', now: number, id: string): FileChange` — written: `{op:'update', before: expect.id, after: put.id}` (expect absent → `{op:'create', before:null, after: put.id}`); trashed: `{op:'update', before: expect.id, after:null, why:{after:'deleted'}}`. `patch: null`.
  - `RestoreDeps` gains `claim(chatId): { release(): void }` (throws when running) and `record(chatId: string, notice: Extract<ChatItem, {type:'notice'}>): Promise<void>` (append under the store's write lock, then push `items`).
  - `previewRevert(d: RestoreDeps, chatId: string, fromItemId: string): Promise<RevertPreview>` where `interface RevertPreview { rows: (RevertRow & { status: 'revert' | 'trash' | 'skip'; reason?: string })[]; laterReplies: number; ranCommands: boolean; askedAgents: string[] }` — `skip` rows: `refused` from the plan, or a disk check that fails (`RESTORE_REFUSALS.changed`). `reason` = the `RESTORE_REFUSALS` sentence.
  - `revertFiles(d: RestoreDeps, chatId: string, fromItemId: string, paths: string[]): Promise<{ written: number; trashed: number; skipped: { path: string; reason: string }[] }>`.

**Recorded notice text** (exact): `Reverted N file(s) to before this reply.` with ` K skipped.` appended when K > 0; for `'*'`: `Reverted N file(s) to before all changes.`; for single-file Restore: `Restored <shown path>.` Pluralize "file"/"files" by N. No notice when nothing was written or trashed.

- [ ] **Step 1: Failing tests** in `revertFiles.test.ts` (temp dir, real `SnapshotStore`, fake `claim`/`record`/`trash`):
  - `reverts every file of the last reply and records one notice` — two files back to before; one `record` call with two `changes`, `shown` both paths.
  - `skips a file edited since and still reverts the rest` (Review Focus 1) — `skipped[0].reason === RESTORE_REFUSALS.changed`; that file's bytes untouched.
  - `a created file goes to the Trash and a later revert expects it absent` (Review Focus 3) — trash called; recorded change has `why.after === 'deleted'`; a second `previewRevert` from an earlier turn marks it `revert`, not `skip`.
  - `revert then revert to here writes every file` (Review Focus 2).
  - `refuses whole while running` (Review Focus 4) — `claim` throws → rejects with `RESTORE_REFUSALS.running`; no write, no `record`.
  - `paths only filter the server's own plan` — a path not in the plan is ignored.
  - `preview reads disk: a hand-edited file shows as skip`.
- [ ] **Step 2: Failing test** in `restoreFile.test.ts`: `records a Restored notice`.
- [ ] **Step 3: Run** `npx vitest run backend/tests/core/revertFiles.test.ts backend/tests/core/restoreFile.test.ts` — FAIL.
- [ ] **Step 4: Implement** `applyPlan` (refactor `restoreFile` onto it; its throw-on-refusal behaviour stays), `revertChange`, `previewRevert`, `revertFiles`. Both take `claim` for their whole body (preview too, so it reads a still disk; it releases before returning). Record after all writes, one notice per call.
- [ ] **Step 5: Run** both files — PASS; full `npm test`.
- [ ] **Step 6: Commit** (only if asked).

### Task 4: RPC and wiring

**Files:**
- Modify: `shared/src/types.ts` (`ZumiBotApi.files`: `revertPreview(chatId, fromItemId): Promise<RevertPreview>`, `revert(chatId, fromItemId, paths): Promise<RevertResult>`; move `RevertPreview`/`RevertResult` types into `shared/src/fileRevert.ts` so the frontend can import them)
- Modify: `backend/src/rpc/handlers/filesHandlers.ts`, `backend/src/rpc/handlers/deps.ts`, `backend/src/app.ts` (deps: `claim` via `chatService.claim`/`release`, `record` via `chats.loadItems` + `saveItems` inside the claim + `feed`/push of `items`), `backend/src/rpc/embedGuard.ts` (add `files:revertPreview`, `files:revert` in every list where `files:restore` appears)
- Modify: `frontend/src/net/api.ts`
- Test: `backend/tests/http/` RPC test next to the existing `files:restore` one (find with `grep -rl "files:restore" backend/tests`)

**Interfaces:**
- Consumes: `previewRevert`, `revertFiles` (Task 3).
- Produces: RPC `files:revertPreview(chatId: string, fromItemId: string)`, `files:revert(chatId: string, fromItemId: string, paths: string[])`; args checked with `str` and a string-array check like `media:resolve`.

- [ ] **Step 1: Failing RPC test** `files:revert rejects non-string paths` and `files:revertPreview returns rows for a fixture chat`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** handlers, deps, wiring, api, embed guard.
- [ ] **Step 4: Run** test, typecheck, `npm run lint` — PASS.
- [ ] **Step 5: Commit** (only if asked).

### Task 5: Agent is told on its next turn

**Files:**
- Modify: the prompt builders that call `readAs` in `backend/src/core/chat/chatService.ts` and the room member prompt in `backend/src/core/chat/groupService.ts` / `groupPrompts.ts`; Codex and ACP turns go through the same builders (verify with `grep -rn "readAs(" backend/src`)
- Test: `backend/tests/core/chatService.test.ts` (or the prompt-builder test that already covers `handBack`), plus one room test

**Interfaces:**
- Consumes: `revertNote(items, agent)` (Task 2).

- [ ] **Step 1: Failing tests**: `a turn after a revert starts with the revert note`; `a room member gets the note once, then not again after its own reply`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement**: prepend `revertNote(items, agent)` + `\n\n` to the prompt text the turn sends (the user's bubble is unchanged). Room members that speak without a user message (moderator routing) get it in their member prompt the same way.
- [ ] **Step 4: Run** — PASS; full `npm test`.
- [ ] **Step 5: Commit** (only if asked).

### Task 6: UI: Revert action, preview dialog, Files panel selection

**Files:**
- Create: `frontend/src/state/revertDialog.ts` (pure: selection, button label)
- Create: `frontend/src/components/RevertDialog.tsx`
- Modify: `frontend/src/components/MessageActions.tsx` (Revert item), `frontend/src/components/MessageList.tsx` (pass state), the Files panel component that renders `restoreButton` (find with `grep -rl restoreButton frontend/src`) and `frontend/src/state/filesPanel.ts` (checkbox selection)
- Test: `frontend/tests/state/revertDialog.test.ts`

**Interfaces:**
- Consumes: `replyRevertState` (Task 2), `api.files.revertPreview` / `api.files.revert` (Task 4), `useChatFiles` list.
- Produces: `initialSelection(p: RevertPreview): Set<string>` (all non-skip paths); `confirmLabel(n: number): string` → `Revert 1 file` / `Revert N files`; `dialogTitle(fromItemId: string): string` → `Revert to before this reply?` or, for `'*'`, `Revert to before all changes?`; `laterLine(n: number): string | null` → `Includes 1 later reply.` / `Includes N later replies.`; `commandsLine = "This run also ran commands. Their changes can't be reverted here."`; `askedLine(name: string) = \`This reply asked ${name}; its changes can't be reverted here.\``.

**UI rules:**
- Reply action label by state: `revert` → `Revert`; `revertToHere` → `Revert to here`; `reverted` → disabled `Reverted`; `none` → hidden. Disabled while `meta.inFlight` with tooltip `RESTORE_REFUSALS.running`. Not shown in read-only A→B chats (same check that hides Edit there).
- Dialog: rows grouped as in the spec sketch; skip rows unticked, disabled, reason shown; trash rows say `goes to Trash (was created)`; in rooms each row shows its agent. Confirm disabled at 0 ticked. After confirm: toast `Reverted N file(s).` plus `K skipped.` when K > 0.
- Files panel: a checkbox per changed file and **Revert selected**, opening the same dialog with `fromItemId '*'` and the ticked paths as the initial selection.

- [ ] **Step 1: Failing tests** for every `revertDialog.ts` function with the exact strings above.
- [ ] **Step 2: Run** `npx vitest run frontend/tests/state/revertDialog.test.ts` — FAIL.
- [ ] **Step 3: Implement** state module, then components.
- [ ] **Step 4: Run** tests, typecheck, lint — PASS.
- [ ] **Step 5: Verify in the app** (`run` skill / preview): a chat with a fake-CLI turn that edits two files; Revert shows both, hand-edit one, preview shows it skipped, confirm, notice appears, reply shows `Reverted`. Screenshot.
- [ ] **Step 6: Commit** (only if asked).

### Task 7: Docs

**Files:**
- Modify: `docs/architecture/files-panel.md` (a **Revert** paragraph: `fileRevert.ts`, `revertFiles.ts`, `reverted` notices as steps, claim, note to the agent; keep under 16 KB)
- Modify: `zumi-bot-docs/src/content/docs/projects/files-and-restore.mdx` (user section: Revert on a reply, Revert to here, preview, what is skipped, Bash and asked agents not covered)
- Modify: `CHANGELOG.md` only through the project's normal release flow (no manual edit if `bump:*` writes it)

- [ ] **Step 1:** Write both docs.
- [ ] **Step 2: Run** `npx vitest run -t repoDocs` (the doc size test) — PASS.
- [ ] **Step 3: Commit** (only if asked).
