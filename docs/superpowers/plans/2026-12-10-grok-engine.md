# Native Grok Build Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A ZumiBot agent with `provider: grok` runs its turns on xAI's Grok Build CLI over ACP (`grok agent stdio`), with a model picker and approval cards.

**Architecture:** Mirror the native Antigravity engine (`provider: agy`, commit `2bc6a7e8` + `c48e0bb7`): `'grok'` joins `Engine`/`Provider`, a `GrokEngine` adapter feeds the existing `startAcp` runner, a locator + `grok models` probe back an `agents:grokInfo` RPC, and every exhaustive `Record<Engine, …>`/switch gets a `grok` case. Where Grok behaves like `agy`, copy `agy`'s case; differences are listed in Global Constraints.

**Tech Stack:** TypeScript, Node ≥ 22, vitest, React 19. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-10-grok-engine-design.md`

## Global Constraints

- Argv is exactly `['agent', 'stdio']`. Never `--always-approve`, never `/always-approve`, never `bypassPermissions`, never `--no-auto-update` (`grok agent` rejects it — verified).
- **No effort picker for Grok.** Probe 2026-12-10: `grok agent --reasoning-effort <e> stdio` warns "has no effect on Grok's background service" (also with `--no-leader`). `engineEfforts('grok')` returns `[]`. (Deviation from the approved spec; reported to the user.)
- Modes: ZumiBot `manual` → ACP mode `default`, `plan` → ACP mode `plan`. No `auto` (Turbo) and no `acceptEdits` for Grok: `AUTO_OFFERED.grok = false`, `modeFits('grok', m)` true only for `manual` and `plan`.
- Model: via `session/set_config_option` (`configId: 'model'`) by passing `model` to `startAcp` — the runner's existing path. Ids seen: `grok-4.7`, `grok-4.6`, `composer-2.5`, `grok-4.5`.
- System prompt: no ACP slot; the runner's existing first-prompt preamble (`acpPreamble`) carries it. No runner change for this.
- `GROK_CAPS` = `AGY_CAPS` copied verbatim (`files`, `rooms`, `questions`, `models`, `bridges` as `agy` has them; everything else `false`).
- `ENGINE_LABEL.grok = 'Grok'`. Override env var: `ZUMIBOT_GROK_BIN`.
- Refusal copy pattern: replace "Antigravity" with "Grok" and "Antigravity CLI (`agy`)" with "Grok Build CLI (`grok`)"; `notFound: 'Grok Build CLI (\`grok\`) not found. Install it and run \`grok login\` on this machine.'`, `signedOut: 'Grok Build CLI (\`grok\`) is not signed in on this machine. Run \`grok login\` in a terminal.'`.
- No git commits by the implementer: the user commits (global rule). Each task ends with its tests green instead.
- Worktree has `node_modules/@zumibot/*` symlinks; run commands from the worktree root.

## Review Focus

1. `grok` not installed → chat shows `GROK_REFUSALS.notFound`, Agent Studio card says not found, no crash — test in Task 3 (`createGrokInfo` with `locate` → null) and Task 4 (engine `locate`).
2. `grok models` output with the "You are logged in with …" banner, a `(default)` marker and ANSI codes → only ids, default first unchanged order — test in Task 3.
3. A chat saved in `acceptEdits` or with server mode `auto` on a Grok agent → runs as `manual` (`default` ACP mode), never Turbo — test in Task 2 (`modeFits`) and Task 4 (`grokAcpMode`).
4. An agent switched from Claude to Grok keeps a Claude model like `opus` → model dropped to CLI default, not sent — test in Task 4 (`grokModel('opus')` → undefined).
5. Signed out (`authRequired`) → `GROK_REFUSALS.signedOut`, not the generic ACP text — test in Task 4 (passes `signedOutText`).

---

### Task 1: Shared engine types (`'grok'` in `Engine`)

**Files:**
- Modify: `zumi-bot-server/shared/src/engine.ts` (Engine, ENGINE_LABEL, PROVIDERS, `GrokInfo`, `GROK_CAPS`, CAPS, `GROK_REFUSALS`, every `case 'agy'`)
- Modify: `zumi-bot-server/shared/src/chatModel.ts:44` (`modelFits` case)
- Modify: `zumi-bot-server/shared/src/chatRun.ts:26-36` (`engineEfforts`, `modeFits`)
- Modify: `zumi-bot-server/shared/src/connectors.ts:569,594` (`CONNECTOR_TEXT.grok = 'Grok agents cannot use claude.ai connectors.'`)
- Modify: `zumi-bot-server/shared/src/types.ts:759` (`grokInfo(): Promise<import('./engine').GrokInfo>` in `ZumiBotApi`)
- Test: `zumi-bot-server/shared/tests/engine.test.ts`, `zumi-bot-server/shared/tests/chatRun.test.ts`

**Interfaces:**
- Produces: `Engine` includes `'grok'`; `Provider` includes `'grok'`; `export type GrokInfo = CliInfo`; `export const GROK_REFUSALS` (same keys as `AGY_REFUSALS`); `modelFits('grok', m)` = same rule as `agy`.

- [ ] **Step 1: Write failing tests** in `shared/tests/engine.test.ts`: `parseProvider('grok') === 'grok'`; `ENGINE_LABEL.grok === 'Grok'`; `engineCaps('grok')` deep-equals `engineCaps('agy')`; `capRefusal('grok', 'pause')` contains `'Grok'`; `GROK_REFUSALS.notFound` contains `` `grok` ``. In `chatRun.test.ts`: `engineEfforts('grok')` → `[]`; `modeFits('grok','manual')`, `modeFits('grok','plan')` true; `modeFits('grok','acceptEdits')` false. In a chatModel test: `modelFits('grok','grok-4.7')` true, `modelFits('grok','opus')` false, `modelFits('grok','inherit')` false.
- [ ] **Step 2:** `npx vitest run --project shared` → FAIL.
- [ ] **Step 3:** Add `'grok'` everywhere above; `modeFits = (engine, mode) => engine === 'claude' || engine === 'agy' || mode === 'manual' || (engine === 'grok' && mode === 'plan')`.
- [ ] **Step 4:** `npx vitest run --project shared` → PASS.
- [ ] **Step 5:** `npm run typecheck` → errors only in backend/frontend `Record<Engine, …>`/switch sites. Save that list: it is the work list for Tasks 5 and 6.

### Task 2: Frontend run pickers for Grok

**Files:**
- Modify: `zumi-bot-server/frontend/src/state/runPickers.ts` (mode help text, `MODE_LINE.grok`, `AUTO_OFFERED.grok = false`)
- Test: `zumi-bot-server/frontend/tests/runPickers.test.ts`

**Interfaces:**
- Consumes: Task 1 `modeFits`, `engineEfforts`.

- [ ] **Step 1: Failing tests:** the Grok picker offers exactly `['manual', 'plan']` (no `auto`, no `acceptEdits`); no effort picker for a Grok chat; a stored `acceptEdits` on a Grok chat reads as `manual`.
- [ ] **Step 2:** `npx vitest run --project frontend runPickers` → FAIL.
- [ ] **Step 3:** Copy: `manual: "Ask permissions: Grok asks before edits and commands according to Grok's own settings."`, `plan: 'Plan mode: Grok plans first before making changes.'`; `MODE_LINE.grok = { manual: "Asks before edits and commands per Grok's settings", plan: 'Plans first before making changes' }`.
- [ ] **Step 4:** Run → PASS.

### Task 3: Locator and `grok models` probe

**Files:**
- Create: `zumi-bot-server/backend/src/core/grok/grokLocator.ts`
- Create: `zumi-bot-server/backend/src/core/grok/grokInfo.ts`
- Test: `zumi-bot-server/backend/tests/core/grokInfo.test.ts`

**Interfaces:**
- Produces: `locateGrok(d: LocateDeps): Promise<string | null>`; `defaultGrokLocateDeps(override: string | null, pathEnv?: string): LocateDeps` (reads `ZUMIBOT_GROK_BIN`); `createGrokInfo(d: { locate(): Promise<string|null>; list(bin: string): Promise<string[]> }): () => Promise<GrokInfo>`; `parseGrokModels(output: string): string[]`; `listGrokModels(bin: string, o?: { env?: NodeJS.ProcessEnv; timeoutMs?: number }): Promise<string[]>`.

- [ ] **Step 1: Failing tests:** `parseGrokModels` on the real output below returns `['grok-4.7','grok-4.6','composer-2.5','grok-4.5']`; same with ANSI colour codes around ids; empty/garbage → `[]`; `createGrokInfo` with `locate → null` → `{ found: false, models: [] }`; list throws → `{ found: true, models: [] }` and the next call retries; first non-empty list is cached.

```
You are logged in with cursor.com.

Default model: grok-4.7

Available models:
  * grok-4.7 (default)
  - grok-4.6
  - composer-2.5
  - grok-4.5
```

- [ ] **Step 2:** `npx vitest run zumi-bot-server/backend/tests/core/grokInfo.test.ts` → FAIL.
- [ ] **Step 3:** Implement. Parser: only lines after `Available models:`, each matching `^[*-]\s+(<MODEL_ID>)`; no effort-suffix stripping. `createGrokInfo` and `listGrokModels` follow `agyInfo.ts` exactly (spawn `[bin, ['models']]`, `cwd: homedir()`, 15 s timeout, error text "Grok did not answer" / "Grok could not start" / "Grok model list failed").
- [ ] **Step 4:** Run → PASS.

### Task 4: `GrokEngine` adapter

**Files:**
- Create: `zumi-bot-server/backend/src/core/engines/grokEngine.ts`
- Test: `zumi-bot-server/backend/tests/core/grokEngine.test.ts` (model it on `agyEngine.test.ts`)

**Interfaces:**
- Consumes: `AcpRunOptions`, `AcpStart` from `core/acp/acpRunner`; `EngineAdapter`, `RunHandle`, `TurnStart` from `core/engines/engine`; `GROK_REFUSALS`, `modelFits`.
- Produces: `grokModel(raw: string | null | undefined): string | undefined`; `grokStartOf(start: TurnStart): AcpStart`; `grokArgs(): string[]`; `grokAcpMode(mode?: RunMode): 'default' | 'plan'`; `interface GrokTurnConfig { model?: string; permissionMode?: RunMode; systemPrompt: string; requestTag: string }`; `interface GrokEngineDeps { caps(): EngineCaps; locate(): Promise<string|null>; run(o: AcpRunOptions): RunHandle }`; `grokEngine(d: GrokEngineDeps): EngineAdapter<GrokTurnConfig>` with `engine: 'grok'`.

- [ ] **Step 1: Failing tests:** `grokArgs()` → `['agent','stdio']`; `grokAcpMode('plan')` → `'plan'`; `grokAcpMode` of `'auto'`, `'acceptEdits'`, `'manual'`, `undefined` → `'default'`; `grokModel('grok-4.7')` → `'grok-4.7'`; `grokModel('opus')`, `grokModel('inherit')`, `grokModel('  ')` → `undefined`; `grokStartOf` resume passes `sessionId`, fork throws; `start` with a compact action throws; `start` passes `signedOutText: GROK_REFUSALS.signedOut`, `modelFailedText: GROK_REFUSALS.modelFailed`, `mode`, `model` (only when set), `systemPrompt`, `requestTag`, and **no `effort` key** to `d.run`.
- [ ] **Step 2:** `npx vitest run zumi-bot-server/backend/tests/core/grokEngine.test.ts` → FAIL.
- [ ] **Step 3:** Implement, copying `agyEngine.ts` minus `addDirs`, `effort` and the Turbo flag.
- [ ] **Step 4:** Run → PASS.

### Task 5: Backend wiring (chats, rooms, side, extensions, RPC)

**Files:**
- Modify: `backend/src/wiring/engines.ts` (`grokLocate` cached like `agyLocate`, `grokInfo`), `backend/src/app.ts:265,570,1244`, `backend/src/rpc/handlers/deps.ts:287` (`grokInfo?(): Promise<GrokInfo>`), `backend/src/rpc/handlers/agentsHandlers.ts:19,61,126` (`'agents:grokInfo'`), `backend/src/core/chat/chatService.ts` (every `agy` branch), `backend/src/core/chat/sessionPoints.ts:33` (`grok: false`), `backend/src/wiring/side.ts:240`, `backend/src/wiring/invites.ts:56` (Turbo check stays `agy`-only; add nothing unless typecheck asks), `backend/src/core/extensions/sanitize.ts:30,330`, `backend/src/core/extensions/extensionsService.ts:202 (grok: null),593,742`, `backend/src/core/agents/zumiBot.ts:119,228,242` (Grok lines mirroring the Antigravity ones; example model `grok-4.7`; "Grok Build CLI (`grok`)"), and any other site Task 1 Step 5 listed.
- Modify: `backend/tests/rpc/handlerKeys.test.ts`, `backend/tests/rpc/handlers.test.ts` (add `grokInfo`)
- Test: `backend/tests/core/chatServiceAcp.test.ts` or a new `chatServiceGrok.test.ts`

**Interfaces:**
- Consumes: Tasks 1, 3, 4. `chatService` builds `GrokTurnConfig` where it builds `AgyTurnConfig`: `model: grokModel(agentOrChatModel)`, `permissionMode`, `systemPrompt`, `requestTag`.

- [ ] **Step 1: Failing test:** a chat on a `provider: grok` agent with the fake ACP agent (`backend/tests/fixtures/`, as the agy/acp tests use) runs one turn through `grokEngine` with argv `['agent','stdio']`, gets a reply, and an approval card for a permission request; a chat with `grok` missing (`locate → null`) stores an error item with `GROK_REFUSALS.notFound`.
- [ ] **Step 2:** Run it → FAIL.
- [ ] **Step 3:** Wire every site; follow `agy`'s branch in each.
- [ ] **Step 4:** `npx vitest run --project backend` → PASS; `npm run typecheck` → backend clean.

### Task 6: Frontend agent editor, Studio card, chat views

**Files:**
- Modify: `frontend/src/net/api.ts:69` (`grokInfo: () => call('agents:grokInfo')`), `frontend/src/state/agentEngine.ts`, `frontend/src/state/agentLoadout.ts:67`, `frontend/src/state/commandModel.ts`, `frontend/src/state/makeRepeatable.ts:31`, `frontend/src/App.tsx`, `frontend/src/components/AgentEditor.tsx`, `AgentForm.tsx`, `ChatView.tsx`, `NewChatView.tsx` — each `agy` site gets a `grok` twin (model list from `grokInfo`, "Grok" option in the engine picker, not-found note).
- Test: `frontend/tests/agentEngine.test.ts`

- [ ] **Step 1: Failing tests** in `agentEngine.test.ts`: engine options include `{ value: 'grok', label: 'Grok' }`; switching an agent to Grok drops a Claude model and `dailySpendCap`, like `agy`; model choices come from `GrokInfo.models`.
- [ ] **Step 2:** `npx vitest run --project frontend agentEngine` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test` and `npm run typecheck` and `npm run lint` → all PASS.

### Task 7: Docs and a real smoke run

**Files:**
- Modify: `docs/architecture/engines.md` (a "Native Grok Build CLI (`provider: grok`)" paragraph after the Antigravity one, with the probe facts from the spec, the no-effort finding and the no-Turbo rule), `docs/architecture/protocol-engines.md` (one line), `docs/architecture/chat-mode-and-effort.md` (Grok: Ask + Plan, no effort), `zumi-bot-docs/src/content/docs/chatting/mode-effort-model.mdx` (Grok row), `CHANGELOG.md` (unreleased section line), `CLAUDE.md` Engines index line (add `core/grok/`), and the CLAUDE.md "Never add `--dangerously-skip-permissions` …" sentence stays unchanged.
- Test: `npx vitest run zumi-bot-server/backend/tests/repoDocs.test.ts` (16 KB limit)

- [ ] **Step 1:** Write the docs; run `repoDocs.test.ts` → PASS.
- [ ] **Step 2: Real smoke** with the installed `grok` 2.0.15 (signed in): `npm run build:server`, start a dev server on a temp `ZUMIBOT_DATA_DIR`, create a `provider: grok` agent, then check: (a) Agent Studio lists the four models; (b) a "say hi" chat replies; (c) "create hello.txt" shows an approval card, Approve writes the file, Deny does not; (d) model `grok-4.6` is picked (reply's `init` / `grok sessions` shows it); (e) Plan mode turn does not write files; (f) Stop leaves no `grok agent` process (`pgrep -f 'grok agent stdio'`). Record PASS/FAIL per step in `engines.md`. If (c) shows no card because Grok auto-approves in `default`, stop and report: that breaks the anti-goal.
- [ ] **Step 3:** Kill the dev server and every `grok agent` process it started.
