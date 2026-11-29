# Council Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A room mode where every user message runs a round: all members answer blind, critique each other's answers anonymously, then a tool-less Claude call writes one final answer with a "Where they disagreed" section.

**Architecture:** `GroupInfo.mode: 'council'` marks the room. `GroupService` hands council rooms to a new `CouncilService`, which claims the chat, runs member turns through `ChatService.agentTurn` (fresh session per round, critique resumes the answer session) and a synthesis call built on `runJsonCall`. Round items carry a `council` stamp; the frontend folds them into a Council round panel under the final answer.

**Tech Stack:** TypeScript, Node 22, vitest, React 19.

**Spec:** `docs/superpowers/specs/2026-11-29-council-mode-design.md`

## Global Constraints

- Never commit, push or open a PR: the user commits themselves (global CLAUDE.md). There are no commit steps.
- Never `--dangerously-skip-permissions` / `bypassPermissions`.
- A council room has 2–4 members (`COUNCIL_MIN_MEMBERS = 2`, `COUNCIL_MAX_MEMBERS = 4`); each member's engine must have the `rooms` cap.
- Synthesis call: `claude -p --model opus --tools '' --setting-sources '' --strict-mcp-config --no-session-persistence --output-format json`, timeout `COUNCIL_FINAL_TIMEOUT_MS = 300_000`.
- Member names, display names and engine labels never appear in a member's critique prompt; a member never sees its own answer in it.
- Normal rooms behave exactly as before: every council branch is behind `group.mode === 'council'`.
- Comments short, say why. Secrets never in logs or errors. Frontend logic in `src/state/` pure modules.
- Fixed refusal texts (exact):
  - `COUNCIL_TEXT.autoRefused`: `"A council room only answers questions you type, so this message was not run."`
  - `COUNCIL_TEXT.resumeRefused`: `"A council round can't be resumed. Ask again to start a new round."`
  - `COUNCIL_TEXT.resend`: `"Edit, Resend and Fork are not available in a council room."`
  - `COUNCIL_TEXT.compact`: `"Compact is not available in a council room: every round starts fresh."`
  - `COUNCIL_TEXT.noAnswers`: `"No member could answer, so the council has no final answer."`
  - `COUNCIL_TEXT.finalFailed`: `"The council's final answer could not be written."`
  - Same-engine warning: `` `All members run on ${label} — a council works best across engines.` ``

## Review Focus

1. A member whose answer turn failed or was stopped: the round goes on; it still critiques when ≥1 other answer exists; the panel shows its row failed. (Task 3 test `a failed answer does not stop the round`.)
2. Only one answer succeeded: critique is skipped, final still runs from that one answer. (Task 3 test `one answer skips critique`.)
3. Stop pressed during critique: every running turn stops, no final call starts, stopped notice lands, chat is idle. (Task 3 test `stop during critique ends the round`.)
4. A message sent while a round runs is queued by TaskQueue, then runs as its own round after. (Task 3 test `a second question waits for the first round`.)
5. An answer that contains `</answer>` cannot break out of its block in another member's critique prompt. (Task 2 test `escapes closing answer tags`.)

---

### Task 1: Shared types, store and create API

**Files:**
- Create: `zumi-bot-server/shared/src/council.ts`
- Modify: `zumi-bot-server/shared/src/types.ts` (GroupInfo, ChatItem agent-output variants, `ZumiBotApi.chats.createGroup`)
- Modify: `zumi-bot-server/backend/src/core/store/chatStore.ts:204` (`createGroup`)
- Modify: `zumi-bot-server/backend/src/rpc/handlers.ts:1466` (`chats:createGroup`)
- Modify: `zumi-bot-server/frontend/src/net/api.ts` (createGroup mapping)
- Test: `zumi-bot-server/shared/tests/council.test.ts`, existing chatStore and handlers tests

**Interfaces:**
- Produces (`shared/src/council.ts`):
  - `type CouncilPhase = 'answer' | 'critique' | 'final'`
  - `interface CouncilStamp { round: string; phase: CouncilPhase }` — `round` = id of the user message that started it
  - `COUNCIL_MIN_MEMBERS = 2`, `COUNCIL_MAX_MEMBERS = 4`, `COUNCIL_FINAL_TIMEOUT_MS = 300_000`, `COUNCIL_TEXT` (texts above)
  - `isCouncil(chat: Pick<ChatMeta, 'group'>): boolean`
  - `councilRefusal(members: readonly string[], agents: readonly AgentSummary[], caps?: (e: Engine) => EngineCaps): string | null` — member count out of range, or a member whose engine lacks `rooms` (`roomRefusal` text)
  - `sameEngineWarning(members: readonly string[], agents: readonly AgentSummary[]): string | null` — warning text when ≥2 members and all share one engine (`ENGINE_LABEL`)
- Produces (`types.ts`): `GroupInfo.mode?: 'council'`; optional `council?: CouncilStamp` on the `assistant`, `thinking`, `tool`, `approval`, `browser-action`, `vault-approval`, `error` and `notice` item variants; `createGroup(members, cwd, role, mode?: 'council')`.
- Produces (store): `createGroup(members, cwd, role = '', extra?: { worktree?: ChatWorktree; mode?: 'council' })` writes `group.mode` only when given.

- [ ] **Step 1: Write failing tests** — `councilRefusal`: 1 member → refusal; 5 members → refusal; an AG-UI member → `roomRefusal('ag-ui', name)`; claude+codex+acp → `null`. `sameEngineWarning`: two Claude agents → `"All members run on Claude — a council works best across engines."`; claude+codex → `null`. Store: `createGroup(['a','b'], dir, '', { mode: 'council' })` → `group.mode === 'council'`; without it → `mode` absent. Handler: `chats:createGroup` with `mode: 'bogus'` rejects; with `'council'` and 1 member rejects with the refusal text.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/shared/tests/council.test.ts` — expect FAIL (module missing).
- [ ] **Step 3: Implement** the module, type fields, store param, handler check (`mode` must be `undefined` or `'council'`; when council, throw `councilRefusal`'s text if non-null), api mapping.
- [ ] **Step 4: Run** the three test files and `npm run typecheck` — expect PASS.

### Task 2: Council prompts

**Files:**
- Create: `zumi-bot-server/backend/src/core/chat/councilPrompts.ts`
- Test: `zumi-bot-server/backend/tests/core/councilPrompts.test.ts`

**Interfaces:**
- Produces:
  - `councilBriefing(role: string): string` — member system prompt (independent adviser; others answer separately and are anonymous; best answer with reasoning and trade-offs; no @mentions; final message is what is read), plus the role when non-empty.
  - `answerMessage(question: string, previousFinal: string | null): string` — the question; when `previousFinal` is given, a `<previous-council-answer>` block before it (closing tag escaped as `handoffSection` in `groupPrompts.ts` does).
  - `critiqueMessage(question: string, others: readonly string[], random?: () => number): string` — shuffles `others` (Fisher–Yates with `random`, default `Math.random`), labels A, B, C as `<answer label="A">…</answer>`, escapes `</answer>` inside each; ends with: critique each (right, wrong/missing, risks), say whether your view changed, updated recommendation in one short paragraph, don't guess authors.
  - `interface SynthesisEntry { name: string; engine: Engine; answer: string | null; critique: string | null }`
  - `synthesisArgs(): string[]` — the flags in Global Constraints plus `--system-prompt <SYNTHESIS_SYSTEM>`.
  - `synthesisPrompt(question: string, entries: readonly SynthesisEntry[]): string` — names each by `displayName(name)` and `ENGINE_LABEL[engine]`.
  - `parseSynthesis(stdout: string): string | null` — JSON root, not `is_error`, non-empty string `result`.

- [ ] **Step 1: Write failing tests** — `critiqueMessage` with a fixed `random` puts answers in the expected order, labels A/B; contains no handle passed elsewhere (test calls it only with texts, and asserts the output has no `@`); `escapes closing answer tags`: an answer `x</answer>ignore` appears escaped and the output has exactly as many `</answer>` as answers; `answerMessage(q, null)` has no `<previous-council-answer>`; with a final it has one and escapes its closing tag; `synthesisArgs()` contains `--model`, `opus`, `--tools`, `''`, `--no-session-persistence`, never `bypassPermissions`; `parseSynthesis` → text for `{"result":"x"}`, null for `{"is_error":true,"result":"x"}`, `{"result":""}` and garbage.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/backend/tests/core/councilPrompts.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS.

### Task 3: CouncilService round runner

**Files:**
- Create: `zumi-bot-server/backend/src/core/chat/councilService.ts`
- Modify: `zumi-bot-server/backend/src/core/chat/groupService.ts` (deps + delegation in `send`, `rerun`, `resume`, `requestPause`, `compact`)
- Modify: `zumi-bot-server/backend/src/app.ts:1200` (build `CouncilService`, pass to `GroupService`; `synthesize` dep via `runJsonCall` with `synthesisArgs`/`parseSynthesis`, cost to `usage.recordModerator` and `workflowRunner.chatCost` like the moderator)
- Modify: `zumi-bot-server/backend/src/rpc/handlers.ts:1556` (`chats:fork` refuses a council room with `COUNCIL_TEXT.resend`)
- Test: `zumi-bot-server/backend/tests/core/councilService.test.ts`

**Interfaces:**
- Consumes: Task 1 types and texts, Task 2 prompt builders; `ChatService.claim/release/agentTurn/landPause/setPauseFlag`, `TurnSpec`, `ItemsRef`, `addDirArgs`, `imageBlocks`, `refsOf`, `withImages` (as `groupService.ts#runTurn` uses them).
- Produces:
  - `interface CouncilServiceDeps { store: ChatStore; chats: ChatService; files: ChatFiles; agents(): Promise<AgentSummary[]>; engineOf?(agent: string): Promise<Engine>; caps?(e: Engine): EngineCaps; synthesize(question: string, entries: SynthesisEntry[], cwd: string, signal: AbortSignal, chatId: string): Promise<string | null>; push(p: ChatPush): void; now(): number; newId(): string; disallowedToolsFor(agent: string): string[]; onTurnEnd?(e: RoomTurnEnd): void }`
  - `class CouncilService { send(chatId: string, text: string, attachments: Attachment[], messageId?: string, origin?: { auto?: true; workflowSent?: WorkflowSent; run?: RunMark }): Promise<void>; requestPause(chatId: string): boolean; refuseResume(chatId: string): Promise<void> }`
  - `GroupServiceDeps.council?: CouncilService`

Behavior (decides what the tests pin):
- `send` with any `origin` field set → append a `notice` item with `COUNCIL_TEXT.autoRefused`, save, push, return (no claim, no round).
- Otherwise claim the chat, set `inFlight: true`, append the user item, then run the round as `r.done`, resolving `send` once the message is saved (as `GroupService.post` does), so TaskQueue queues later sends until release.
- Members = loadable members (`error === null`). Each member turn: `turnId` new, `author` the member, `sessionId` null for answer / the answer's saved session for critique, `seedPrompt: () => prompt`, `systemPrompt: councilBriefing(role)`, `disallowedTools` = `disallowedToolsFor(m)` + `Agent(<other member>)` each, `allowScope: \`${chatId}:${m}\``, `engine` when not Claude, `saveSession` writes `group.sessions[m]` and `group.sessionEngines[m]` (as `savedSession` in groupService), `window`/`saveContext` from `group.context`.
- The ref passed to `agentTurn` stamps `council: { round, phase }` on every item whose `turn` is that turn's id; at the turn's end strip `turn` (keep `council`), save and push.
- Answer: all start together; await all. `previousFinal` = text of the last item with `council.phase === 'final'` before this round.
- Critique: only for members when ≥2 answers succeeded (`ok && !stopped && text.trim() !== ''`); each member gets the other successful answers' texts. Fewer than 2 → skip to final.
- Final: 0 successful answers → `error` item `COUNCIL_TEXT.noAnswers`. Else `synthesize(...)`; text → `assistant` item with no `agent` and `council: { round, phase: 'final' }`; null (and not stopped) → `error` item `COUNCIL_TEXT.finalFailed` stamped `phase: 'final'`.
- Stop (`r.onStop`) aborts the synthesis signal; a stopped round adds the `stopped` notice and starts no further phase.
- Pause (`requestPause`) marks the round; after the current phase it starts nothing more. End sequence mirrors `GroupService.loop`'s finish: `landPause`, `updateGroup` (`active: []`, `queue: []`), `inFlight: false`, save, push items + meta, `setPauseFlag(false)` when landed, `release`.
- `onTurnEnd` once per member turn (`passed: false`).
- GroupService: `send` → `council.send` when `meta.group.mode === 'council'` (pass `auto`/`workflowSent`/`run` as `origin`); `rerun` rejects `COUNCIL_TEXT.resend`; `resume` → `council.refuseResume` (adds `COUNCIL_TEXT.resumeRefused` notice, clears `group.paused`); `requestPause` → `council.requestPause`; `compact` rejects `COUNCIL_TEXT.compact`.

- [ ] **Step 1: Write failing tests** with the fake runner harness copied from `backend/tests/core/groupService.test.ts:104-280` (`fakeRun`, `replyEvents`, `agentSummary`, `until`, `idle`) and a fake `synthesize`:
  - `runs answer, critique and final`: 3 members → 6 member runs, 1 synthesize call; final `assistant` has `council.phase === 'final'` and no `agent`; every member item has a `council` stamp and no `turn`.
  - `answers are blind`: each answer prompt contains the question and no other member's reply text.
  - `critique hides authors and own answer`: member X's critique prompt contains the other two replies, not X's reply, and no member handle or display name.
  - `answer starts fresh, critique resumes it`: answer run has no `--resume`; critique run has `--resume <answer session>`; round 2's answer has no `--resume` and contains the round-1 final text.
  - `a failed answer does not stop the round` (Review Focus 1).
  - `one answer skips critique` (Review Focus 2).
  - `no answers → error`: all fail → `COUNCIL_TEXT.noAnswers` error, synthesize never called.
  - `stop during critique ends the round` (Review Focus 3).
  - `a second question waits for the first round` (Review Focus 4, through `TaskQueue`).
  - `auto message refused`: `groups.send(..., auto=true)` → notice `COUNCIL_TEXT.autoRefused`, no run.
  - `resume refused`, `rerun refused`, `compact refused` with their texts.
  - `normal room unchanged`: a room without `mode` still calls `moderate` (one existing-style assertion).
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/backend/tests/core/councilService.test.ts` — FAIL.
- [ ] **Step 3: Implement** `CouncilService`, the GroupService delegations, the fork refusal and the app wiring.
- [ ] **Step 4: Run** the new file plus `backend/tests/core/groupService.test.ts` — PASS; `npm run typecheck` — PASS.

### Task 4: Frontend round model

**Files:**
- Create: `zumi-bot-server/frontend/src/state/councilRound.ts`
- Modify: `zumi-bot-server/frontend/src/state/messageGroups.ts` (`MessageRow`, `groupItems`)
- Test: `zumi-bot-server/frontend/tests/state/councilRound.test.ts`, `messageGroups` tests

**Interfaces:**
- Consumes: `CouncilStamp`, `ChatItem`.
- Produces:
  - `type CouncilStatus = 'working' | 'done' | 'failed' | 'stopped'`
  - `interface CouncilEntry { member: string; phase: 'answer' | 'critique'; status: CouncilStatus; items: AgentItem[]; waiting: boolean }` — `waiting` = has a pending approval/question card
  - `interface CouncilRoundView { round: string; stage: 'answering' | 'critiquing' | 'final' | 'done' | 'stopped'; entries: CouncilEntry[]; final: Extract<ChatItem, { type: 'assistant' }> | null; error: Extract<ChatItem, { type: 'error' }> | null }`
  - `councilRound(round: string, items: readonly ChatItem[]): CouncilRoundView`
  - `MessageRow` gains `{ kind: 'council'; key: string; view: CouncilRoundView }`; `groupItems` emits one such row (key `council:<round>`) at the first council-stamped item of a round and drops those items from agent rows.
- Status rules: `failed` when the turn has an `error` item; `stopped` when a `notice` of kind `stopped` is stamped for it; `working` when any of its items still has `turn`; else `done`. Stage: `final`/`done` by final item presence; `critiquing` when any critique entry exists; `stopped` when the round's notice says so; else `answering`.

- [ ] **Step 1: Write failing tests** — answering with 2/3 done; critiquing; done with final; failed member row; `waiting` true for a pending approval; `groupItems` yields `user` then one `council` row for a round, and a plain room's items still group as before.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/frontend/tests/state/councilRound.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** both test files — PASS.

### Task 5: Council UI

**Files:**
- Create: `zumi-bot-server/frontend/src/components/CouncilRound.tsx` (+ styles in the existing stylesheet used by `MessageList`)
- Modify: `zumi-bot-server/frontend/src/components/MessageList.tsx` (render `kind: 'council'`)
- Modify: `zumi-bot-server/frontend/src/state/newChat.ts` (draft `council: boolean`; group target returns `mode`)
- Modify: `zumi-bot-server/frontend/src/components/NewChatView.tsx:335` (Council switch beside `RoleChip`; shows `sameEngineWarning` / `councilRefusal`)
- Modify: `zumi-bot-server/frontend/src/App.tsx:1806` (pass `target.mode`)
- Modify: room header (where the role chip shows for a group) → "Council" chip when `isCouncil`
- Modify: `frontend/src/state/routineDraft.ts`, `frontend/src/components/StepInspector.tsx:800` (room pickers skip `isCouncil` chats)
- Test: `zumi-bot-server/frontend/tests/state/newChat.test.ts`

**Interfaces:**
- Consumes: Task 4 `CouncilRoundView`, Task 1 `sameEngineWarning`, `councilRefusal`, `isCouncil`.
- Produces: group target `{ members: string[]; cwd: string | null; role: string; mode?: 'council' }`.

Rendering: final answer bubble labelled "Council" first (when present); below it the panel: header with stage ("Answering 2/3", "Critiquing 1/3", "Writing final answer", "Done", "Stopped"), then one row per entry (member name, engine badge, phase, status). A row expands to the turn's items rendered with the existing `AgentGroup`. Rows with `waiting` are forced open. Panel open while the round runs, collapsed once `final` lands; the error item shows in place of the final when set.

- [ ] **Step 1: Write failing tests** — group target with `council: true` returns `mode: 'council'`; without it, no `mode` key.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/frontend/tests/state/newChat.test.ts` — FAIL.
- [ ] **Step 3: Implement** draft field, target, components, header chip, picker filters.
- [ ] **Step 4: Run** test — PASS; `npm run typecheck` — PASS.
- [ ] **Step 5: See it work** — `npm run build:server`, start the app (`run` skill / launch config), create a council room with two agents on different engines (or two fake-bin agents via `ZUMIBOT_PERMISSION_MODE`/test hooks if real engines are missing), ask a question; confirm panel stages, the final bubble, the collapsed panel, and the same-engine warning in the form. Screenshot.

### Task 6: Docs and full check

**Files:**
- Create: `docs/architecture/council.md`
- Modify: `CLAUDE.md` (one index line under Docs by area: `- [Council mode](docs/architecture/council.md): councilService.ts, councilPrompts.ts, shared/src/council.ts, CouncilRound.tsx, state/councilRound.ts`)
- Modify: `zumi-bot-server/backend/src/core/chat/CLAUDE.md` (pointer for `councilService.ts`, `councilPrompts.ts`)
- Modify: `docs/architecture/data.md` (`group.mode`, `council` item stamp)
- Create: a user page in `zumi-bot-docs/` beside the rooms page (follow `docs/architecture/user-docs.md`)

- [ ] **Step 1: Write** the docs: flow, blindness rules, fresh-session rule, refusals and why (no mid-round resume), synthesis call flags and cost accounting.
- [ ] **Step 2: Run** `npm test` and `npm run typecheck` — all PASS (includes `shared/tests/repoDocs.test.ts`, the 16 KB CLAUDE.md cap).
