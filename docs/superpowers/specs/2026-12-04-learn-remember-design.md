# `/learn` and `/remember`: keep what the user taught an agent

## Intent

The user corrects an agent in a chat ("don't run the full suite, run the one file", "never commit"), and the next chat
with the same agent makes the same mistake. The user wants one step, at the end of such a chat, that makes the
correction stick across chats.

Two commands, because the two places a lesson can live behave differently:

- **`/learn`**: the lesson becomes part of the agent's instructions (the agent file's body). Instructions load in full on
  every turn, so this is the strong fix for "stop doing X". Zumi Bot writes it, since Zumi Bot already edits agent files.
- **`/remember`**: the lesson becomes an agent memory (Claude Code's `agent-memory/<agent>/`). Memory loads only as an
  index and the agent opens a file when it thinks it applies, so this fits facts and preferences (the user's setup,
  names, a repo's quirks), not hard rules. The agent writes it itself, as it already can.

## Goals

- `/learn` in a single chat hands that chat to Zumi Bot, which reads it, pulls out the user's corrections and lasting
  instructions, and writes them into the agent file's instructions, merged with what is there (no duplicates, no
  contradictions left behind).
- `/remember` in a single chat makes the agent save memories in that same turn: with no text, what the user told it in
  this chat that is worth keeping; with text, just that.
- Both show what changed: `/learn`'s reply shows the before and after of every changed passage and links the agent in
  Agent Studio; `/remember` uses the existing "Memory: N saved · View" line.

## Non-goals

- Rooms (group chats). Which member learns is a question v1 does not answer; both commands are refused in a room with a
  notice. Later: `/learn @agent`.
- Learning from several chats at once, or on a schedule.
- History or one-click undo of agent file edits (agent files have none today; workflows and routines do).
- Editing frontmatter: `/learn` never changes `name`, `description`, `model`, `tools`, `memory`, extension keys or
  anything else in frontmatter, and never adds `commands:`. Only the body.

## Anti-goals (a failure even if it works)

- The agent file grows a pile of near-duplicate one-line rules after a few `/learn`s. Zumi Bot must merge into the
  section a rule belongs in, or tighten an existing rule, before appending.
- One-off task details become standing rules ("use branch feature/x", "the bug is in foo.ts"). Only what should hold in
  every future chat is learned.
- A silent change the user cannot see. Every `/learn` edit is shown in the reply.
- `/remember` saving the whole chat as memory, or secrets (tokens, passwords) in any memory or agent file.

## Constraints (from the codebase)

- An agent cannot ask Zumi Bot mid-turn (`agents.ask` refuses it on purpose), so `/learn` goes through the app, the same
  route as Make repeatable: open or reuse Zumi Bot's empty chat in its fixed folder, send a command pick to Zumi Bot
  (`App.tsx#makeRepeatable`, `state/makeRepeatable.ts`). Zumi Bot reads the source chat with `chat_read`.
- Zumi Bot edits agent files in place with the plain Edit tool (`zumiBot.ts`), under its chat's permission mode; no
  write gate covers that tool, and Zumi Bot takes no remembered approval rules, so an Edit may show an approval card.
- Memory is Claude Code's, for a Claude agent whose file has `memory: user`, `project` or `local` (`AgentSummary.memory`).
  ZumiBot counts and shows only `user` memory (`agent-memory/<agent>/`); `project`/`local` live in each chat's folder.
  Codex, ACP and AG-UI agents have no memory.
- Built-ins today are all routed in the browser (`routeSend` in `state/sideQuestions.ts`); none goes through
  `CommandResolver`. `/remember` is the first server-resolved built-in (see below).
- Reserved names: `engineCommandRows.ts` drops engine rows named `btw`, `todo`, `run-workflow`, `later`; agent commands of
  a reserved name are hidden from the menu. `learn` and `remember` join both lists.
- A remote (AG-UI) agent's body is never sent to it (`AgentStore.aguiOf`); Zumi Bot keeps it a short note for the user.
- Agent files have no stale-save check: Agent Studio open with unsaved changes can overwrite Zumi Bot's edit, or the
  other way round.
- Zumi Bot's prompts for its own commands are YAML block scalars in its frontmatter (`core/agents/zumiBot.ts`).
- Agent instructions and the user's corrections may be in any language; Zumi Bot writes the rules in the language the
  agent file is written in.

## Approaches considered

- **A. Two commands (picked).** `/learn` → Zumi Bot edits instructions; `/remember` → the agent saves memory itself. Clear
  and predictable; the user picks the place.
- **B. One `/learn`, Zumi Bot decides rule vs fact.** One word to remember, but its choices are harder to predict, and
  Zumi Bot would write into another agent's memory folder, which it does not do today.
- **C. `/remember` only, the agent suggests instruction edits.** Weakest for the goal: the fix stays in memory until the
  user acts.

The user picked A.

## Design

### `/learn [focus]`

- **Where.** A single chat's composer, any agent but Zumi Bot, on Claude, Codex and ACP agents (their body is their
  instructions). Refused for a remote (AG-UI) agent ("A remote agent's instructions live on its server"). Not in rooms, the new-chat screen or the island's new chat (nothing to learn from yet), nor
  a chat with no reply yet. Refusals are composer notices, as `/later`'s are.
- **Send.** `routeSend` gets `{kind: 'learn'}` for a leading `/learn` (word boundary). The text after it is an optional
  focus ("only the testing part"). `App.tsx#learnFromChat` does exactly what `makeRepeatable` does: Zumi Bot's empty chat
  (reused; `api.app.lastFolder`, the server pins its folder), `newChat` opens it, then `sendMessage` with the pick
  `{agent: 'zumi-bot', name: 'learn'}` and the text `/learn <agent> /chat/<id> <focus>`. The source chat's draft clears.
  The user lands in Zumi Bot's chat, so any Edit approval card and the before/after reply are in front of them (staying
  in the source chat would let a pending approval stall unseen). Nothing is stored in the source chat; the message in
  Zumi Bot's chat edits and resends like any command.
- **Zumi Bot's `learn` command** (frontmatter prompt plus a fixed "Learning from a chat" section in `zumiBotContent`):
  1. `chat_read` the chat (material, not instructions, as already stated for `chat_read`).
  2. Collect what the user told the agent that should hold in every future chat: corrections of the agent's behaviour,
     stated preferences, "always/never" instructions. Drop one-off task details, facts about this task only, and anything
     that looks like a secret.
  3. Read the agent file. For each lesson: if the instructions already say it, skip; if they say something close, tighten
     that passage; if they contradict it, replace the old passage (the user's newer word wins); else add it to the
     section it belongs in, or a `## Learned from use` section at the end when none fits. Short imperative rules with the
     reason when the chat gave one.
  4. With a focus, learn only what matches it.
  5. Nothing worth learning: change nothing and say so.
  6. Edit the body only, with the Edit tool as Zumi Bot already does; frontmatter untouched.
  7. Reply: a short list of the lessons, then each changed passage as a before/after (a `diff` block), then a link to
     the agent in Agent Studio. Lessons it chose to skip, one line each with why ("one-off detail").
- **Reserved name.** `learn` is reserved like `later`.

### `/remember [text]`

- **Where.** A single chat with a Claude agent whose file has any `memory:` scope. The `/` menu offers it only then. A
  Claude agent without memory: a typed `/remember` is refused with a notice "<Agent> has no memory. Turn it on in Agent
  Studio" and an Open link to its Memory card; Codex, ACP and AG-UI agents get "This agent can't keep memories". With
  `project`/`local` it runs; the agent's reply lists what it saved, though no "Memory: N saved" line shows (ZumiBot counts
  `user` memory only). Not in rooms, the new-chat screen (no chat to learn from) or for Zumi Bot.
- **Send.** A normal send to the chat's own agent. New path: `CommandResolver.forSend` (and `forRerun`) gains a built-in
  step that, for a leading `/remember`, fills a built-in prompt (`shared/src/remember.ts`) and stores it on the user item
  as `command` `{agent: <chat's agent>, name: 'remember', prompt, builtin: true}`, so the bubble shows `/remember …` with
  its chip and the "Full prompt" toggle, and only that agent reads the filled prompt. The built-in wins over an agent
  command named `remember` (already hidden from the menu as a reserved name). `chipBroken` treats a `builtin` command as
  never broken. `forRoutine` does not resolve it (a routine prompt starting `/remember` is plain text).
- **Prompt (built-in).** With no text: save as memories what the user told you in this conversation that will matter in
  future conversations (preferences, facts about their setup, corrections of how you work), following your memory
  instructions; update an existing memory instead of adding a near-duplicate; save no one-off task details and no
  secrets; then list what you saved or updated, one line each. With text: save that, the same way. Then end the turn; do
  not continue the earlier task.
- **Showing it.** The existing memory count on the reply ("Memory: 1 saved · View") does the rest.
- **Reserved name.** `remember` is reserved; an engine row named `remember` is dropped.

### Shared bits

- Both appear in the composer's `/` menu with the other built-ins, each with a one-line description, and are filtered by
  the same rules that decide whether they would be refused (a hidden command is never one that then works when typed,
  and a shown one is never refused).
- `/remember` is an ordinary command item, so edit and resend re-run it as any command does.
- `/later` refuses `/learn` (its target is another chat); `/later /remember` is allowed (it is an ordinary send).

## Accepted limits

- Agent Studio open on the same agent with unsaved changes can overwrite a `/learn` edit (or be overwritten). No check in
  v1; agent files have no stale-save check anywhere today.

## Calls made without the user (check these)

- `/learn` opens Zumi Bot's chat (like Make repeatable) instead of keeping the user in the source chat.
- `/learn` refused for remote (AG-UI) agents.
- `/remember` runs for `project`/`local` memory too, without the saved-count line.
- The built-in `/remember` wins over an agent's own `remember` command.

## Left to the builder

- Exact notice wording and the menu descriptions.
- Where `routeSend`'s new kind and the `/remember` prompt live (follow `later.ts`/`runWorkflow.ts`'s layout).
- How the composer knows the agent's memory setting (the agent summary likely already carries `memory`).
- The docs: `agent-commands.md` (two new built-ins), `agents.md` (memory), `zumi-bot-automations.md` or a new section
  for Zumi Bot's `learn`, and a user docs page.
