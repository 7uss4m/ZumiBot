---
title: Share your screen
description: Let an agent look at your real screen or one window, one picture at a time, and only after you click.
sidebar:
  order: 3
---

Sometimes the quickest way to explain a problem is to show it: an error dialog, a layout that looks wrong, a setting in a desktop app. With screen sharing, an agent can ask to look at your own screen. It gets one still picture, and only when you say yes.

This is not [computer use](/computer/computer-use/). The agent cannot click, type or move anything on your screen. It only looks.

## How a look works

1. **The agent asks.** A card appears in the chat: the agent's name, and why it wants to look.
2. **You choose.** Click **Share screen** the first time. Your computer shows its own picker, where you choose a window or a whole screen. In the ZumiBot desktop app, ZumiBot shows the picker, with a preview of each window and screen.
3. **The picture is taken.** If you shared a window, the picture is taken the moment you click. If you shared the whole screen, a 3-second countdown runs first, so you can switch to the app you want the agent to see. Choose **Take now** to skip the wait, or **Cancel** to stop that look.
4. **The agent gets one picture.** The card then reads, for example, "Shared 1920×1152". The picture is shrunk so its longest side is at most 1920 pixels. The agent is also told the name of the window you shared (for example the app's title), so it knows which app it is looking at.

Every look asks you first. Even when you shared your screen a minute ago, the next look shows a new card, and nothing is sent until you click **Allow** on it. Choose **Deny** to say no. The agent is told you did not share, and it is asked not to ask again in the same reply unless you ask it to.

## Pick once while the chat runs

You pick a window or screen only for the first look. After that, the chat keeps your choice open as long as it keeps working, so each later look is one click on **Allow**, with no picker. While it is open, a bar above the message box reads "Screen shared with this chat. Each look still needs your click." and has a **Stop sharing** button.

The share ends when you choose **Stop sharing**, when the reply ends or you stop it, when you use your browser's own stop-sharing button, or when you close the page. A new reply starts with nothing shared.

If you do not answer a card for a while (ten minutes, unless your server's owner changed it), the look ends and the agent is told there was no answer.

## What the agent keeps

ZumiBot does not save the pictures. They are not in the chat history, the audit log or the logs. The chat only shows that a look happened, and its size.

The agent's own session files are different. Claude Code keeps what an agent sees in its own session files on the computer that runs your ZumiBot server, the same as when you attach an image to a message. Do not share a screen that shows something you would not want kept there, such as a password or a private message.

## Who can use it

- Single chats and the agents in a group room that you are talking to. Every agent can ask, except Zumi Bot.
- Not routines or workflows, which run with nobody there to click.
- Not on a phone. Phones cannot share their screen to a web page, so the card says "Screen sharing needs a computer."
- In the desktop app, you need an up-to-date app. An older one shows "Update the desktop app to share your screen."

## Related

- [Computer use](/computer/computer-use/): an agent with its own private desktop that it can click and type in, with your approval.
- [The agent's browser](/computer/browser/): an agent that works on websites.
