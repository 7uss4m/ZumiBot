---
title: Autoskill
description: Turn the multi-step requests you keep typing into a skill or a /command, drafted from your own past chats.
sidebar:
  order: 7
---

Some requests you type again and again, in different chats: "check PR 412, run the tests, post the result to Slack". Autoskill notices them and offers, in the [Inbox](/automation/inbox/), to turn each one into a [skill or a slash command](/agents/extensions/). Zumi Bot then drafts it from the chats you typed it in, so the details you gave there are not lost.

Nothing is made until you pick.

## Turn it on or off

Autoskill is **on by default**. Open **Settings › General**, and under **Replies** use the **Autoskill** switch. When it is off, your chats are not read. Offers already waiting stay in the Inbox until you decide on them.

## How it finds a request

Every few hours ZumiBot reads the messages you typed in the last 30 days. Only messages that look like several steps count, such as ones with "then", "after that", a list or a few commas. Messages from routines, workflows, task cards or other agents are skipped, and so are slash commands you already have.

When at least three chats hold such messages, a small model looks for the same job among them. A job becomes an offer only when it shows up in **three or more chats** and has at least two steps. Each name is offered once: a dismissed offer does not come back.

Each check uses a little of your plan. It shows as **Autoskill** on the [Usage](/safety/usage-and-cost/) page. No check runs when nothing new was typed.

## Use an offer

Each offer in the Inbox shows the name, what it does, its steps and a few of your own messages it came from.

- **Make /command** adds a command to the agent you used in those chats. It is offered when every chat was with the same agent.
- **Make skill** saves a skill any agent can use.
- **Dismiss** removes the offer for good.

Making one opens a new chat with Zumi Bot, which reads the example chats and builds it. What changed between your requests, such as a PR number, becomes something you type when you run it. Zumi Bot ends with how to run it.

Offers stay on the server they were found on. They are not shown on another server's Inbox.
