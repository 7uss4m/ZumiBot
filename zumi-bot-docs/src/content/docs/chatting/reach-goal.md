---
title: Reach a goal
description: Tell an agent what done looks like, such as "all tests pass", and it keeps working by itself until it gets there.
sidebar:
  order: 15
---

Sometimes one reply is not enough. The agent fixes one thing, and something else is still broken. With **/reach-goal** you say once what done looks like, and the agent keeps going by itself until it gets there. You don't have to type "keep going" again and again.

## Set a goal

1. Open a chat with one agent.
2. Type `/reach-goal` and then your goal in plain words. For example:
   - `/reach-goal all tests pass`
   - `/reach-goal the login page works on a phone`
   - `/reach-goal the build has no warnings`
3. Send it.

The agent starts working. At the end of each reply it says either **Goal reached.** or **Goal not reached yet:** and what is still left. If it is not there yet, ZumiBot sends it back to work by itself, and it picks up where it left off.

## Follow along

A chip under the message box shows how it is going:

- **Working on goal · try 3/15**: the agent is on its third try. It gets up to 15.
- **Goal reached**: the agent checked and says the goal is met.
- **Goal not reached after 15 tries**: the agent stopped. Read its last reply to see what is left, then tell it what to do next, or send `/reach-goal` again.
- **Goal stopped**: you stopped it, or a reply was stopped or failed.

Click the chip to see your goal and what the agent says is still left. **Stop** ends the goal while the agent is working on it. When the goal is over, **Dismiss** hides the chip.

## Good to know

- **The agent decides when it is done.** It is asked to check the result before it says the goal is reached, for example by running the tests. If the chat has a [check command](/chatting/check-command/), as Autopilot's chats do, ZumiBot checks for itself too. The check runs once the agent says the goal is reached. If it fails, the goal opens again and the agent keeps going with the check's output. If the check still fails after its last round, the goal ends as not reached.
- **Each try is a reply.** Fifteen tries can mean fifteen replies, which uses tokens. [Spend caps](/safety/spend-caps/) still apply.
- **You can still write.** A message you send while the agent works on a goal counts as a try, and the goal goes on.
- **One goal at a time.** A new `/reach-goal` replaces the old one.
- **Not in rooms.** Use it in a chat with one agent.
