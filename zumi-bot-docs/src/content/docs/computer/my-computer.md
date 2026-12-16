---
title: Use my computer
description: Let an agent with computer use work on your own screen, one agent at a time, with its own cursor showing its name.
sidebar:
  order: 3
---

An agent with [computer use](/computer/computer-use/) can also work on your own screen, not only on its own private desktop. Ask it in your words, such as "open Inkscape on my computer and draw a moon". The agent then uses its "My computer" tools.

## What you see

- **The agent's own cursor.** A pointer in the agent's color, with the agent's name and a **Stop** button beside it, shows where the agent is working. It moves in a small circle while the agent is working, even when it stays in one place, and sparks when the agent clicks. When the agent finishes, its cursor turns into a check mark and fades away.
- **It borrows your mouse for a moment.** For each action, the agent uses your mouse and keyboard for a split second, then puts your mouse back where it was. Your own cursor hides during that moment, so you only see the agent's.
- **Your keyboard stays yours.** The agent types only into the window it clicked. If you switch to another window, the agent brings its window back to the front before it types. Its keys never go to the window you're working in.
- **One agent at a time.** If two agents want to use your computer, the second one waits until the first one finishes.
- **A card for every action.** Every click, drag, scroll, key and piece of typing waits for your Approve, even in Auto mode. ZumiBot comes to the front on that chat so you can approve it right away. Taking screenshots and listing windows or apps don't need a card.
- **Stop.** Click **Stop** beside the agent's cursor, or stop the chat, to end the agent's turn.

## What it needs

- **Local mode.** The ZumiBot desktop app must run the server on this computer. An agent on a VPS server can't reach your screen.
- **Linux with an X11 session.** Wayland sessions aren't supported. On Ubuntu, choose "Ubuntu on Xorg" on the sign-in screen.
- **cua-driver,** installed as described in [Computer use](/computer/computer-use/).
- **Python 3.** It comes with Ubuntu and most Linux desktops. Nothing else needs to be installed.

If something is missing, the agent says that your computer isn't available and keeps using its own desktop.

## Good to know

- The agent sees your screen through screenshots. Close or hide anything private before you ask it to work on your computer.
- It never types passwords or codes. It asks you to do that part yourself.
- The agent can type any text, in any language, whatever keyboard layout you have switched to.
- Try not to use your mouse at the instant you approve an action, since the agent is borrowing it.
- An agent on your computer can open your files and apps like you can. Read each card before you approve it.
