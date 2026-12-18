---
title: Live Mini-Apps
description: Run interactive HTML and React widgets in chat replies, pin them to Apps, keep them updated with live agent data and schedules, and ask their agent questions.
sidebar:
  order: 18
---

Agents can reply with interactive widgets — calculators, charts, forms, file viewers, or live dashboards — that run directly inside the message. You can use a widget right in the chat, expand it to fill the screen, or pin it to **Apps** in the sidebar to keep it alive with automatic data updates.

## Ask for a live dashboard

For something you will come back to, like a release board, a bug queue or a status page, ask in plain words:

> Make me a mini-app showing all cards in release REL-123 with their PR and CI status.

The agent builds the app, pins it to **Apps** with its data, and tells you. You don't need to pin it or tell it anything. To keep it up to date, ask "refresh it every hour": the agent writes a small script that gathers the data, saves how to run it, and asks you once to approve the schedule. Then grow the app one small ask at a time ("add a Check card button", "color failed rows red").

## Turn a chat into an app

When a chat already holds data, such as a table, a list, a set of numbers or items you track, a **Turn into app** button (a small dashboard icon) shows in the chat's header. Click it and ZumiBot asks the chat's agent, in the chat, to build a dashboard from that data, pin it to **Apps**, and set it to refresh itself. The agent asks you once to approve the refresh schedule. If the data can't be gathered again, it leaves refresh off and tells you why.

The button shows in single-agent Claude chats, the ones that can run a scheduled refresh. It waits while a reply is running.

Whenever an agent creates an app, changes its code, updates its data or sets its refresh schedule, the reply ends with a short line saying so, such as **Created app: Sales** or **Updated data in Sales**. Click the app's name to open it.

If an app looks wrong, say so in its chat. The agent can read the app's last error, even though it can't see the app itself.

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

- **Agent tools**: agents can create and pin an app with its first data (`miniapps_create`, no approval needed outside Plan mode), inspect pinned apps and their last error (`miniapps_list`, `miniapps_get`), push fresh data (`miniapps_set_data`), propose code updates (`miniapps_update`), and turn on a refresh schedule with its recipe (`miniapps_set_refresh`, always asks you). Only the agent in the same chat that pinned the app (and in a room, the specific member who created it) can push data without interrupting you, and never while the chat is in Plan mode; other chats, room members, and routines ask for approval first. Code updates always show an approval card and reset previously granted app permissions. Codex, Antigravity, Grok and ACP can create and update apps. ZumiBot holds protected writes until you approve them. Starting an automatic refresh schedule still requires a single-agent Claude chat.
- **Refresh schedule**: when the agent turns refresh on, it saves how to refresh (for example "run this script and push its output"), and every scheduled run follows those steps. Choosing a cadence in **Refresh…** creates a quiet routine bound to the app's source chat (available for active single-agent Claude chats). It refreshes the app's data feed in the background without posting noise to the chat. Turning refresh off or deleting the app removes that routine automatically.
- **Separate from your state**: live data feeds are stored separately from your own saved app state, so refreshing data does not overwrite your filters or UI settings. Use **Clear data** in `⋯` to clear the live data feed.

## What Mini-Apps can access

Every Mini-App runs inside an isolated sandbox with no network access and no access to external scripts, stylesheets, or your ZumiBot login. Links inside a Mini-App open in a new tab. Widgets can interact with ZumiBot only through a narrow, gated bridge:

- **Saved state**: pinned apps can save small JSON state on the server so your settings stay across reloads. Unpinned widgets in a chat keep temporary state only until you reload or leave.
- **Live data feed**: pinned apps can read their agent-fed JSON data and subscribe to live updates without needing a click. Unpinned widgets in a chat have no data feed.
- **Files in the chat folder**: a widget can ask to read text files inside its chat's working folder. Pinned apps can read those files right away; an unpinned widget in a chat first shows **Click to activate** before any file read is allowed. Secret files and folders (such as `.git`, `.ssh`, `.env`, keys, and credentials), binary files, and paths outside the chat folder are always blocked.
- **Ask the agent a question (`zumi.ask`)**: when you click a button or press a key inside a widget that asks its source agent a question, ZumiBot runs a read-only side question without adding a chat message on Claude, Codex, or an ACP-family agent with a read-only or plan mode and returns the answer to the widget.
- **Send a prompt or run a workflow**: when you click a button or press a key inside a widget that asks to send a chat message or start a workflow, ZumiBot shows a confirmation dialog with the exact prompt or workflow name.

For pinned apps, confirmation dialogs for **Ask**, **Send prompt**, and **Run workflow** include an **Always allow** checkbox for that specific chat or workflow. Choose **Permissions** from the app's `⋯` menu to review or **Revoke** any granted target. Updating a pinned app's code automatically clears all previously granted permissions.

## Share an app

Pinned apps can be shared as a private link, so someone without a ZumiBot login can open the running app. Open the app's `⋯` menu and choose **Share app**.

1. **Read the review.** ZumiBot first checks the app's code and data for secrets (keys, tokens, passwords), email addresses, private network addresses and file paths, and an AI review adds what viewers will see and any other risks. Each issue says how to fix it. If the AI review can't finish, you still get the scan. Choose **Ask agent to fix** to send the fixes to the app's chat. If a serious issue is left, you must tick a box before **Share anyway**.
2. **Pick an expiry** (1 hour, 1 day, 7 days or 30 days) and create the link. Copy it from the list under the app header. A review is good for 30 minutes and only for the code it read.

**What viewers can do.** They see the app and its data, read-only, and the page checks for new data about every 30 seconds. Their own filters and settings stay in their browser tab. Buttons that read files, ask the agent, send a prompt or run a workflow show **Not available in a shared app**.

**Pauses.** If you change the app's code, its links pause (**Paused: code changed**) until you review again and choose **Resume**. If a data update looks like it contains a secret, shared links stop sending data and you get a notification; review the data and accept it to continue.

**Expiry and revoke.** A link stops working when it expires or when you choose **Revoke**; open pages show that the link expired or was revoked at their next check. Deleting the app removes its links. You can have up to 100 live links.

**Local mode.** On the desktop app in Local mode the link points at your own computer, so it only opens there. To share with other people, use ZumiBot on a server.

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
