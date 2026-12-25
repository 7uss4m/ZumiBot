---
title: Reminders
description: Type /remind with a time and a note, get a notification then, and keep it in your Inbox until you mark it done or snooze it.
sidebar:
  order: 6
---

A reminder pings you at a time you pick. You type `/remind tomorrow 9am check the PR`, and at 9:00 tomorrow ZumiBot notifies you on your devices and in Telegram or Slack. The reminder then waits in your Inbox until you mark it **Done** or snooze it.

A reminder never goes to an agent, so it costs no turn and no tokens. It is not the same as `/later`, which sends a message into a chat at a set time and has the agent answer it.

You can also ask an agent in your own words, such as "remind me in 10 minutes to call Ali". See [Ask an agent](#ask-an-agent).

## Set a reminder

1. In any chat, on the new-chat screen, or in a room's start box, type `/remind`, then the time, then what to remind you about.
2. Read the line under the box. It says when the reminder will fire, such as "Reminds you tomorrow at 09:00", or why it cannot.
3. Press Enter. The box empties and the reminder is set.

On the new-chat screen no chat is started: the reminder is saved on its own. In a chat, its **Open** button takes you back to that chat later.

You can also set one from the Inbox. Open the **Reminders** chip, type the same line in the **New reminder** box, and press Enter. There you leave out `/remind`.

## Remind me about a message

Point at a message, yours or an agent's, to get its toolbar and click the bell (**Remind me about this**). A small menu offers **In 20 min**, **In 1 hour**, **In 3 hours**, **Tomorrow 9:00** and **Next Monday 9:00**, and a **Custom** box where you type only the time, such as `friday 3pm` or `in 45m`. The line under the box says when it will fire.

The reminder's note is the first line of the message, cut at 300 characters, or "Check this message" when the message has no text. Under that message a small chip shows when it fires (red once it has fired). Click the chip to open your Inbox on **Reminders**. When it fires, its notification opens the chat. The bell is not in the island popup, in a read-only chat, or on a message that is still queued or failed.

## Remind me about a card

Open a to-do card, on the board or in a chat's side panel. The bell next to the card's fields sets a reminder with the card's title as the note, with the same five choices and **Custom**. Once a reminder is set, the bell becomes a chip with its time. The chip turns red when the reminder has fired. Click it to **Snooze** (or **Move**, before it fires), mark it **Done**, or **Cancel** it.

When the reminder fires, its notification opens the card, and **Open** in the Inbox does the same. When a card is ticked done or removed, by you or by an agent, its reminders close with it.

## Ask an agent

Ask any agent in a chat or room, such as "remind me tomorrow at 5pm to send the invoice". The agent sets a ZumiBot reminder and tells you when it fires. Under its reply a line reads, for example, "⏰ Reminder set for today at 11:55: call Ali". The reminder works like one you set yourself: it notifies you on your devices and in Telegram or Slack, waits in your Inbox, and fires even after the chat ends or ZumiBot restarts. Its **Open** button takes you back to that chat. If you ask about a to-do card, the agent can tie the reminder to the card instead.

The time is read in your time zone, the one your browser reported last. Setting the reminder uses a short tool call in the agent's turn. Typing `/remind` yourself costs nothing.

Agents cannot use Claude Code's own schedulers (`CronCreate`, `ScheduleWakeup`) in ZumiBot. Those stop as soon as the agent's reply ends, so a reminder set with them would never fire.

## From the command palette

Press **Ctrl+K** (**Cmd+K** on a Mac) and type "remind". **New reminder** opens the Inbox on **Reminders** with the **New reminder** box ready to type in, and **Show reminders** opens the same list.

## From Telegram or Slack

When a reminder fires, your paired chat with the bot gets a message that starts with ⏰ and your note. If the server was off at the time, a line says "Late: ZumiBot was off when it came due." On a server with a public address the message ends with an **Open** link to the chat, card or Inbox. In the desktop app on your own computer there is no link.

The message has four buttons, and each one answers in the chat:

- **Done** closes the reminder. The bot answers "Done".
- **20 min**, **1 hour** and **Tomorrow** snooze it. The bot answers, for example, "Snoozed until tomorrow at 09:00".

The buttons are gone once you press one. On Slack, after ZumiBot restarts, the bot no longer knows the message text and cannot clear them, so they may stay; a press then acts as usual, or answers "Already done" if the reminder is closed. They keep working after a restart and after more than a day. If you already dealt with the reminder in ZumiBot, a press answers "Already done" (or "Already cancelled", or "That reminder is gone" once it has been cleared away). ZumiBot does not edit the message when you close a reminder elsewhere, so the buttons can still be there. If something goes wrong the bot says "That did not work." and the buttons stay, so you can press again.

Replying to the reminder message is not special: it is a normal message to your current chat.

### Set one from the chat

Type `/remind` with a time and a note, the same as in ZumiBot: `/remind tomorrow 9am check the PR`. The bot answers with the time it read, for example "Reminding you tomorrow at 09:00: check the PR". If the time cannot be read, it says why and sets nothing. A reminder set this way is tied to your current chat there, or to no chat if you have none.

On Slack, type `!remind` instead. Slack has its own `/remind` command, which its message box keeps for itself, so it never reaches ZumiBot.

### See the open ones

Type `/reminders` (`!reminders` on Slack). The bot lists your open reminders, soonest first, up to 10, one message each with the time and the note, and the buttons **Done** and **Cancel**. If you have more, it ends with how many are left in the Inbox, with a link on a server. With none open it says "No open reminders." In a Slack channel or thread, which others can read, the bot does not list them and says to ask in your direct chat with it. `!remind` still works there.

### Time zone

Times are read and shown in your browser's time zone, the last one ZumiBot saw. If it has never seen one, the server's zone is used.

## What you can write

Put the time first or last. These all work:

- `/remind in 20m stretch`
- `/remind tomorrow 9am check the PR`
- `/remind call Ali at 5pm`
- `/remind me to send the invoice friday`
- `/remind next week review the plan`
- `/remind dec 24 9am buy a gift`

The time can be a clock time (`9am`, `9:30pm`, `21:30`, `noon`, `midnight`), a wait (`in 20m`, `in 2h`, `in 1d`), a day (`today`, `tomorrow`, a weekday, `next week`), a date (`dec 24`), or a day and a clock together. A day with no clock time means 9:00. A bare number such as `5` is not a time. When the time comes last, ZumiBot takes the longest ending that reads as a time, so `/remind check CI tomorrow` reminds you tomorrow and keeps "check CI" as the note.

The time is read in your browser's time zone. A reminder can be up to a year ahead, and its note can be up to 300 characters. You can have up to 200 open reminders. A time that has already passed is refused.

A reminder cannot carry files or picked elements, so a message with either attached is refused. And `/later` will not take a message that starts with `/remind`.

## When it fires

Each device with notifications on gets a notification titled "⏰ Reminder", and its text is your own note, cut at 140 characters. If your server was off at the time, the reminder fires as soon as the server starts. When it fires more than a couple of minutes after its time, the title reads "⏰ Reminder (late)". A reminder is never notified twice by the same server.

Clicking the notification opens the chat the reminder was set in, or the card it was set on, or your Inbox if it was set in neither.

If a paired Telegram or Slack chat has Reminders turned on, it gets a message with your note in full (up to 300 characters), and buttons to answer it. That switch is on by default, unlike the other channel switches, because you set the reminder yourself. See [From Telegram or Slack](#from-telegram-or-slack).

Turn the notification off for one device under **Settings**, **Notifications**, and for a channel under **Settings**, **Channels**. See [Notifications](/connect/notifications/) and [Telegram and Slack](/connect/telegram-and-slack/).

## Deal with a reminder

A reminder that has fired shows in the **Waiting** part of your [Inbox](/automation/inbox/) and counts in the number on the Inbox button, until you deal with it:

- **Done** closes it.
- **Snooze** offers **In 20 min**, **In 1 hour**, **In 3 hours**, **Tomorrow 9:00** and **Next Monday 9:00**. It fires again then.
- **Open** goes to the chat or card it was set on. It shows only for a reminder set in a chat or on a card.

The **Reminders** chip lists the ones still to come, soonest first. **Edit** changes the time or the note, and **Cancel** removes it. The Reminders section also shows under **All**, so the **New reminder** box is always within reach.

When you delete a chat, its open reminders close with it. Archiving a chat does not close them.

## Good to know

- Reminders belong to the server that holds them. In the desktop app with several servers, another server's reminders are not part of the combined Inbox.
- Reminders are not copied by sync yet. Each server keeps its own, so a reminder set on your computer does not appear on your VPS, or the other way round.
- In the desktop app on your own computer, a reminder that came due while the app was closed shows in the Inbox and on its badge when the app starts, but the app may not pop a notification for it, because it connects after the server starts. Your phone and Telegram or Slack still get it.
- Reminders from an agent are not available yet.

## Related

- [Slash commands](/chatting/slash-commands/) for `/later` and the others.
- [Inbox](/automation/inbox/).
- [To-dos and the board](/projects/todos-and-board/).
- [Notifications](/connect/notifications/).
