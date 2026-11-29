# Council mode — design

## Intent

Ask one question and get several independent opinions from different engines (Claude, Codex, an ACP agent such as
Gemini), checked against each other, folded into one answer. Built for architecture decisions and "which approach?"
questions, where one model's blind spots matter. Rooms, the moderator, and the Codex and ACP engines exist already; what is
new is the mode itself, its flow and its prompts.

## Goals

- A room can be a **council room**. Every user message in it runs one **round**:
  1. **Answer** — every member answers the question at the same time, seeing no other member's answer.
  2. **Critique** — every member reads the *other* members' answers, shuffled and labelled "Answer A", "Answer B"…, with no
     names, and critiques them (it may also revise its own view).
  3. **Final** — the council moderator (a tool-less Claude call) writes one final answer from all answers and critiques, and
     a "Where they disagreed" section.
- The thread shows the **final answer up front**. The answers and critiques sit in a **Council round panel** under it: one
  entry per member per phase, live while the round runs, collapsed once the final answer is in.
- Follow-up messages start a new round. Members see the previous round's final answer as background.

## Non-goals (v1)

- Mixing council and normal moderator routing in one room; @mentions in a council room do not route (every member always
  takes part).
- Full Pause/Resume of a round in progress (see Pause below).
- Edit/Resend/Fork of council messages (refused with a fixed sentence).
- AG-UI members (they cannot join rooms today).
- Server-sent messages into a council room (designer's call): usage-limit "continue" (`limitResumes.ts`), Resume's
  `Continue` post, routines, and workflow Chat/Room steps are refused with a fixed notice instead of starting a round.
  Council rooms are not offered as routine or workflow-step targets. Supporting them needs a mid-round resume, out of v1.
  Resume on a paused council room shows the notice "Ask again to start a new round."

## Anti-goals

- Names leaking into the critique prompt (agent handle, display name, engine label). Blindness is the point.
- A member seeing its own answer presented as someone else's (it would critique itself).
- Any change in how normal rooms behave. Council code must not run for a room without `mode: 'council'`.

## Constraints

- Every member turn goes through `ChatService.agentTurn` (sessions, approval cards, cost, spend caps, refusals, stop).
- Never `--dangerously-skip-permissions` / `bypassPermissions`.
- New API surface touches `shared/src/types.ts`, `rpc/handlers.ts`, `frontend/src/net/api.ts`.
- Frontend logic goes in pure modules under `src/state/` so it can be unit tested (frontend tests are node-only).
- Feature detail goes in a new `docs/architecture/council.md`, plus one index line in root `CLAUDE.md` (16 KB cap) and a
  user docs page in `zumi-bot-docs/`.

## Approaches

1. **Inside `groupService.ts`.** A council branch in `route()` queues members with phase prompts. Pause/Resume, Stop and
   renames come free, but the 1,446-line loop is built for dynamic routing; bending it to fixed phases risks every room.
2. **Separate `councilService.ts`** (picked). `GroupService.post` hands council rooms to it. It claims the chat
   (`chats.claim`), runs member turns through `chats.agentTurn`, and runs a fixed flow. Isolated and testable with the fake
   CLIs; Pause is coarser in v1.
3. **Built-in workflow template.** Least server code, but the result is a workflow run, not a room you keep talking in,
   and the round panel does not fit.

The user picked 2.

## Design (decided)

### Data

- `GroupInfo.mode?: 'council'` — absent = a normal room. Set at creation; not changeable later in v1.
- Items a round adds carry `council?: { round: string; phase: 'answer' | 'critique' | 'final' }`:
  - every item of a member's answer turn and critique turn (assistant, tool, thinking, approval…) — so the UI can fold them
    into the panel;
  - the final answer: an `assistant` item with no `agent`, `council.phase: 'final'`.
  - `round` is the id of the user message that started it.
- A member is an agent (decided): each seat is a separate agent, its engine from its own file's `provider:`. No per-member
  engine override.
- Fresh memory each round (decided): a member's answer turn always starts a new session (`sessionId: null`, no seed of
  the room history); its critique turn resumes that session, so it remembers its own answer. The next round starts fresh
  again; the previous final answer is its only carry-over. Same on every engine, no rewind or fork needed. `sessions`,
  `sessionEngines` and `context` still record the latest session per member (context meter, cost), but are never resumed
  across rounds.

### Creating

- `chats:createGroup(members, cwd, role, mode?)` — `mode` is `'council'` or absent. Handler checks it.
- Council: 2–4 members. Each must be on an engine with `rooms` (Claude, Codex, ACP).
- New room form (`NewChatView.tsx`): a "Council" switch next to the role chip. When on, the form shows a soft warning if every
  member runs on the same engine ("All members run on Claude — a council works best across engines"). Not a block.
- Role text stays available: it is added to every member's briefing (e.g. "we use Postgres; keep answers short").

### Running a round (`councilService.ts`)

- Entry: `GroupService.post` (and the public send path) checks `meta.group.mode === 'council'` and calls
  `council.send(chatId, …)`. Messages sent while a round runs are queued (the chat's normal task queue / "queued" result),
  never mixed into the running round.
- Phase 1 — Answer: all members start together. Prompt = the question (with attachments), plus, from the second round on,
  the previous round's final answer as background (`<previous-council-answer>` block, closing tag escaped like
  `handoffSection`). Briefing (system prompt) = council briefing (below) + role.
- Phase 2 — Critique: starts when every answer turn has ended. Each member gets the other members' answers that succeeded,
  in a fresh random order per member, labelled A, B, C. A member whose answer failed or was stopped still critiques, if at
  least one other answer exists. If fewer than 2 answers succeeded, skip critique and go to Final with what there is (or
  end the round with an error item if none).
- Phase 3 — Final: one tool-less Claude call (`runJsonCall`-style spawn: `-p --model opus --tools '' --setting-sources ''
  --strict-mcp-config --no-session-persistence`), system prompt = synthesis prompt. Input: the question, every answer and
  critique, each labelled by member display name and engine (the moderator is the one place names are fine — the user
  reads them). Output: markdown with the final answer, then `## Where they disagreed` (or "They agreed on the essentials.").
  Cost reported through `onCost` like the moderator's. Timeout longer than the moderator's (e.g. 5 min).
- Members keep their tools; approval cards and question cards work as in any room. The run counts toward spend caps.
- Stop: stops every running member turn and the final call; the round ends with the stopped notice.
- Pause (v1): finishes the phase in progress, then stops before the next one, with the paused notice. Resuming mid-round
  is **not** in v1 (see Non-goals); the user re-asks.
- A failed member turn does not halt the round (unlike rooms): the round goes on with the others, and the panel shows the
  error on that member's entry.

### Prompts

- **Council briefing (member system prompt):** you are one of several independent advisers answering the user's question;
  others answer separately and you will not see who they are; give your own best answer with reasoning and trade-offs;
  don't @mention anyone; your final message is what gets read.
- **Critique turn message:** the original question, then `<answer label="A">…</answer>` blocks (closing tag escaped),
  then: critique each answer — what is right, what is wrong or missing, risks; then say whether your own view changed and
  give your updated recommendation in one short paragraph. Do not guess who wrote which answer.
- **Synthesis system prompt:** you chair a council; write the single best answer for the user, using the strongest
  reasoning from all answers and critiques, resolving conflicts where the evidence is clear; then list where members
  disagreed and why, naming members; do not invent positions nobody took.

### UI (option B)

- `MessageList` groups a round's items by `council.round`. Rendering:
  - the user's question as usual;
  - a **Council round panel**: header with phase progress (Answering 2/3 → Critiquing → Writing final answer → Done) and one
    row per member per phase (name, engine badge, status: working / done / failed / stopped). A row expands to show that
    turn's items rendered as normal (tool rows, approval cards, the reply). Approval and question cards waiting on the user
    force their row open, so they can't be missed.
  - the final answer as a normal assistant bubble labelled "Council", above or right after the panel (final answer first,
    panel collapsed once it lands).
- Grouping/folding logic lives in a pure `state/councilRound.ts` (tested); the component only renders.
- Room header shows a "Council" chip instead of the role-only look.

### Docs

- `docs/architecture/council.md` (new), index line in root `CLAUDE.md`, pointer in `core/chat/CLAUDE.md` for
  `councilService.ts`, user page in `zumi-bot-docs/`.

## Left to the builder

- Exact wording of the three prompts (within the rules above).
- Where precisely the council check sits in GroupService's public send path, and how queued sends drain (reuse the chat
  task queue if it fits).
- Panel styling, matching the existing tool-row / side-panel look.
- Test layout: unit tests for prompt builders (blindness, shuffling, own answer excluded, tag escaping), the service flow
  against fake claude/codex scripts (both phases, a failed member, Stop), and `councilRound.ts`.
