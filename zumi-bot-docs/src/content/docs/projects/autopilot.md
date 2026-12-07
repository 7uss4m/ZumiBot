---
title: Autopilot
description: Give a short prompt and a spend cap, approve a spec and a plan, and come back to one reviewed pull request per card and a list of what got stuck.
sidebar:
  order: 7
---

Autopilot turns a short prompt into finished work on your repo. An agent writes a spec, you approve it, a planner splits it into cards, you approve the plan, and then ZumiBot runs one agent per card on its own branch. Each card is checked, reviewed and opened as a pull request. When nothing more can move, you get a report. You can start it before bed and read the report in the morning.

## Start a run

1. Open a chat whose folder is your repo. The chat's agent writes the spec.
2. Type `/autopilot`, what you want built, and a spend cap. For example:
   - `/autopilot add CSV export to the Usage view --cap 15`
3. Send it.

Options you can add anywhere in the line:

- `--cap 15`: the most the whole run may spend, in dollars. It is required.
- `--parallel 2`: how many cards run at once. The default is 1, the most is 5.
- `--night`: wait for Night Shift instead of starting right after you approve the plan.
- `--no-questions`: the spec writer asks you nothing and writes down what it assumed instead.
- `--agent name`: the agent that works on the cards. By default it is the chat's own agent.

Already have a spec? Give its path instead of a prompt, such as `/autopilot docs/specs/csv-export.md --cap 15`, and Autopilot skips straight to your review. You can also paste a whole spec in the message.

## Approve the spec

The agent reads your repo first, then may ask you up to five questions in one card, with the answer it recommends first. Skip a question and it takes its recommendation. It writes the spec into your repo's specs folder, with a goal, numbered behaviors, what is out of scope, the files it expects to touch, acceptance checks, assumptions and risks. Every behavior must have a check that proves it; ZumiBot sends the spec back to the writer until it does.

The spec card above the message box then offers:

- **Approve**: the plan comes next. Autopilot reads the file again, so your own edits count.
- **Edit**: change the spec in a text box and save.
- **Request changes**: tell the writer what to change, and it revises.
- **Cancel run**: stop here. The spec file stays.

Nothing is planned until you approve. An approval is never remembered for next time.

## Approve the plan

A planner splits the spec into cards: each with a goal, the behaviors it delivers, the command that must pass, the files it expects to touch and the cards it waits for. ZumiBot checks the plan itself and sends it back if a behavior is left out, cards wait on each other in a circle, or two cards that touch the same file could run at the same time.

On the plan card you can open each card to edit it, move it up or down, or drop it. The card also lists the commands the agents may run for this run only, such as running the tests and committing. Remove any you don't want. Then **Approve plan**, or **Plan again** with a note. Approve stays off until the plan passes the same checks.

When you approve, the run gets a main task on your [board](/projects/todos-and-board/), with one subtask per card.

## While it runs

Each card gets its own chat and [worktree](/projects/git-and-worktrees/). Its agent works until the card's command passes, a reviewer reads the change and sends back what it finds, up to three rounds, and then the branch is pushed and a pull request opens. The card moves to In review on the board.

All pull requests go to one branch for the run, never to your main branch. A card that waits on another starts from that card's branch, and its pull request is stacked on it, so it shows only its own work. Merge them in order.

A card is blocked, with the reason on the run card and on the board, when:

- its command still fails after its rounds, or its agent gives up,
- the review still finds problems after three rounds,
- its agent needs an answer from you,
- its agent asks to run something not on the plan's list. It never waits for you to allow it.

Cards that wait on a blocked card are skipped. The rest carry on.

The run card shows every card's state, with **Open chat** for each. **Pause run** holds everything, **Resume run** carries on, and **Cancel run** stops the agents. Cancelling keeps the spec, the branches, the worktrees and any pull requests already open.

## The report

When nothing more can move, the run card turns into the report: the pull requests opened, the blocked cards with their reasons and questions, the skipped cards, the behaviors not delivered, and what each part cost: the spec, the plan, each card and the total. **Dismiss** closes it.

## Spend cap

The cap covers everything the run does: the spec writer, the planner, every card and every review. When the run reaches it, no new card starts, the running ones stop, and the report says so. A run can go over by at most the one request that crossed the cap. While the spec is still being written, **Resume** on the paused chat allows one more cap's worth.

## Night runs

With `--night`, you still approve the spec and the plan first, so nothing waits for you at night. The run then waits until [Night Shift](/automation/night-shift/) starts a shift, in its window or with Start now, and runs in it. The shift's report has a line for the run. **Start now** on the run card starts it right away instead.

## Good to know

- **It never pushes to your main branch, merges a pull request or force-pushes.** You review and merge.
- **A restart is fine.** If ZumiBot restarts mid-run, every card that was working picks up where it was.
- **One run per chat at a time.** Start another run in another chat.
- **Not in rooms.** Use a chat with one agent.
