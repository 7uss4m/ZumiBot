# Check command

**Goal.** A single chat can have a check command (for example `npm test`). Autopilot sets one on each card's chat ([Autopilot](autopilot.md)); the prompt box has no button to add one, since `/reach-goal` is the user's own way to keep an agent going ([Reach goal](reach-goal.md)). After each of the chat's turns the server runs it in the chat's folder; when it fails, the output goes back to the agent as a hidden message, so the agent keeps fixing until the check passes, at most N rounds in a row. Built on [Background processes](processes.md) and the [Run button](run-blocks.md)'s hidden result path.

## Setting

`ChatMeta.check` (`ChatCheck {command, rounds}`, `shared/src/chatCheck.ts`). `chats:setCheck(chatId, check | null)` (`ZumiBotApi`, `chatsHandlers.ts`, `net/api.ts`) checks the arg's shape, refuses an asked (read-only) chat, then calls `CheckLoop.set`, which refuses a room (`CHECK_REFUSALS.room`) and a bad check (`checkError`: one line within the process command rule, `rounds` a whole number from 1 to 10, default 3). Written through `patchInPlace`, so the sidebar order stays. A different command clears `checkState` and stops a check still running; changing only the rounds keeps the state. `null` removes both.

## The loop

`CheckLoop` (`backend/src/core/checks/checkLoop.ts`), built in `wiring/processes.ts` before `ProcessService.load()` (a check lost at restart raises its end there). `app.ts`'s `onTurnEnd` calls `turnEnded`; `ProcessService`'s `onRunEnd` hands an end with `check: true` to `runEnded`, every other to `RunResults`.

- **After a turn.** Only an `ok` turn of a single chat with a check: never a room, an asked chat, a workflow step, a council member, a stopped or failed turn, or an archived chat. It reads the items: no assistant item, no check. The turn was a retry when the last `user` item is the hidden result of `checkState.processId` (its `run.processId`) or a `/reach-goal` nudge (`run.goal`, see With `/reach-goal` below); otherwise the user wrote, and `round` starts over at 0. A check still running is stopped (`by: 'agent'`, which sends nothing). Then `ProcessService.check(chatId, agent, replyId, command)` starts it: a `run` record `{messageId: <the reply>, check: true}` with a 30 minute lifetime (`CHECK_TIMEOUT_MIN`), every limit of a start applying. State `running`; a refused start leaves `stopped` and logs a code.
- **When it ends.** Ignored unless `checkState.processId` is this run (a newer turn or a changed command superseded it). No end (restart, archive, agent stop), the user's Stop, a turn running now, or an archived chat: `stopped`, nothing sent. Exit 0: `passed`, round 0. A failure (exit N, a signal, the time limit) with rounds left (`roundsLeft`): round + 1, state `failing`, and `checkResultText` goes through `TaskQueue.submit` as `'run'` with `{run: {processId}}`, exactly as a Run result (hidden from the list, the tray, search and export; never held; not `auto`; waits in a paused chat and behind a limit wait; see run-blocks.md). No rounds left: `gaveUp`, nothing sent: the user takes over, and their next message starts the count again. Each end for good (`passed`, `gaveUp`, `stopped`) also calls `settled(chatId, status)` once its state is written, which Autopilot uses to move a card on (see [Autopilot](autopilot.md)); a failing round does not. The hook reads Autopilot through a late slot (`autopilotLate` in `app.ts`), empty while processes load at start-up.

**With `/reach-goal`.** `app.ts` asks `GoalLoop.turnEnded` first; when it sent a nudge (resolves true) that turn belongs to the goal and no check runs. Once the goal is reached, given up or stopped, the next turn end runs the check as usual, and a failure goes back as round 1 (a goal nudge is no check result, so it never counts as a retry). A failed check opens a reached goal again: before the failure is sent, `goalFailed` (wired to `GoalLoop.checkFailed`) sets the goal back to `working` and the message ends with `goalReopenNote`, so the goal judges the agent's reply and may nudge again. Such a nudge counts as a retry for the check (a user item whose `run.goal` is set keeps the round), so the rounds stay bounded. When the check gives up, the goal ends `gaveUp` ("the check command still fails"). `npm run e2e:goal-check` covers it (the reopen included) ([Reach goal](reach-goal.md)).

`ChatCheckState {status, round, processId, at}` is stored on the chat and pushed as its meta. `status`: `running | passed | failing | gaveUp | stopped`.

**With `/reach-goal`.** While a goal's nudge owns the agent's next turn, `app.ts` skips the check for that turn, so one turn gets one hidden message; the check runs again once the goal ends ([Reach goal](reach-goal.md)).

## The message

One fixed line, then the Run result format (`runResultText`):

```
The chat's check command failed after your last reply (round 1 of 3). Fix what it reports; it runs again after your reply.
<bash-input>npm test</bash-input><bash-stdout>…</bash-stdout><bash-stderr></bash-stderr>
```

The last round says the user takes over if it still fails. No system prompt change: the message explains itself, and the prompt cache stays.

## Processes, audit, UI

A check is a process record like any Run: the Processes panel shows it, `list` marks it "(the chat's check command)", the Run button's block status skips it (`latestRun` in `state/runBlocks.ts`), and its end writes the same Run audit record ("Run by you", as a Run). `CheckChip.tsx` (`styles/check.css`) sits in a single chat's pickers row only while `chat.check` is set (as `GoalChip` does for a goal), so a check never runs unseen: `checkLabel` gives its text and tone (Checking, Check passed, Check failing · 2/3, Check still failing after 3). Its menu changes the command and rounds, Remove clears the check and the chip with it, and Last log opens the latest check in the Processes panel (`RunLink.open`).

**Proofs.** On a card with Record proof on, filming waits for the check to end (`checkEnded`, passed or not), and the card shows the check's result beside the clip. A proof turn starts no check, but files it changed run the check again. See [Proof Reel](proof-reel.md).

## Tests

Shared `chatCheck.test.ts`; backend `tests/core/checks/checkLoop.test.ts` (start, pass, rounds to `gaveUp`, the user's message resets, a superseded check, a running turn and a Stop, which turns it follows, `set`), `processService.test.ts` (the check record and its end), `tests/rpc/handlers.test.ts` (`chats:setCheck` args, asked chat). `npm run e2e:check` and `e2e:goal-check` attach the check through `chats:setCheck`, as no UI adds one.
