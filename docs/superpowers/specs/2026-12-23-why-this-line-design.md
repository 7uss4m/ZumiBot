# Why this line?

Click any line of code and see the chat, prompt and agent that wrote it, and what that reply cost. Then ask that agent about it, in its own chat.

## Rules

1. **Never guess.** A line is attributed only when recorded edits prove it. Everything else is "Unknown", with a short reason. Shell edits, hand edits, code older than ZumiBot and edits whose copies were not kept are all Unknown.
2. Nothing new is stored. Lineage is computed on ask from chat items (`FileChange`), `SnapshotStore`, usage records and the file on disk. An in-memory index only.
3. Read-only. Git runs through `core/git/git.ts` with `--no-optional-locks`.

## Attribution (pure, `shared/src/lineage.ts` or `backend/src/core/lineage/`, no I/O)

Input: the target text, and every recorded step for the file (all chats), each with `ts`, `root` (which checkout it was made in), an origin (chat, item, change id), and its `before` / `after` texts (null when not kept, before is '' for a create). Output: per line of the target, an origin or an unknown reason.

An *annotated state* is a text plus an origin-or-unknown per line. Process steps oldest first (`ts`, then stable item order), keeping the annotated states made so far:

- Annotate `step.before` (see "annotate" below), using only states already made. Lines it cannot explain are unknown.
- Diff `before` -> `after`: kept lines carry their annotation, added lines get this step's origin. Store the result as a new state of `step.root`.
- A step with no `after` text makes no state (its lines end up unknown). A step with `after` but no `before` makes a state in which only lines explained by earlier states are attributed and the rest is unknown: we cannot tell which lines it wrote.

Annotate(text, root):
1. Text equal to a state's text: take that state's annotation. Prefer the same root, newest first. Across roots apply the same agreement rule as 3.
2. Diff against the newest state of the same root. Lines kept by the diff carry over (including "unknown").
3. For lines still unexplained, compare with other states: older ones of this root, and the states of other roots (this is what a squash merge, rebase, cherry-pick, branch switch or committed rename looks like). A line may be claimed only as part of a contiguous run of aligned equal lines that holds at least 20 alphanumeric characters in total (git's own threshold for moved code), so a lone `}` or blank line is never claimed. Within one root the newest state holding the run wins. If two roots give a line **different origins**, it is unknown with reason `ambiguous`. A root whose own annotation for that line is unknown gives no origin, but also must not turn another root's origin into a conflict.
4. The rest is unknown.

The final answer is Annotate(disk text, root of the asked checkout). Mark each attributed line as `direct` (through the same-root chain, steps 1 and 2) or `matched` (through step 3), so the UI can say so.

Compare lines without a trailing `\r`. Empty lines may carry over in 1 and 2, never claimed alone in 3. Bound the work (a cap on states compared in step 3 and a total time budget): running out means unknown with reason `limit`, never a partial guess. Reuse `shared/src/lineDiff.ts` if it fits; check how it behaves on big inputs (any fallback that treats lines as aligned when they are not would be a guess).

Unknown reasons: `noRecord` (no recorded edit made it), `ambiguous`, `limit`, and `uncommitted-copy` style extras only if they are really known. When some step of the file had no kept copy, a flag on the whole answer says so (`missingCopies: n`).

## Collecting steps (`backend/src/core/lineage/`)

- Index: path -> steps, over **all** chats, archived ones included. Built lazily on the first ask (yield between chats like `SearchIndex.build`), then kept by the store's items and removal listeners. Hold only what is needed (ids, ts, path, agent, subagent, before/after ids, why), not texts or messages. Take changes from tool items and from `reverted` notices. A `reverted` notice (Restore / Revert) puts old text back: it makes a state, but must not become the *author*: its added lines are annotated by earlier states and otherwise unknown.
- Website-visitor chats (`meta.embed`) are left out entirely.
- Forked chats hold copies of the items: the same change id must count once, credited to the chat it was first made in (`forkedFrom` chain; if the source chat is gone, the fork that still has it). Hidden versions (`chats/<id>.versions.json`) are not visible history. Do not read them; their lines are unknown.
- Only text the server has kept: steps with `before`/`after` null and a `why` follow the rules above.
- Which steps belong to the asked file: compare **repo-relative path within the same repo**, since chats work in worktrees. A step's path maps to (root, rel):
  - under a live worktree of the repo (`git worktree list --porcelain`): that root;
  - under `meta.worktree.root` of any chat whose `source` is in this repo, even when the folder is gone;
  - under a removed worktree inside the repo top at `.claude/worktrees/<name>/` or similar: strip it, never treat `.claude/worktrees/x/src/a.ts` as the rel path of the main checkout;
  - longest matching root wins. A path that maps nowhere is not used.
- Committed renames: earlier names from `git log --follow --name-status` (short timeout, a failure just means no renames). Steps at an earlier name count as another root, so rule 3 applies to them.
- Not a git repo: the chat's `cwd` is the only root and only the same absolute path matches.

## API

RPC area `lineage` (types in `ZumiBotApi`, handler `lineageHandlers.ts`, `net/api.ts`, `wire` in `src/wiring/`). Every method takes the chat id first and is added to `CHAT_ARG` in `rpc/embedGuard.ts`. Guests get nothing.

- `lineage:files(chatId)`: files that can be opened: `git ls-files -co --exclude-standard` of the checkout the chat works in (capped, says when cut), or for a non-repo the recorded paths under the cwd. Ignored files (`.env`) are therefore never listed or readable.
- `lineage:file(chatId, path)`: `{path, text, lines, origins, missingCopies}` where `lines[i]` indexes `origins` or gives an unknown reason. `path` must be one of the listable files, a regular file whose realpath is inside the checkout, at most 1 MiB, no NUL. Otherwise a fixed sentence. Send compact data (runs, not an object per line).
- `lineage:origin(chatId, path, origin)` or included above, whichever is cheaper: chat id and title (and archived), item id, agent, subagent, model if recorded, when, the prompt (the user message that started that turn, capped, with hidden Run results skipped; in a room the nearest earlier user message), and the reply's cost. The origin must be one the server finds itself; a client id is only a lookup key.
- Cost: the same rule as Turn X-ray's exact cost (cost records whose window meets the turn). Take that out of `xrayService.ts` into a shared function and use it in both. No matching record: cost is null and the UI says "Cost not recorded". The cost is the whole reply's, and the UI must say "This reply cost".

The checkout: the same one the Changes panel reads for the chat (`GitChangesService` follows the agent's own worktree). Expose that instead of copying it.

## UI

A new side panel view, `lines`, titled **Why this line?**, opened from the side panel list (`SidePanelMenu`) and from:
- the Files panel and the Changes panel: a **Why this line?** entry in the menu over selected lines (next to Quote / Explain), for lines that exist in the new side; it opens the view on that file and line. When the shown copy is not today's file, find the line in today's text only if its text and position still match exactly; otherwise just open the file.

The view: a file search box over the list, then today's file with line numbers, syntax colours (existing highlighter) and a thin gutter mark per line in the agent's colour (`agentColor`), nothing for unknown. Click a line, or move with the arrow keys and press Enter, to open its card: agent (and subagent), chat title, time, the prompt (clamped, expandable), "This reply cost $0.12", and when `matched`: "Matched by its text: the file also changed outside this chat." Buttons:
- **Show in chat**: opens that chat at the item (the existing jump used by search hits).
- **Ask <agent>**: opens that chat, puts the line block (`path:line` and fenced code, `withFileQuote`) in its composer and focuses it, with an `@agent` in a room. It never sends by itself. The chat keeps its session, so the agent answers with its context. Hidden where the chat cannot be written to (a read-only asked chat): Show in chat only. An existing draft is kept.
An unknown line's card says "Unknown" and why: "No recorded edit made this line. It may come from a shell command, a hand edit, or from before ZumiBot." / "More than one chat wrote this same text." / "This file has too much history to trace."
Highlight the other lines of the same origin while a card is open. The list must stay quick on a 10 000 line file. Refresh button, plus reload when the chat's turn ends. Works at phone width as the other views' full-screen sheet. Follow `DESIGN.md` and the neighbouring panels' markup, classes and wording. Accessible names, focus and Esc as in the others.

## Tests

Pure algorithm (vitest, thorough): edit chain, hand edit between steps, hand edit after the last step, shell reformat, squash merge from a worktree, rebase over another chat's change, two roots with the same text (ambiguous), lone brace not claimed, revert notice, missing copies, delete then create, CRLF, no trailing newline, limit. Service tests with a real temporary git repo: worktree chat merged with `--squash` into main then the worktree removed, rename, fork dedupe, ignored file refused, symlink out refused, `..` refused, embed chats left out, cost. Frontend state tests for pure modules. Handler / embed guard tests that exist must know the new methods.

## Docs

`docs/architecture/why-this-line.md`, a pointer in `CLAUDE.md` (it is at its 16 KB limit: shorten something else without losing meaning), a user page in `zumi-bot-docs` with its sidebar entry if entries are listed by hand, and the CHANGELOG draft if one is in use at the top of `CHANGELOG.md` (do not bump versions).
