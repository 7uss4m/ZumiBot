# Stage, discard and commit

The Changes panel ([Git worktrees](worktrees.md), Changes panel) stages, discards and commits, laid out as VS Code's Source Control: a message box on top, then **Merge Changes**, **Staged Changes** and **Changes**. Only on the **Uncommitted** scope; Since start mixes in committed work, so it stays a plain list. Nothing is ever pushed, amended or reset.

## Code

- `shared/src/gitChanges.ts`: `parseStatusZ` reads both status letters: `StatusEntry.index` (HEAD to index) and `.work` (index to folder); a conflict has neither. `gitChangesOf` puts them on `GitChangedFile` as `GitAreaChange` (kind and counts). A file with both gets each side's own counts from two more `git diff --numstat` runs, made only when such a file exists.
- `backend/src/core/git/changes.ts`: `diff(..., area)` reads one part (`:0:<path>` is the index side); `uncommitted` (uncapped entries) and `toCommit` feed the two files below. Still read-only.
- `backend/src/core/git/staging.ts`: `GitStaging` (`stage`, `unstage`, `discard`, `commit`), the only writes.
- `backend/src/core/git/commitMessages.ts`: the written message. `wiring/commit.ts` builds both.
- Frontend: `state/commitBox.ts` (groups, the shown row, the questions, the kept message), `CommitBox.tsx`, `ChangeList.tsx`, `styles/commit-box.css`.
- RPC: `chats:gitStage`, `chats:gitUnstage`, `chats:gitDiscard`, `chats:gitCommit`, `chats:gitCommitMessage`. Embeds may call none of them.

## Rules for the writes

- Every call names the `top` its list came from. The panel follows the agent between worktrees, so a call for a folder the chat no longer reads is refused (`MOVED`): the same path there is another file.
- The status is read again and only paths it lists now are touched, so a made-up path does nothing and ZumiBot's `node_modules` links are never staged. Paths go to git on stdin with `--literal-pathspecs` (needs git 2.26): `a[1].ts` is a name, not a pattern.
- `paths: null` means the whole group, files past the list's cap too, for stage and unstage. **Discard always names its files**: one an agent made after the user confirmed must not be deleted with them.
- Discard restores a tracked file from the **index** (`git checkout`), so a staged part survives, and deletes an untracked one (`git clean -f`). Git keeps no copy of either, hence the question first. Refused, and given no button: a submodule, a git repository inside the repo, a file marked with `git add -N`.
- Unstaging a rename resets both names.
- A conflicted file is staged only by its own button, after a question, since that marks it resolved. Stage all leaves it out, and a commit is refused while one is open.
- Commit passes the message on stdin (`-F -`), as written, a `#` line included. The repo's hooks, signing and the user's git identity apply; the limit is 10 minutes, for hooks that run tests. A failure shows git's `fatal:`/`error:` line, or the first line on stderr, and keeps the message.
- With nothing staged, Commit asks to stage everything first (VS Code's question). A running agent blocks none of this.

## The box

Ctrl+Enter (⌘Enter) or **Commit**. The message is kept per chat in `localStorage` (`zumibot:commit:<chatId>`) until its commit succeeds, even if the panel was closed meanwhile. After each write the list, the diff and the header chip are read again.

## The written message

The sparkle sends one Haiku call (no tools, no session, 60 s, costed as the moderator's) the staged part, or every change when nothing is staged, plus the last 10 commit messages so it follows the repo's style and length. The text comes from the tour's `diffInput` ([Diff tour](diff-tour.md)), so secret files, lockfiles, generated and binary files go by name only and vault values are masked; at most 200 files and 80,000 characters are read. The answer replaces the box's text and is never committed by itself. A private chat has no sparkle, and the server refuses it.

## Tests

`staging.test.ts` and `commitMessages.test.ts` (real git), `changes.test.ts`, `shared/tests/gitChanges.test.ts`, `frontend/tests/commitBox.test.ts`, and `npm run e2e:commit`.
