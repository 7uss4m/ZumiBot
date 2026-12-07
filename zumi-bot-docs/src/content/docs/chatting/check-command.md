---
title: Check command
description: Attach a command such as npm test to a chat. It runs after each reply, and the agent keeps fixing until it passes.
sidebar:
  order: 15
---

A check command keeps an agent working until your tests pass. You attach a command to a chat, for example `npm test`. After each reply ZumiBot runs it in the chat's folder. If it fails, the agent gets the output and tries again by itself, up to the number of rounds you set.

## Attach a check

1. Open a chat with one agent. Rooms have no check command.
2. In the row under the message box, choose **Check**.
3. Type the command, for example `npm test` or `npm run lint && npm test`. It must be one line.
4. Set **Rounds**: how many failures in a row go back to the agent before it stops and waits for you. The default is 3, the most is 10.
5. Choose **Save**.

The check runs after the agent's next reply, not right away.

## What the chip shows

- **Checking**: the command is running. During a retry it also shows the round, for example "Checking · 2/3".
- **Check passed**: the last run finished with exit code 0. Nothing was sent to the agent.
- **Check failing · 1/3**: the last run failed and the agent got its output. The agent is working on it.
- **Check still failing after 3**: the rounds ran out. The agent stops here. Read the output, then write your next message.

Your own next message starts the count again from zero.

## What to know

- **You don't see the failure message.** The agent gets one hidden message with the command and the end of its output, as with the [Run button](/chatting/run-button/). The chat shows only the agent's answer.
- **It runs as a background process.** Choose **Check**, then **Last log**, to read the whole output in the side panel. You can stop it there too. A check you stop sends nothing to the agent.
- **A check has a time limit.** It is stopped after 30 minutes and counts as a failure. Don't use a command that never ends, such as a test watcher.
- **There is no keyboard.** A command that asks a question or needs a password fails.
- **It runs where the server runs**, in the chat's folder, with the same limits as other processes: 5 at once per chat.
- **A stopped reply runs no check.** If you stop the agent, or its reply ends with an error, nothing runs.
- **With /reach-goal.** While the agent works on a [goal](/chatting/reach-goal/), the check waits. It runs once the agent says the goal is reached. A failure opens the goal again, so the agent keeps going until both hold.
- **Change or remove it any time.** A new command starts over and stops a check that is still running. Choose **Remove** to turn it off.
