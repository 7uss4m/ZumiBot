# Revert changes: design

Date: 2026-12-15. Status: draft for approval.

## Intent

An agent run can change many files. Today the Files panel restores one file at a time ("Restore to before this change" / "Restore to before all changes", `files:restore`). The user wants:

1. **Undo a whole run in one click** when an agent went off the rails.
2. **Undo a change they don't like**, from any earlier reply, not only the last.
3. **Revert several files at once**, picking which.

Single-file restore stays as it is.

## Goals

- A **Revert** action on every agent reply that changed files (single chats and group rooms).
- On the last reply it undoes that reply's changes. On an older reply it is **Revert to here**: it undoes that reply and every later one, newest first, so each file goes back to how it was just before that reply.
- A **preview first**: the list of files that will revert, the files that will be skipped and why, and how many later replies are included. Nothing is written until the user confirms.
- **Partial is fine (rule B):** files that are safe revert; files changed since (by hand, by another chat, or by anything we can't account for) are skipped with a reason. Never overwrite them.
- Files panel: checkboxes plus **Revert selected**, using the same server path.
- The agent learns about the revert on its next turn, so it does not build on edits that are gone.

## Non-goals

- Reverting changes made through Bash (`sed -i`, `rm`, `npm install`, generated files). They are not tracked. The preview says so when the run used Bash; it never claims a full revert.
- Rewinding the conversation. Revert touches files only; Edit/Resend/Fork stay as they are.
- Git operations (checkout, stash, commits).
- A dedicated "Undo revert" button. (Reverts are recorded as change steps, so Restore on that step in the Files panel undoes it.)

## Anti-goals (failure even if it "works")

- Overwriting a file the user edited after the agent's change.
- A button that looks like it reverts everything when Bash changes were left behind, with no warning.
- Writing anything while the chat (or room) is running.
- Trusting paths or snapshot ids from the client.

## Constraints

- Builds on `shared/src/fileRestore.ts` (`restorePlan`, `RESTORE_REFUSALS`), `backend/src/core/files/restoreFile.ts` (hash check, Trash for creates, `writeFileAtomic`) and `shared/src/chatFiles.ts` (`listChatFiles`). Each `ChangeStep` already carries `itemId`, `ts`, `agent`.
- Pure logic in `shared` / `frontend/src/state/` so it is unit-tested (frontend tests cover only pure modules).
- New RPC methods touch `ZumiBotApi` (`shared/src/types.ts`), `rpc/handlers/filesHandlers.ts`, `frontend/src/net/api.ts`, and `rpc/embedGuard.ts` (mirrors `files:restore`).
- Update `docs/architecture/files-panel.md` (stay under 16 KB) and the user docs page in `zumi-bot-docs/`.

## Approaches

1. **Build on the existing restore (chosen).** A pure `revertPlan` picks, for each file changed at or after the chosen reply, the first such step's before copy and the file's latest after copy, then reuses `restorePlan`'s rule per file. Preview and revert RPCs; the server writes file by file with the existing hash check. Small, reuses tested safety, works for Claude, Codex and ACP agents and rooms. Does not cover Bash.
2. **Git checkpoint per turn.** Catches Bash, but needs a git repo, collides with the user's own git state (the stash is shared across worktrees), and reverts unrelated hand edits, which breaks rule B.
3. **Snapshot the whole folder per turn.** Catches everything, but is costly on big folders, slows every turn, and blindly overwrites hand edits.

Dropped: Claude Code's `/rewind` checkpoints (not reachable from `-p` stream mode, no Bash coverage either).

The user picked 1.

## Design

### Pure plan: `revertPlan` (shared, e.g. `shared/src/fileRevert.ts`)

Input: the chat's `ChatFileList.changed`, the chosen reply's anchor (see "Which steps belong to a reply"), optionally a set of paths, optionally an agent (rooms).

For each changed file with at least one step at or after the anchor:
- `fromId` = its first step at or after the anchor; `toId` = its last step overall.
- Plan = `restorePlan(file, fromId, toId)`; a refusal becomes a skipped row with the existing `RESTORE_REFUSALS` text.

Output: rows `{ path, shown, plan | refused }`, plus `laterReplies` (how many replies after the chosen one are included) and `usedBash` (any Bash tool call in the included replies).

### Which steps belong to a reply

A "reply" is one agent turn, ending at an item with an `end` stamp. Stored items carry no turn id, so (designer's call) a turn starts right after the same agent's previous `end`-stamped item (or the chat's first item). Steered user items (`steered: true`) inside a turn belong to that turn. Revert is offered on the `end`-stamped item. The anchor is the turn's first item in the chat's item order; "at or after the anchor" = steps whose tool item sits at or after it.

In a room, members can run at the same time and their items interleave. Revert on member X's turn means "back to before X's turn started": every member's changes made at or after the anchor in item order are included, even an overlapping member's turn that started earlier (its changes before the anchor stay). The preview labels rows by agent so that is visible. (Designer's call.)

### Agent asks

Changes made by an agent this chat asked (`mcp__zumibot_agents__ask`, an A→B chat in the same folder) are not in this chat's file list. Designer's call: they are not reverted; the preview warns, like the Bash line: "This reply asked <agent>; its changes can't be reverted here." No Revert action inside a read-only A→B chat.

### Server

- `files:revertPreview(chatId, fromItemId)` → the plan rows **plus a disk check**: each row reads the file and compares to the expected after hash, so "changed since" shows in the preview, not only at write time.
- `files:revert(chatId, fromItemId, paths)` → recomputes the plan from the chat's own stored items (never from client data), refuses entirely while the chat or room runs, keeps only the paths the client sent that are in the plan, then for each file runs the same check-and-write as `restoreFile` (shared helper extracted from it). Returns per file: `written | trashed | unchanged | skipped(reason)`.
- Files are processed newest-change-first is unnecessary: each file is independent (one plan per path), so order does not matter.
- Log failures by code only, never contents.

### Reverts are recorded as changes (user decision)

A revert must become part of the chat's file history, so reverts chain (revert reply 3, then "Revert to here" on reply 2 works) and the Files panel shows it. Each revert (and each single-file Restore, which has the same gap today) adds one chat item carrying a `FileChange` per file it wrote or trashed, so `listChatFiles` turns them into `ChangeStep`s:
- written file: before = the after copy it replaced, after = the copy it put back (both already in `SnapshotStore`);
- trashed file (was created): before = the copy it removed, after marked `deleted` (as a Codex delete is), so a later plan expects it absent.

Then each file's latest after copy matches the disk again, and `restorePlan`'s rule needs no change. The step's author is the user (no `agent`); the revert item is not an agent turn, so it never gets a Revert action itself and never counts as a turn boundary. Undoing a revert falls out for free: Restore on the revert step in the Files panel.

A reply whose changed files were all reverted after it, with nothing changing them since, shows **Reverted** instead of the Revert action (the pure rule lives next to `revertPlan`, so the button and the server agree). The item is the same one that shows the revert notice in the chat (below).

### Telling the agent

Today no notice reaches the agent, and `NoticeKind` texts are fixed, so this needs a new notice kind that carries its own text (as `worktree` and `remote` do). After a revert that wrote or trashed at least one file, add such a notice item to the chat, e.g. "Reverted 5 files to before this reply (2 skipped)". On the agent's next turn, a short line tells it which files were reverted, so it re-reads them. How that line reaches the agent (a turn-system addition, or a pending note consumed by the next run) is the builder's call; it must work for every engine and in rooms (each member that later speaks).

### UI

- `MessageActions`: a **Revert** item on a reply whose turn changed files (label "Revert" on the newest such reply, "Revert to here" on older ones). Hidden on replies with no file changes. Greyed out while running, with the existing `running` refusal as tooltip.
- **Preview dialog** (text sketch):

  ```
  Revert to before this reply?
  Includes 2 later replies.

  [x] src/app.ts            will revert
  [x] src/util.ts           will revert
  [x] src/new-file.ts       goes to Trash (was created)
  [ ] src/config.ts         skipped: changed since
  [ ] README.md             skipped: earlier copy not kept

  ⚠ This run also ran commands. Their changes can't be reverted here.

                         [Cancel]  [Revert 3 files]
  ```

  Revertable rows are ticked and can be unticked; skipped rows show the reason and cannot be ticked.
- After revert: a toast/summary with what was written, trashed and skipped.
- **Files panel:** checkboxes on changed files, plus **Revert selected**. It reverts each selected file to before all its changes in the chat (anchor = the chat's first change), through the same preview dialog.

## Left to the builder

- Exact file names and how to extract the shared check-and-write helper from `restoreFile.ts`.
- The mechanism that tells the agent (above), and the exact notice text.
- How the preview dialog fits existing dialog components and phone layout.
- Whether `usedBash` also counts other mutating tools that aren't tracked (e.g. MCP tools), and their wording.

## Known limits

- Bash and other untracked tools are not reverted (warned, not hidden).
- The check and the write are not one atomic step (same as single-file restore).
- A Codex move restores the old text at the moved path (same as today).
