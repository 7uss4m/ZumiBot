# Turn time-left hint: design

Approved 2026-12-19.

## Intent

While an agent's turn runs, show a small muted "~2 min left" so the user can decide whether to wait or switch tabs. The guess comes from how long this agent's past turns took when the prompt and tools looked alike.

## Goals

- Hint on the single chat's "Working…"/"Thinking…" line and on each running member's live block in group rooms.
- Guess per agent, from that agent's own finished turns; updates as the turn runs (tools seen so far refine it).
- Claude and Codex (and any engine that runs through `ChatService`'s turn path).

## Non-goals

- No hint for Compact runs, the moderator, side runs (`/btw`), council rounds' panel (the council room's members still go through `agentTurn`; their hint shows only where a live block shows).
- No settings switch, no model learning beyond simple statistics.

## Anti-goals

- A wrong-looking confident number. With too little history, show nothing. When the turn runs past the guess, say "longer than usual", never a negative or frozen time.
- Bookkeeping must never fail or slow a turn (every call caught and logged, like `costCall`).

## Approaches

1. **New per-turn record + server-side estimate (picked).** A `TurnTimes` service beside `TurnCosts` (`core/usage/`) records each finished turn's features and duration in a new data file, and computes the estimate at turn start and on each new tool; pushes it to tabs.
2. Estimate from cost records' `window` only: no prompt size or tool names, so "similar" is impossible.
3. Scan stored chat items at turn start: heavy on big chats, and group rooms make turn boundaries hard to read.

## Design

**Record.** `turn-times.jsonl` in the data dir. One line per finished turn: `{ agent, at, ms, chars, attach, tools }` where `chars` is the prompt's text length, `attach` whether it had attachments, `tools` the distinct tool names used (sorted). Saved only when the turn ended ok and was not stopped. Kept to the last 200 per agent (rewrite on load when over, or compact on write past a threshold: builder's call). Agent rename moves its lines (renamed in the file on `agents:save` rename, caught and logged like other rename steps); agent delete leaves them (harmless).

**Estimate (pure, `shared/src/turnEta.ts`).** Inputs: the agent's past records, the current prompt's `chars`/`attach`, tools seen so far, elapsed ms. Pick past turns with similar prompt length (same size bucket, e.g. log2 of chars, widened to neighbours when too few); once tools are seen, prefer past turns whose tools include all seen tools, falling back to the length match when fewer than 5. Typical = median `ms`. Fewer than 5 candidates in total for the agent: no estimate. Output: `{ expectedMs }` or null. Remaining = expectedMs − elapsed, computed on the client each tick.

**Server flow.** In `ChatService`'s turn path, next to `costCall('start'|'end')`: `start(chatId, agent, {chars, attach})`, `tool(chatId, agent, name)` when a tool item is added (re-estimate only when the tool name is new to this turn), `end(chatId, agent, {ok, stopped})`. Agent = `spec.author ?? spec.agentName`, as for costs. Each change emits `chats:turnEta` `{ chatId, agent, startedAt, expectedMs | null, endedAt? }`; `chats:turnEtas` lists current ones for a tab that (re)connects. In-memory current turns; a restart forgets them. Group sends reach the same path through `agentTurn`.

**UI.** Pure formatter in `frontend/src/state/turnEta.ts`: remaining < 60 s → "<1 min left"; < 60 min → "~N min left" (rounded up); else "~N h left"; past expected → "longer than usual"; null → nothing. Muted span after the Working/Thinking text in `MessageList.tsx`, also in ToolRun's running "Thinking…" row of the tail, and in each active member's live block in group rooms (keyed by `turnKey(chatId, agent)`). A once-a-second (or 15 s; builder's call) clock only while some shown turn has an estimate.

**Docs.** New `docs/architecture/turn-eta.md`, index line in root `CLAUDE.md`, `data.md` lists `turn-times.jsonl`, user docs page in `zumi-bot-docs`, CHANGELOG draft line.

**Tests.** Pure estimate and formatter; `TurnTimes` service (record filtering, cap, emit); store rename.

## Left to the builder

Exact bucket widths, tick interval, file compaction strategy, CSS class names.
