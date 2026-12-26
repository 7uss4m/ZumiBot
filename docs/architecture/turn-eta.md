# Turn time-left hint

`core/usage/turnTimes.ts` tracks running turns by `turnKey(chatId, agent)`, beside TurnCosts.
ChatService feeds start, distinct tool names and the final outcome; Compact is excluded.
Calls are caught so bookkeeping cannot fail a turn. Only successful, unstopped turns become history.

`turnTimesStore.ts` serializes writes to `turn-times.jsonl` in the data directory,
retaining the last 200 records per agent. Each write atomically replaces the file.
Invalid or partial lines are skipped. Both saved and externally detected agent renames move history.

The pure `shared/src/turnEta.ts` estimator requires five samples. It selects the log2 prompt-length
bucket, widens by one bucket if needed, then falls back to all history for that agent.
Attachment and seen-tool filters apply only when at least five records survive. The median is the expected duration.
History loads lazily; running estimates update after loading.

`chats:turnEtas` returns running turns for reconnect; `chats:turnEta` pushes changes.
An `endedAt` push removes the client entry. `useTurnEtas` follows the cost subscription pattern.
MessageList passes the formatted hint to each running agent block and ToolRun tail,
excluding compaction. A 15-second clock runs only with an estimate for the shown chat.
The pure formatter shows `<1 min left`, `~N min left`, `~N h left`, or `longer than usual`.
These are guesses based on past turns.

**Settings**, **General**, **Time left** turns the hint off on every device (`state/uiPrefs.ts`, see [App UI](ui.md); on by default).
Off, `useTurnEtas` holds no estimates and no subscription, so the clock stops too; the server keeps recording turn times,
so turning it back on shows estimates at once.
