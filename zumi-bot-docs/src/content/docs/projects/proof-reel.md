---
title: Proof Reel
description: Let an agent film itself using the feature it just built, and review the task card by watching a short clip.
sidebar:
  order: 10
---

Proof Reel turns a finished task card into a short film. The agent starts your app, uses the new feature in its own ZumiBot browser, and the clip appears on the card. You watch it, then approve the card or send it back from the exact moment that looks wrong.

ZumiBot does the recording. The agent cannot supply its own video.

## Turn it on

- **For a card:** open it and turn on **Record proof**. It is off by default. When the agent finishes, and the chat's [check command](/chatting/check-command/) has ended if it has one, filming starts by itself.
- **For a finished card:** choose **Record proof** on a card in **In review** or **Done**, while its git worktree still exists and its chat has not moved to another server.

Starting your app may need your approval in the card's chat, as for any [background process](/projects/background-processes/). The card shows **Waiting for your approval in its chat** until you answer. Filming takes one extra agent turn, 10 minutes at most.

## Review the clip

- Choose a step to jump to it. Captions, the pointer and click rings are drawn over the player.
- **Approve** moves the card to **Done**. It does not merge anything.
- **Send back…** pauses the clip and asks what needs changing. The agent gets your words, the time and step, and the picture of that moment.
- **Record again** makes a new proof, which replaces the old one.

A step marked as failed or **Not reached** stays visible. A step's result is the agent's own claim, so watch the clip. If the agent works on the card again, the old clip says it is from before the latest changes.

## When there is no clip

The card shows **No proof** with the reason, for example when the change has no screen, the app did not start, or nobody approved starting it.

## Passwords and secrets

- Filming pauses while a password or one-time-code field is on screen, during a Vault fill, and while you control the browser.
- Only your app is filmed, never another site.
- Each frame waits in memory until the page's text has been checked against your [Vault](/safety/vault/) secrets. Frames that show one are thrown away.

**Text inside images or a canvas cannot be read**, so a secret shown only that way is not caught. Use test data in apps that draw text like that.

## What you need

- A server with the agent browser, on Linux. See [Browser](/computer/browser/).
- `ffmpeg` with H.264 (`libx264`). Without it you get one picture per step.
- A graphics card gives a sharper, double-resolution clip. Without one, clips use normal resolution.

Clips are at most 90 seconds and 25 MB. They stay on the computer that recorded them, are left out of sync and backups, and are deleted with their card.

## Related

- [To-dos and the task board](/projects/todos-and-board/)
- [Check command](/chatting/check-command/)
- [The review loop](/projects/review-loop/)
