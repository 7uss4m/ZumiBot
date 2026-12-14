---
title: Remembered threads
description: Let your agents quietly remember open questions from your chats and come back, rarely, when something new turns up.
sidebar:
  order: 8
---

Some things you ask about do not end when the chat does: a product that may launch, a ruling that is still pending. **Remember loose ends** lets your agents notice such an open question and check on it now and then in the background. When something genuinely new turns up, the agent writes back in the same chat, as someone who remembered.

It is off until you switch it on in **Settings**, under **Remember loose ends**: "Your agents quietly remember open questions from your chats and come back, rarely, when something new turns up. Uses a small weekly budget." Turn it on on one machine only: it is not synced.

## What gets remembered

About 30 minutes after you stop talking in a chat, a small model reads the latest stretch of it. It remembers something only when it concerns the outside world, will change over weeks or months, is not in your own hands, and you showed real interest in what happens next. Your own code and files, work tasks, private people, health, money and passing mentions are left alone, and most chats produce nothing.

Only chats with an agent that may search and fetch from the web (allowed **Always** for WebSearch and WebFetch), runs on Claude and is not sandboxed are read. Rooms, archived chats, task chats, routine chats and Night Shift chats are skipped.

## What happens next

A remembered thread checks about once a week, in the background, and says nothing in your chat while nothing new turns up. It remembers what it already showed you, so the same story is not reported twice. It ends by itself 180 days after the last news, and never later than a year after it began.

When a check finds something new, the agent posts one short message in the original chat. Only its reply shows: the note that prompted it stays out of the chat. To keep this rare:

- It posts only between 09:00 and 21:00 and never in your quiet hours.
- At most two such messages a week across all chats, and at most one a month in the same chat.
- A finding that has to wait is kept up to 14 days, then dropped.
- At most 2 remembered threads per chat and 30 in all.

Three checks in a row that cannot be read switch a thread off, without a message.

## Budget and control

**Weekly budget** (default $2) caps what the note-taker and the checks spend in a rolling 7 days; over it, everything waits. The list under the switch shows each remembered thread with its chat (click it to open the chat), its last finding, and "paused" while it is off; a line counts findings waiting to be shared. **Forget** deletes one. Turning the switch off pauses all threads, stops checks already running and drops findings still waiting; while it is off a thread cannot be switched on or run from Routines. Turning it back on resumes only the threads the switch paused.
