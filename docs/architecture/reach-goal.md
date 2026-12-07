# `/reach-goal`

**Goal.** The user states a goal in plain words, `/reach-goal all tests pass`, and the agent keeps working on it by itself, one turn after another, until it says the goal is met or 15 tries run out. The agent judges itself: each reply ends with "Goal reached." or "Goal not reached yet: <what is left>". Nothing technical is asked of the user. For a fixed command the server runs itself, see [Check command](chat-check.md).

## The command

A built-in beside `/remember` (`shared/src/reachGoal.ts`; `reach-goal` is reserved: an agent's command of that name is hidden from the menu and ignored, an engine row of that name is dropped in `engineCommandRows.ts`). `CommandResolver.forSend` takes a leading `/reach-goal` before any agent or engine lookup: a room is refused (`GOAL_ROOM`), an empty or too long goal too (`goalError`: `GOAL_EMPTY`, 2 000 characters), else it returns `{agent, name: 'reach-goal', prompt: goalPrompt(goal), builtin: true}`. So the bubble shows `/reach-goal all tests pass` with the chip and Full prompt toggle, and the agent reads `goalPrompt`: the goal, "keep working until it is met, check the result yourself, you have up to 15 replies", and the closing rule (`verdictRule`): end every reply with exactly one of `Goal reached.` or `Goal not reached yet: <what is left>`, and say reached only after checking it just now. A routine's prompt (`builtins: false`) leaves it plain text. The `/` menu offers it in a single chat (`filterCommands` `reachGoal: true`; `Composer`'s `noGoal`, which a room's composer sets to `GOAL_ROOM`, refuses a typed one there with `goalRefusal`).

## The loop

`GoalLoop` (`backend/src/core/goals/goalLoop.ts`, wired by `wiring/goals.ts`). `app.ts`'s `onTurnEnd` calls `goals.turnEnded(e)`, one step at a time per chat:

- Only a single chat's own turn: never a room, an asked chat, a workflow step or a council member.
- The goal starts at the end of the turn that answered `/reach-goal`: the last `user` item carries `command.builtin` with name `reach-goal` and is not the current goal's `id`. `ChatMeta.goal` becomes `{id: <that item>, text: <the args>, tries: 0, max: GOAL_TRIES (15), status: 'working'}`. A new `/reach-goal` replaces any goal.
- With a working goal: a stopped or failed turn, or an archived chat, sets `stopped`. Otherwise `tries + 1` and `goalVerdict` reads the reply's last non-empty line (markdown marks stripped): `Goal reached…` sets `reached`; anything else is not reached, with `left` taken from `Goal not reached yet: …` (200 characters). No tries left: `gaveUp`. Else the goal stays `working` and `goalNudge` goes through `TaskQueue.submit` as `'run'` with `run: {processId: <goal id>, goal: true}`: hidden exactly as a Run result is (see [Run button](run-blocks.md): not in the list, the tray, search or export; never held; not `auto`; waits in a paused chat and behind a limit wait). The nudge names the goal, the next try ("try 3 of 15", "the last one") and repeats the closing rule.
- A message the user types while a goal works counts as a try too; the goal carries on.

`turnEnded` resolves true when a nudge went out; only then does `app.ts` skip `CheckLoop.turnEnded` for that turn, so one turn gets one hidden message. When the goal ends, the chat's check runs as usual. A check that then fails opens a `reached` goal again (`GoalLoop.checkFailed`, called by `CheckLoop` before it sends the failure): with tries left and check rounds left the goal goes back to `working` with `left` = `GOAL_CHECK_LEFT` and the failure's message ends with `goalReopenNote` (the goal, the next try and the closing rule), so the agent's reply to it is judged as a try; when the check gives up, or no tries are left, the goal ends `gaveUp` with that `left`. A goal that is not `reached` is left alone. See [Check command](chat-check.md).

`chats:stopGoal(chatId)` (`GoalLoop.stop`, refused in an asked chat): a working goal becomes `stopped` (a nudge already queued still runs one turn, which sends nothing more); an ended goal is removed.

## UI

`GoalChip.tsx` (styles in `styles/check.css`) in a single chat's pickers row while `chat.goal` is set, text and tone from `goalLabel`: "Working on goal · try 3/15" (the try in progress), "Goal reached", "Goal not reached after 15 tries", "Goal stopped". Its menu quotes the goal (`goal-text`), says how it stands, shows "Still left: …" (`goal-left`, "the check command still fails" after a failed check) and has Stop (`goal-stop`) or Dismiss (`goal-dismiss`).

## Tests

Shared `reachGoal.test.ts`; backend `tests/core/goals/goalLoop.test.ts` (reached at once, a nudge then reached, giving up at 15, stopped and failed turns, `checkFailed` opening, ending or leaving a goal, Stop and Dismiss, a new goal replacing one, chats it leaves alone), `commandResolver.test.ts` (built-in `/reach-goal`), `tests/rpc/handlers.test.ts`; frontend `commandInput.test.ts`. E2E `npm run e2e:reach-goal` (`e2e/reachGoal.e2e.mjs`): the menu offers it, a "not reached yet" reply brings a nudge onto the fake's stdin, "Goal reached." ends it and the chip says so with no extra user bubble, and the menu's Dismiss removes it.
