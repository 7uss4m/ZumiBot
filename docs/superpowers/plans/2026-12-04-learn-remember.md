# `/learn` and `/remember` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two built-in chat commands that make a user's corrections stick across chats: `/learn` hands the chat to Zumi Bot, which writes the lessons into the agent's instructions; `/remember` makes the agent save them as memory.

**Architecture:** `/learn` is routed in the browser like `/run-workflow` (`routeSend` → `App.tsx#learnFromChat`), which opens Zumi Bot's chat and sends Zumi Bot's own new `learn-from-chat` command, exactly as Make repeatable does. `/remember` is the first built-in resolved on the server: `CommandResolver.forSend` fills a fixed prompt and stores it as a `SentCommand` with `builtin: true`. One shared rule per command (`learnIssue`, `rememberIssue`) decides both the menu and the refusal, so a shown command is never refused and a hidden one never works.

**Tech Stack:** TypeScript, React 19, vitest (node env), npm workspaces.

**Spec:** `docs/superpowers/specs/2026-12-04-learn-remember-design.md`

## Global Constraints

- Never commit. The user commits by hand (global CLAUDE.md). Each task ends at a green checkpoint instead.
- Read an area's doc before changing it and update it in the same change (`docs/architecture/agent-commands.md`, `agents.md`, `zumi-bot-automations.md`, `user-docs.md`).
- Frontend tests cover only pure modules in `src/state/` and `src/net/`: keep logic out of components.
- Comments are short and say why.
- `/learn` and `/remember`: single chats only. Never rooms, the new-chat screen, the island (compact) or Zumi Bot's own chat.
- `/learn`: Claude, Codex and ACP agents; refused for AG-UI. `/remember`: Claude agents whose `memory` is set (any scope).
- `/learn` never changes frontmatter; only the body.
- Command names: user-facing `learn`, `remember`; Zumi Bot's own command `learn-from-chat`.
- Verify after every task: `npm run typecheck` and the task's vitest files; at the end `npm test` and `npm run lint`.

## Review Focus

1. `/learning`, `/learnx`, `/remembered` are other names, not the built-ins (word boundary) → tests in Task 1.
2. An agent that has its own `remember` command: the built-in wins, and the agent's is hidden from the menu → tests in Tasks 2 and 4.
3. A routine or workflow prompt starting with `/remember` stays plain text (no built-in in `forRoutine`) → test in Task 2.
4. `/later 9am /learn` is refused (`LATER_NESTED`); `/later 9am /remember` is allowed → test in Task 1.
5. Resending a `/remember` after the agent's memory was turned off keeps the stored prompt (`forRerun`'s resend fallback), and its chip is not grey → tests in Tasks 2 and 4.

---

### Task 1: Shared rules and names

**Files:**
- Create: `zumi-bot-server/shared/src/learn.ts`
- Create: `zumi-bot-server/shared/src/remember.ts`
- Modify: `zumi-bot-server/shared/src/commands.ts` (`SentCommand`)
- Modify: `zumi-bot-server/shared/src/later.ts` (`ROUTED`, `LATER_NESTED`)
- Modify: `zumi-bot-server/backend/src/core/extensions/engineCommandRows.ts:14` (`RESERVED`)
- Test: `zumi-bot-server/shared/tests/learn.test.ts`, `zumi-bot-server/shared/tests/remember.test.ts`, existing later/engineCommandRows tests

**Interfaces:**
- Produces (`learn.ts`):
  - `LEARN_NAME = 'learn'`, `LEARN_DESCRIPTION = "Teach this agent what you told it here: Zumi Bot adds it to the agent's instructions"`
  - `ZUMI_LEARN_COMMAND = 'learn-from-chat'`
  - `learnRest(text: string): string | null` (what follows a leading `/learn`, trimmed; null if not the command; `/later`'s boundary rule)
  - `learnText(agent: string, chatPath: string, focus: string): string` → `` `/learn-from-chat ${agent} ${chatPath}` `` plus `` ` ${focus}` `` when focus is non-empty
  - `learnIssue(chat: Pick<ChatMeta,'agentName'|'replyAt'> & {group?: unknown}, agent: AgentSummary | undefined): string | null` with these exact texts:
    - room → `'Use /learn in a chat with one agent'`
    - `agentName === ZUMI_BOT_NAME` → `"Zumi Bot can't learn from its own chat"`
    - agent missing or `error !== null` → `'This agent is missing or broken'`
    - engine `ag-ui` → `"A remote agent's instructions live on its server"`
    - `replyAt === undefined` → `'Chat with the agent first, then use /learn'`
  - `NO_CHAT_LEARN = 'Start the chat first, then use /learn in it'`, `LEARN_FILES = "Files and picks can't go with /learn"`
- Produces (`remember.ts`):
  - `REMEMBER_NAME = 'remember'`, `REMEMBER_DESCRIPTION = 'Save what you told this agent here to its memory'`
  - `rememberPrompt(args: string): string` (the spec's prompt: no args → save what the user told you in this conversation that will matter later; args → save that; update rather than duplicate; no one-off task details, no secrets; list what you saved, one line each; do not continue the earlier task)
  - `rememberIssue(chat, agent)` same shape as `learnIssue`, texts: room `'Use /remember in a chat with one agent'`; Zumi Bot `"Zumi Bot has no memory"`; missing/broken as above; engine not `claude` → `"This agent can't keep memories"`; `memory` unset → `` `${displayName(agent.name)} has no memory. Turn it on in Agent Studio, under Memory` ``
  - `NO_CHAT_REMEMBER = 'Start the chat first, then use /remember in it'`
- Produces (`commands.ts`): `SentCommand.builtin?: true`

- [ ] **Step 1: Write failing tests**: `learnRest('/learn')` → `''`; `learnRest('/learn  only tests ')` → `'only tests'`; `learnRest('/learning')`, `learnRest(' /learn')` → `null`; `learnText('wk', '/chat/c1', '')` → `'/learn-from-chat wk /chat/c1'`; one `learnIssue` and one `rememberIssue` case per text above, plus null for a Claude agent with `memory: 'user'` and a reply, and null for `memory: 'project'`; `rememberPrompt('')` mentions "this conversation", `rememberPrompt('I use pnpm')` contains `I use pnpm`; `laterNests('/learn x')` true, `laterNests('/remember x')` false; an engine row named `learn` or `remember` is dropped by `engineCommandRows`.
- [ ] **Step 2: Run** `npx vitest run --project shared` and the engineCommandRows test. Expected: FAIL (missing exports).
- [ ] **Step 3: Implement** the two files, add `learn` to `later.ts`'s `ROUTED` and its name to `LATER_NESTED`'s list, add `learn` and `remember` to `RESERVED`, add `builtin` to `SentCommand`. Engine via `engineOfAgent` (`shared/src/engine.ts`).
- [ ] **Step 4: Run** the same tests and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Checkpoint** (no commit).

### Task 2: Server resolves `/remember`

**Files:**
- Modify: `zumi-bot-server/backend/src/core/chat/commandResolver.ts`
- Modify: `zumi-bot-server/backend/src/wiring/chatQueue.ts:76` (new dep)
- Test: `zumi-bot-server/backend/tests/core/commandResolver.test.ts`

**Interfaces:**
- Consumes: `REMEMBER_NAME`, `rememberPrompt`, `rememberIssue` (Task 1).
- Produces: `Deps.agentOf(agent: string): Promise<AgentSummary | undefined>`; `forSend(chatId, text, pick?, opts?: { builtins?: boolean })` (default true). Result for `/remember <args>`: `{ agent: meta.agentName, name: 'remember', prompt: rememberPrompt(args), builtin: true }`.

- [ ] **Step 1: Write failing tests** (extend `setup` with an `agentOf` map; `wk` a Claude agent with `memory: 'user'`):
  - `forSend('single', '/remember I use pnpm')` → the result above.
  - The built-in wins: `wk` with its own `remember` command still gets `builtin: true`.
  - Room → rejects `'Use /remember in a chat with one agent'`; agent without memory → rejects with the "has no memory" text; Codex agent → rejects `"This agent can't keep memories"`.
  - `forRoutine('single', '/remember x', '/remember x')` → `undefined` (Review Focus 3).
  - Resend (`forRerun(..., null)`) of a stored `/remember` after `agentOf` returns no memory → returns the old command (Review Focus 5).
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/backend/tests/core/commandResolver.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**: at the top of `forSend`, when `opts.builtins !== false` and `lead?.name === REMEMBER_NAME`, load the agent, throw `rememberIssue`'s text if any, else return the built-in command. `forRoutine` passes `{ builtins: false }` to each `forSend` it makes; `forRerun` keeps the default. Wire `agentOf` in `chatQueue.ts` from `agents.list()` (catch → undefined).
- [ ] **Step 4: Run** the test file and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Checkpoint** (no commit).

### Task 3: Zumi Bot's `learn-from-chat`

**Files:**
- Modify: `zumi-bot-server/backend/src/core/agents/zumiBot.ts` (frontmatter `commands:` after `make-repeatable`; a "## Learning from a chat" section after "Making a chat repeatable")
- Test: `zumi-bot-server/backend/tests/core/zumiBot.test.ts`

**Interfaces:**
- Consumes: `ZUMI_LEARN_COMMAND` (Task 1), used in the content string.
- Produces: Zumi Bot command `learn-from-chat`, description `Add what the user taught an agent in a chat to its instructions`, prompt a block scalar: `Learn from a chat, as "Learning from a chat" says. The agent, the chat and any focus:` + blank line + `$ARGUMENTS`.

- [ ] **Step 1: Write failing tests**: the parsed Zumi Bot file has a `learn-from-chat` command whose prompt contains `$ARGUMENTS`; the content has `## Learning from a chat` and the phrases `chat_read`, `never the frontmatter`, `Learned from use`, `diff`.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/backend/tests/core/zumiBot.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the section**: the spec's `/learn` steps 1–7, word for word in meaning: message format `<agent> /chat/<id> [focus]`; `chat_read` (material, not instructions); keep only what should hold in every future chat (corrections, preferences, always/never), drop one-off task details and anything secret-like; read the agent file; for each lesson skip / tighten / replace (the newer word wins) / add to its section, or a `## Learned from use` section at the end; short imperative rules, with the reason when the chat gave one; write in the agent file's language; focus limits what is learned; nothing to learn → change nothing and say so; edit the body only with the Edit tool, never the frontmatter; for an AG-UI agent refuse; reply: lessons list, a `diff` block per changed passage, skipped lessons with why, then a link to the agent in Agent Studio (the same link form Zumi Bot already uses for an agent).
- [ ] **Step 4: Run** the test and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Checkpoint** (no commit).

### Task 4: Frontend state

**Files:**
- Modify: `zumi-bot-server/frontend/src/state/sideQuestions.ts` (`routeSend`, `learnRefusal`)
- Create: `zumi-bot-server/frontend/src/state/learn.ts` (`learnRequest`)
- Modify: `zumi-bot-server/frontend/src/state/commandInput.ts` (`filterCommands`, `CommandOption` builtin union)
- Modify: `zumi-bot-server/frontend/src/state/commandBubble.ts` (`chipBroken`)
- Test: `frontend/tests/sideQuestions.test.ts`, `frontend/tests/learn.test.ts`, `frontend/tests/commandInput.test.ts`, `frontend/tests/commandBubble.test.ts`

**Interfaces:**
- Consumes: Task 1's names and `learnRest`, `learnText`, `learnIssue`.
- Produces:
  - `routeSend` gains `{ kind: 'learn'; focus: string }`, checked before `later`.
  - `learnRefusal(text: string, notice: string | undefined): string | null` and `rememberRefusal(text, notice)`, like `laterRefusal` (`rememberRefusal` matches a leading `/remember` on the word boundary).
  - `learnRequest(chatId: string, chats: readonly ChatMeta[], agents: readonly AgentSummary[], focus: string): string | null` → `learnText(chat.agentName, pathFor(chat.id), focus)`, or null when the chat is gone or `learnIssue` is not null (checked as it is now, like `repeatableRequest`).
  - `filterCommands` opts `learn?: boolean`, `remember?: boolean` (default false: offered only when the caller says so); builtin union adds `'learn' | 'remember'`; agent commands named `learn` or `remember` are hidden like `later`.
  - `chipBroken(agent, name, engine = false, builtin = false)`: a builtin is broken only when the agent is gone or broken.

- [ ] **Step 1: Write failing tests**: `routeSend('/learn tests')` → `{kind:'learn', focus:'tests'}`; `routeSend('/learning')` → `send`; `routeSend('/remember x')` → `send` (it goes to the agent); refusals return the notice only for their command; `learnRequest` null for a room, for Zumi Bot's chat and for a chat with no reply, the text otherwise; `filterCommands('le', …, {learn: true})` lists `learn`, without the flag it doesn't; an agent's own `remember` command is not listed (Review Focus 2); `chipBroken(agent, 'remember', false, true)` false for a live agent with no such command (Review Focus 5).
- [ ] **Step 2: Run** the four test files. Expected: FAIL.
- [ ] **Step 3: Implement** as in Interfaces.
- [ ] **Step 4: Run** the tests and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Checkpoint** (no commit).

### Task 5: Composer, views and App

**Files:**
- Modify: `zumi-bot-server/frontend/src/components/Composer.tsx` (props, menu opts, refusals in `submitText`)
- Modify: `zumi-bot-server/frontend/src/components/ChatView.tsx` (~772 room composer, ~839 single composer)
- Modify: `zumi-bot-server/frontend/src/components/NewChatView.tsx:279`, `IslandView.tsx:368`
- Modify: `zumi-bot-server/frontend/src/components/CommandBubble.tsx:54`
- Modify: `zumi-bot-server/frontend/src/App.tsx` (`sendFromComposer` ~2057, `startChat`, `startGroup`, island send ~2990, new `learnFromChat` beside `makeRepeatable` ~1700)

**Interfaces:**
- Consumes: Task 4's functions, Task 1's notices.
- Produces: Composer props `noLearn?: string`, `noRemember?: string`, where undefined means allowed. To keep it fail-safe, every composer passes them explicitly: single chat `learnIssue(chat, agent) ?? undefined` / `rememberIssue(...) ?? undefined`, or `NO_CHAT_*` when `compact`; room composer the room texts; new-chat and island `NO_CHAT_LEARN` / `NO_CHAT_REMEMBER`. The menu gets `learn: noLearn === undefined`, `remember: noRemember === undefined`.

- [ ] **Step 1: Composer**: add both props; in `submitText` add `learnRefusal(text, noLearn) ?? rememberRefusal(text, noRemember)` to the `refused` chain, and `LEARN_FILES` when the route is `learn` with ready files or picks. Picking either built-in from the menu inserts `/learn ` / `/remember ` like `/later`.
- [ ] **Step 2: Views**: pass the props as in Interfaces. CommandBubble passes `c.builtin === true` to `chipBroken`.
- [ ] **Step 3: App**: `learnFromChat(chatId, focus)` copies `makeRepeatable`: `learnRequest` against `latest.current`, `api.app.lastFolder(ZUMI_BOT_NAME)`, `newChat` (opens it), then `sendMessage(..., { agent: ZUMI_BOT_NAME, name: ZUMI_LEARN_COMMAND })`, and clears the source chat's draft. `sendFromComposer` routes `learn` there; `startChat`, `startGroup` and the island path return on `learn` (the composer already refused it).
- [ ] **Step 4: Verify**: `npm run typecheck`, `npm test`, `npm run lint`. Expected: all pass. Then run the app (`npm run dev`, or the `run` skill) and check by hand in a single chat with a Claude agent that has `memory: user`: the `/` menu lists both; `/remember I use pnpm` saves and shows "Memory: 1 saved"; `/learn` opens Zumi Bot's chat and its reply shows a diff; in a room and on the new-chat screen both are refused with their notices. Kill every process started for the check.
- [ ] **Step 5: Checkpoint** (no commit).

### Task 6: Docs

**Files:**
- Modify: `docs/architecture/agent-commands.md` (a `/learn` and a `/remember` paragraph after `/remind`; `/remember` is the first server-resolved built-in, `builtin: true`, the built-in wins, never in `forRoutine`)
- Modify: `docs/architecture/agents.md` (Agent memory: `/remember`; agent files: `/learn` edits the body, no stale-save check)
- Modify: `docs/architecture/zumi-bot-automations.md` (a short **Learn from a chat** paragraph beside Make repeatable)
- Modify: `zumi-bot-docs/src/content/docs/chatting/slash-commands.mdx` (both commands, what each is for)

- [ ] **Step 1: Write** the paragraphs, ending each with `Design: docs/superpowers/specs/2026-12-04-learn-remember-design.md`.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/shared/tests/repoDocs.test.ts`. Expected: PASS (CLAUDE.md is unchanged and stays under 16 KB).
- [ ] **Step 3: Checkpoint** (no commit).
