---
title: Your twin
description: Let an agent that learned how you answer take the easy questions, so long runs stop waiting on you.
sidebar:
  order: 8
---

Long runs stall on small questions: "CSV or JSON?", "One pull request or two?". Your twin is an agent that learned how you answer agents. When an agent asks you something, your twin answers first if it is sure enough. If it is not sure, the question comes to you as usual. You only see the hard ones.

Your twin is off until you turn it on.

## What it learns from

- The question cards you answer in chats.
- The short reply you type when an agent's reply ends with a question.
- The answers you give to questions on task cards.
- The notes on your reply ratings.
- Your corrections of its own answers, which count the most.

It learns from each answer you give from now on. To give it a head start, open **Settings**, **Your twin** and choose **Learn from my history**. It reads your past chats once.

## What it answers

- **Question cards in a chat.** While your twin decides, the card says "Your twin is thinking…" and nothing notifies you. You can still answer the card yourself, and your answer wins. If your twin answers, the card says so, with how sure it was and why. If it passes the card to you, the card says why, and you are notified as usual.
- **Questions on a task card.** The agent gets your twin's answers at once and goes on in the same turn, so the card is not blocked and no notification is sent. The answers stay on the card, marked as your twin's.

Your twin never answers:

- questions about passwords, keys or other secrets, about money, about deleting things, or about deploying, releasing or sending things to other people
- tool approvals
- plans

Those always come to you.

## How sure it must be

Every answer has a confidence: how likely you would give the same answer. Your twin answers only when every question on a card reaches your bar. Set the bar in **Settings**, **Your twin**, from 50% to 95%. The default is 80%. A higher bar means fewer answers and fewer wrong ones.

With no past answer close to a question, your twin does not guess. It passes the question to you.

## Check its answers

**Settings**, **Your twin** lists its recent decisions. Each one shows the questions, what it answered or why it passed, and how sure it was.

- Choose **Right** when it answered as you would.
- Choose **Not what I'd say**, then write what you would have said. Your twin learns from that correction first.

The page also shows how often it was right, out of the answers you checked.

## The report

Every night at 21:00 your twin sends a notification with what it answered since its last report. When it answered nothing, nothing is sent. Choose the notification to open **Settings**, **Your twin** and check the answers.

Change it in **Settings**, **Your twin**, under **Report**:

- **Every day**, at the time you pick.
- **Every week**, on the day and time you pick.
- **Every month**, on a day from 1 to 28 or the last day, at the time you pick.
- **Off**.

The report goes to each device with **Your twin's report** on in [Notifications](/connect/notifications/), even during quiet hours. Telegram and Slack get it only if you turn it on there, and then only the number of answers. If ZumiBot was off at that time, the report comes when it starts again.

## Cost

The report costs nothing. Each decision is one short model call, counted in [Usage](/safety/usage-and-cost/) with the chat that asked. When no past answer is close to a question, no call is made.
