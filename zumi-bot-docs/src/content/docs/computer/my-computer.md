---
title: Use my computer
description: Let an agent with computer use work on your own screen, one agent at a time, with its own cursor showing its name.
sidebar:
  order: 3
---

An agent with [computer use](/computer/computer-use/) can also work on your own screen, not only on its own private desktop. Ask it in your words, such as "open Inkscape on my computer and draw a moon". The agent then uses its "My computer" tools.

## What you see

- **The agent's own cursor.** A pointer in the agent's color, with the agent's name and a **Stop** button beside it, shows where the agent is working. It moves in a small circle while the agent is working, even when it stays in one place, and sparks when the agent clicks. When the agent finishes, its cursor turns into a check mark and fades away.
- **It borrows your mouse and keyboard.** On X11, each action takes a split second: your own cursor hides, then your mouse goes back where it was. On Wayland, your mouse moves with the agent, stays visible, and stays where the agent left it.
- **Your keyboard stays yours.** The agent types only into the window it clicked or chose, and brings that window to the front before it types. On Wayland it checks before every character and stops if you switch windows.
- **One agent at a time.** If two agents want to use your computer, the second one waits until the first one finishes.
- **A card for every action.** Every click, drag, scroll, key and piece of typing waits for your Approve, even in Auto mode. ZumiBot comes to the front on that chat so you can approve it right away. Taking screenshots and listing windows or apps don't need a card.
- **Stop.** Click **Stop** beside the agent's cursor, or stop the chat, to end the agent's turn.

## What it needs

- **Local mode.** The ZumiBot desktop app must run the server on this computer. An agent on a VPS server can't reach your screen.
- **Linux with X11 or GNOME 45 to 49 on Wayland.** For Wayland, follow the extra setup below.
- **cua-driver,** installed as described in [Computer use](/computer/computer-use/).
- **Python 3.** It comes with Ubuntu and most Linux desktops.

If something is missing, the agent tells you what is missing and how to fix it, and keeps using its own desktop.

## Set up GNOME Wayland

**Before installing:** The `winrects@cua` extension lets any program running as you take screenshots and switch windows without asking. To disable it later, run `gnome-extensions disable winrects@cua`.

1. Make sure `python3-gi` is installed.
2. Install cua-driver's GNOME extension `winrects@cua` (v10 or later) by running `~/.cua-driver/packages/current/wayland-helper/install.sh`. You can copy the command from **My computer** in Agent Studio when the extension is missing.
3. Sign out and back in once.

GNOME asks for permission on the first click or key. Looking at your screen never opens the dialog. You have two minutes to answer. If you refuse, that agent can ask again in a later turn. To stop an agent, end the screen sharing from GNOME's top bar. It can't control your screen again in that turn, and GNOME asks you again the next time. The session closes after two idle minutes and can reopen without a dialog using the saved permission. If your screen is locked, the agent's request is refused right away without a dialog.

## Good to know

- The agent sees your screen through screenshots. Close or hide anything private before you ask it to work on your computer.
- It never types passwords or codes. It asks you to do that part yourself.
- On X11, the agent can type any text, in any language, whatever keyboard layout you have switched to.
- On Wayland, the agent can switch between your configured keyboard layouts and switches back when done, unless its window lost focus. If no layout can type a character, such as an emoji, the agent leaves the entire text untyped.
- Try not to use your mouse while an action you approved is running, since the agent is borrowing it.
- An agent on your computer can open your files and apps like you can. Read each card before you approve it.
