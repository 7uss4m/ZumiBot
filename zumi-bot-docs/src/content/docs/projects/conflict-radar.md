---
title: Conflict radar
description: Spot when two chats edit the same files across different worktrees, pick which branch to merge first, send a heads-up, or pause one agent before conflicts grow.
sidebar:
  order: 8
---

When you run several chats or group rooms on separate git worktrees of the same repository — or edit the main checkout in one chat while another works in a worktree — two agents can end up editing the same file. Conflict radar watches your active chats in the same repository and puts a warning icon beside the branch chip on both chats as soon as their changes overlap.

## How it works

Conflict radar compares live (not archived) chats in different checkouts of the same repository:

- **ZumiBot worktree chats** are always watched regardless of age, comparing committed changes, uncommitted edits, and untracked files since the worktree's start commit so overlaps stay visible until merged.
- **Agent-created worktrees** are followed automatically even in plain chats without a ZumiBot worktree, using the branch's start commit when available — the same way the branch chip and **Changes** panel follow them.
- **Plain chats** (editing the main checkout or a linked worktree directly, not in an agent-created worktree) are watched while running or active within the last 7 days, counting only uncommitted files that the chat's own file-editing tools (`Edit`, `Write`, `MultiEdit`, `NotebookEdit`) touched — so your own uncommitted edits or another session's files in the same checkout are not attributed to that chat. Once a file is committed or reverted, it drops out on the next check without needing new activity in that chat.
- Two chats sharing the same checkout folder (such as a forked chat, cloned room, or asked chat sharing its asker's folder) are never flagged against each other, and the same worktree root is never counted twice.
- Archiving or removing one of the chats clears the warning automatically.

## Handle a conflict

When two different checkouts touch the same file, both chats show a warning icon next to the branch chip. Point at it to see a summary, such as **Conflict: 2 files with Checkout API**.

1. **Choose the warning icon** to open **Conflicts** in the side panel. Choose it again, or ✕, to close it.
2. **Inspect the overlapping files.** Each card shows the total overlap count above the file list. Choose any file name to open it directly in the **Changes** panel, or choose the other chat's title at the top of the card to jump to that chat.
3. **Check the suggested merge order.** Under **Merge order**, ZumiBot suggests which chat to merge first (the one with fewer changed files overall, leaving a smaller rebase for the second; ties go to the chat created earlier), with the branch names shown underneath so you can copy them. Choose **Send heads-up to \<chat\>** (or **Send heads-up to this chat**) to send that chat a message right away naming the other chat, its branch, and how many files overlap, telling it to keep going without rebasing yet and to avoid further edits to those files until you tell it the first chat has merged. After sending, the button reads **Heads-up sent**.
4. **Pause one chat.** Under **Pause one**, choose **Pause this chat** or **Pause \<other chat\>** to let one agent finish while the other wraps up its current step and waits. A button is disabled with a tooltip when that chat is not running, is already paused or pausing, is compacting, or cannot be paused.

## Tips and limits

- **Low overhead.** Conflict radar caches idle worktree chats by their activity timestamp so they are not re-scanned on background checks. Idle plain chats reuse their cached list of edited files without reloading chat history, running only a quick `git status` check when they have edited files. Scans run when a turn ends, when a chat is archived, unarchived, or removed, and about once a minute while an eligible chat is running.
- **Plain chats and worktrees without a start commit.** Plain checkouts and older worktrees created before **Since start** diffs existed are compared by their uncommitted changes only.
- **Shell edits in plain checkouts.** In a plain checkout (not a worktree), edits made through shell commands (such as `Bash` running `sed` or file redirections) rather than file-editing tools are not attributed to a chat. ZumiBot worktree chats and agent-created worktrees always compare every changed file in the worktree regardless of how it was edited.
- **Merged work stops counting.** Files whose changes already match your default branch (`main` or `master`, local or `origin`) are left out, so a chat that was merged, squash merges included, no longer warns a chat started after the merge. If the default branch only has the merge on GitHub, fetch first.
- **No automatic merges.** Conflict radar warns you and can send a heads-up message, but ZumiBot never merges or rebases branches without you.

## Related

- [Git and worktrees](/projects/git-and-worktrees/)
- [The review loop](/projects/review-loop/)
- [Pause and resume](/chatting/pause-resume/)
