# Narration bubbles: one confirmation, no muted text

## Why

The agent's narration between tool runs (`interimTexts`) is drawn as a muted, smaller plain line
(`.bubble.assistant.interim`) so its first line, often a restatement of the ack, does not read as a second
confirmation. The muting also hides real news ("Now conflicts with workiom-v5 in 5 files"), which reads as
secondary text. The user wants no repeated confirmation and no muted text, and the ack must stay as fast as today.

## Goals / non-goals

- Goal: each thing said once; every agent line in full color.
- Goal: the ack still shows the moment it arrives; nothing waits on it or on the agent.
- Non-goal: making the Haiku ack call itself faster (separate change).
- Anti-goal: dropping agent text that carries information.

## Approaches

- **A (picked): the agent's own first text replaces the ack.** When an agent group opens with an agent text item
  (before any tool run), the ack bubble is hidden and that item draws as a normal bubble in its place. All other
  narration draws as a normal bubble. Ack timing is unchanged: it shows as soon as it lands and gives way only once
  the agent's first text exists.
- B: narration as the heading of the tool run after it. Tidy, but long or Markdown narration breaks a one-line row.
- C: only drop the muting (full-color plain text). Keeps the first-line repeat.

## Design

- `state/messageGroups.ts`: replace `interimTexts` with `showAck(blocks)`: false when the group's first block is an
  `assistant` item, else true. Pure, unit tested.
- `MessageList.tsx`: draw the ack bubble only when `ack !== undefined && showAck(blocks)`; drop the `interim` prop.
- `studio.css`: delete `.bubble.assistant.interim`.
- The backend is unchanged: a late ack may still be stored; the list just does not draw it under the agent's text.
- `docs/architecture/ui.md` (Ack line paragraph) and the user docs page, if it mentions the muted line, updated.

## Left to the builder

- Room (group) turns have no ack; `showAck` is simply not consulted there.
