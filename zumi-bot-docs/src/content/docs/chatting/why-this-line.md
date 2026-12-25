---
title: Why this line?
description: Find the chat and agent behind a line of code.
sidebar:
  order: 18
---

**Why this line?** connects a line in your current files to the recorded edit that wrote it. You can see the agent, the chat, the prompt and the cost of that reply.

1. Open the chat's side panel and choose **Why this line?** You can also select lines in **Files** or **Changes** and choose **Why this line?** from the selection menu.
2. Search for a file and choose its name from the list. The file header shows its path; choose **Back to files** to pick another.
3. Click a line to see its origin. You can also focus the code, move with the arrow keys and press Enter.
4. Choose **Show in chat** to jump to the edit, or **Ask** to put a quote in that chat's message box. Your existing draft stays there. Nothing is sent until you press Send.

The coloured gutter shows which agent wrote a line. The picked line has its own highlight, the arrow-key cursor has a dotted edge, and other lines from the same edit share a softer highlight. A text match across checkouts is labelled **Matched by its text**.

**Unknown** means the saved edits cannot prove who wrote the line. It can come from a shell command, a hand edit, an older file, missing saved copies, conflicting matches or too much history. ZumiBot leaves it unknown instead of guessing.

The cost belongs to the whole reply. If no matching cost was recorded, the card says **Cost not recorded**.

Use **Refresh** after changing a file outside the chat. The view also refreshes when a reply finishes. Refresh keeps the file visible, and keeps your position and picked line when that line is unchanged. Select text to **Quote** it into the open chat or **Explain** it there. Files larger than 1 MiB, binary files, ignored files and links outside the checkout cannot be opened here. Only the first 20,000 files are listed. Open the others from Files or Changes. A file outside the checkout shows a refusal. Website visitor chats do not have this view. Read-only chats offer **Show in chat** without **Ask**.
