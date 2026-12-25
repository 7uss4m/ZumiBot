---
title: Check command
description: A command such as npm test that Autopilot runs after each reply in a card's chat, so the agent keeps fixing until it passes.
sidebar:
  order: 15
---

A check command keeps an agent working until a command such as `npm test` passes. After each reply ZumiBot runs it in the chat's folder. If it fails, the agent gets the output and tries again by itself, up to a set number of rounds.

## Where checks come from

[Autopilot](/projects/autopilot/) gives each card's chat the check command from the plan you approved. You can edit it on the plan card before you approve.

In your own chats, use [/reach-goal](/chatting/reach-goal/) instead. For example, `/reach-goal npm test passes` keeps the agent working until it has run the tests and says they pass.

## Change or remove a check

A chat that has a check shows a chip in the row under the message box. A chat without one shows no chip.

1. Choose the chip.
2. Edit the command. It must be one line, for example `npm run lint && npm test`.
3. Set **Rounds**: how many failures in a row go back to the agent before it stops and waits for you. The most is 10.
4. Choose **Save**, or **Remove** to turn the check off. The chip goes away with it.

A new command starts over and stops a check that is still running. It runs after the agent's next reply, not right away.

## What the chip shows

- **Check**: the command has not run yet, or its last run was stopped.
- **Checking**: the command is running. During a retry it also shows the round, for example "Checking · 2/3".
- **Check passed**: the last run finished with exit code 0. Nothing was sent to the agent.
- **Check failing · 1/3**: the last run failed and the agent got its output. The agent is working on it.
- **Check still failing after 3**: the rounds ran out. The agent stops here. Read the output, then write your next message.

Your own next message starts the count again from zero.

## What to know

- **You don't see the failure message.** The agent gets one hidden message with the command and the end of its output, as with the [Run button](/chatting/run-button/). The chat shows only the agent's answer.
- **It runs as a background process.** Choose the chip, then **Last log**, to read the whole output in the side panel. You can stop it there too. A check you stop sends nothing to the agent.
- **A check has a time limit.** It is stopped after 30 minutes and counts as a failure. Don't use a command that never ends, such as a test watcher.
- **There is no keyboard.** A command that asks a question or needs a password fails.
- **It runs where the server runs**, in the chat's folder, with the same limits as other processes: 5 at once per chat.
- **A stopped reply runs no check.** If you stop the agent, or its reply ends with an error, nothing runs.
- **With /reach-goal.** While the agent works on a [goal](/chatting/reach-goal/), the check waits. It runs once the agent says the goal is reached. A failure opens the goal again, so the agent keeps going until both hold.
