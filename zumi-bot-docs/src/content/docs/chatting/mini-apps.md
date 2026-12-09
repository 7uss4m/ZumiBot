---
title: Live Mini-Apps
description: Run interactive HTML and React widgets in chat replies, pin them to Apps, keep them updated with live agent data and schedules, and ask their agent questions.
sidebar:
  order: 18
---

Agents can reply with interactive widgets — calculators, charts, forms, file viewers, or live dashboards — that run directly inside the message. You can use a widget right in the chat, expand it to fill the screen, or pin it to **Apps** in the sidebar to keep it alive with automatic data updates.

## Use a widget in a chat

Ask an agent for an interactive tool or view, such as a CSV viewer, timer, or dashboard. When the reply finishes, the widget renders inside its own card with a header bar:

- **Expand**: open the widget in a full-screen overlay. Press Escape or choose **Close** to return to the chat.
- **Show source**: switch between the live widget and its code, with a **Copy** button.
- **Reload**: reset the widget and run it again from scratch.
- **Pin** (or **Pin ▾**): save the widget to **Apps**. If you already have pinned apps from the same chat, you can choose **Pin as new** or **Update existing** to replace an earlier version.

Mini-Apps follow your ZumiBot theme and accent color automatically, including switching between light and dark mode while a widget is open.

## Keep and manage pinned apps

1. **Open Apps** from the left rail (or open the command palette and search for **Apps** or a pinned app's name).

2. **Pick an app** from the list, or search by title, folder name, or format (`HTML` or `React`).

3. **Keep data fresh** with **Refresh…** (every 15 min, 1 h, 6 h, daily, or off) and **Refresh now**. When a pinned app has a live data feed, the header shows when it was last updated (for example, **Updated 5 min ago**).

4. **Use the header actions** to **Open source chat**, **Ask agent to update** (which opens the original chat with a prefilled prompt), **Reload**, or **Show source**.

5. **Open `⋯`** (either in the app header or on a row in the Apps list) to **Rename**, manage **Permissions**, **Reset saved state**, **Clear data**, or **Delete** the app.

## Live data feeds and automatic refresh

Pinned Mini-Apps can receive live JSON data pushed by agents and scheduled refreshes without reloading the app:

- **Agent tools**: agents can inspect pinned apps (`miniapps_list`, `miniapps_get`), push fresh data (`miniapps_set_data`), or propose code updates (`miniapps_update`). Only the agent in the same chat that pinned the app (and in a room, the specific member who created it) can push data without interrupting you, and never while the chat is in Plan mode; other chats, room members, and routines ask for approval first. Code updates always show an approval card and reset previously granted app permissions. Codex agents and read-only agents receive only the read-only `miniapps_list` and `miniapps_get` tools.
- **Refresh schedule**: choosing a cadence in **Refresh…** creates a quiet routine bound to the app's source chat (available for active single-agent Claude chats). It refreshes the app's data feed in the background without posting noise to the chat. Turning refresh off or deleting the app removes that routine automatically.
- **Separate from your state**: live data feeds are stored separately from your own saved app state, so refreshing data does not overwrite your filters or UI settings. Use **Clear data** in `⋯` to clear the live data feed.

## What Mini-Apps can access

Every Mini-App runs inside an isolated sandbox with no network access and no access to external scripts, stylesheets, or your ZumiBot login. Widgets can interact with ZumiBot only through a narrow, gated bridge:

- **Saved state**: pinned apps can save small JSON state on the server so your settings stay across reloads. Unpinned widgets in a chat keep temporary state only until you reload or leave.
- **Live data feed**: pinned apps can read their agent-fed JSON data and subscribe to live updates without needing a click. Unpinned widgets in a chat have no data feed.
- **Files in the chat folder**: a widget can ask to read text files inside its chat's working folder. Pinned apps can read those files right away; an unpinned widget in a chat first shows **Click to activate** before any file read is allowed. Secret files and folders (such as `.git`, `.ssh`, `.env`, keys, and credentials), binary files, and paths outside the chat folder are always blocked.
- **Ask the agent a question (`zumi.ask`)**: when you click a button or press a key inside a widget that asks its source agent a question, ZumiBot runs a read-only side question (no tools, no chat message added; Claude chats only) and returns the answer to the widget.
- **Send a prompt or run a workflow**: when you click a button or press a key inside a widget that asks to send a chat message or start a workflow, ZumiBot shows a confirmation dialog with the exact prompt or workflow name.

For pinned apps, confirmation dialogs for **Ask**, **Send prompt**, and **Run workflow** include an **Always allow** checkbox for that specific chat or workflow. Choose **Permissions** from the app's `⋯` menu to review or **Revoke** any granted target. Updating a pinned app's code automatically clears all previously granted permissions.

## Tips and limits

- **Size limits**: widget source code is limited to 200 KiB, saved state to 256 KiB, live data feeds to 512 KiB, and file reads to 5 MiB (UTF-8 text files only). `zumi.ask` prompts are capped at 4 000 characters, answers at 64 KiB, with a 3-minute timeout and one question in flight per app. You can pin up to 100 apps.
- **Where widgets appear**: interactive cards render only in finished agent replies inside active chats and rooms. Streaming replies, archived chats, read-only asked chats, and exported pages show plain code instead.
- **Remote agents**: remote agents do not receive the Mini-App prompt instructions, though you can still view and pin valid widgets in regular chats.
- **Audit log**: prompts sent, questions asked, workflows started, and agent data/code writes are recorded in the audit log. See [Audit log and isolation](/safety/audit-and-isolation/).

## Related

- [Chats and the message box](/chatting/chats-and-composer/)
- [Run button on commands](/chatting/run-button/)
- [Workflows](/automation/workflows/)
- [Audit log and isolation](/safety/audit-and-isolation/)
