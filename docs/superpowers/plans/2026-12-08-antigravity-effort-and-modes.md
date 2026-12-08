# Antigravity Standalone Effort & Execution Modes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Antigravity (`agy`) chats the same three-column Options menu as Claude (Mode: Auto/Turbo, Ask permissions, Accept edits, Plan mode; Model: clean base models; Effort: Low, Medium, High, Extra high) and list deduplicated base models in Agent Studio.

**Architecture:** Deduplicate `agy models` output in `agyInfo.ts` by stripping effort suffixes (`-low|-medium|-high|-xhigh|-max`), enable `agy` modes and effort levels in `shared/src/chatRun.ts`, thread `permissionMode` and `effort` from `ChatService` through `agyEngine.ts` into `acpRunner.ts` / `acpModes.ts` (passing `--dangerously-skip-permissions` only for native `agy` in `auto` mode, and setting `model`, `thought_level`, and `mode` config options in order), and enable the 4-mode and 4-level effort pickers for `agy` in `runPickers.ts`.

**Tech Stack:** TypeScript, Node 22, Vitest, React 19, ACP JSON-RPC (`agy acp`).

**Spec:** [docs/superpowers/specs/2026-12-08-antigravity-effort-and-modes-design.md](../specs/2026-12-08-antigravity-effort-and-modes-design.md)

## Global Constraints

- Generic `acp` agents must stay locked to `Ask permissions` (`default`) and keep refusing `--dangerously-skip-permissions`; only native `agy` allows `--dangerously-skip-permissions` (when `runMode === 'auto'`).
- `ZUMIBOT_PERMISSION_MODE=manual` (server mode `manual`) must still make `Ask permissions` the effective default when a chat has no explicit `permissionMode`.
- `agy acp` exposes session modes `default`, `accept-edits`, `plan` (hyphenated `accept-edits` vs ZumiBot's `acceptEdits`).
- `acpRunner` must apply `model` first, then `thought_level`, then `mode` last (changing the model can reset both `thought_level` and `mode`).
- Unsupported effort levels for a model (e.g. `xhigh` on `claude-opus-5-5`, or any effort on `gemini-pro-orchestrator*`) must clamp to the highest supported level ≤ requested or skip `thought_level` gracefully without failing the turn.
- Existing agent files or chats storing legacy combined model IDs (e.g. `gemini-4-neon-medium`) must continue to work at runtime.
- `CLAUDE.md` must stay under 16 KB (`shared/tests/repoDocs.test.ts`).

## Review Focus

- A chat switched from Claude (`effort: 'max'`) to Antigravity must not crash or pass `'max'` to `agy`: `engineChatEffort('agy', { effort: 'max' })` falls back to `DEFAULT_EFFORT` (`'medium'`) and `effortPicker('agy', { effort: 'max' })` shows `Medium effort` (pinned in Task 1 & Task 4).
- Setting `effort` on an Antigravity chat with the default model (no `model` passed to `startAcp`) must still send `thought_level` to `agy acp` (pinned in Task 3).
- Requesting `effort: 'xhigh'` on a model that only supports `low | medium | high` (e.g. `claude-opus-5-5`) must clamp to `'high'`, and requesting any effort on a model with no `thought_level` option (e.g. `gemini-pro-orchestrator`) must skip `thought_level` without failing the turn (pinned in Task 3).
- Switching model in `agy acp` when `mode` is `'accept-edits'` or `'plan'` must re-enforce the target mode after the model switch (not reset back to `'default'`) (pinned in Task 3).
- Server mode `manual` (`ZUMIBOT_PERMISSION_MODE=manual`) with no chat `permissionMode` must run `agy acp` WITHOUT `--dangerously-skip-permissions` and in `'default'` mode (pinned in Task 3).

---

### Task 1: Shared chat mode & effort rules for Antigravity

**Files:**
- Modify: `zumi-bot-server/shared/src/chatRun.ts:1-46`
- Test: `zumi-bot-server/shared/tests/chatRun.test.ts`

**Interfaces:**
- Produces:
  - `AGY_EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const`
  - `engineEfforts(engine: Engine): readonly Effort[]` — returns `EFFORTS` for `'claude'`, `AGY_EFFORTS` for `'agy'`, `[]` for others.
  - `modeFits(engine: Engine, mode: ChatMode): boolean` — true for `'claude'` and `'agy'` on all `CHAT_MODES`, true for others only when `mode === 'manual'`.
  - `effortFits(engine: Engine, effort: Effort): boolean` — true when `engineEfforts(engine).includes(effort)`.
  - `engineChatEffort(engine: Engine, chat: { effort?: Effort }): Effort | undefined` — returns `chat.effort` if set and `effortFits(engine, chat.effort)`, else `DEFAULT_EFFORT` if `effortFits(engine, DEFAULT_EFFORT)`, else `undefined`.

- [ ] **Step 1: Write the failing tests in `zumi-bot-server/shared/tests/chatRun.test.ts`**

Add assertions covering:
- `modeFits('agy', m)` is `true` for `'manual'`, `'acceptEdits'`, `'plan'`, while `'codex'`, `'acp'`, `'ag-ui'` remain `'manual'`-only.
- `effortFits('agy', e)` is `true` for `'low' | 'medium' | 'high' | 'xhigh'` and `false` for `'max'`.
- `engineEfforts('claude')` is `['low', 'medium', 'high', 'xhigh', 'max']`, `engineEfforts('agy')` is `['low', 'medium', 'high', 'xhigh']`, and `engineEfforts('codex')` / `engineEfforts('acp')` / `engineEfforts('ag-ui')` are `[]`.
- `engineChatMode('agy', { permissionMode: 'acceptEdits' })` is `'acceptEdits'` and `engineChatMode('agy', { permissionMode: 'plan' })` is `'plan'`.
- `engineChatEffort('agy', { effort: 'xhigh' })` is `'xhigh'`, `engineChatEffort('agy', {})` is `'medium'`, and `engineChatEffort('agy', { effort: 'max' })` falls back to `'medium'` (review focus item 1).

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run zumi-bot-server/shared/tests/chatRun.test.ts`
Expected: FAIL (existing `modeFits`/`effortFits` return `false` for `'agy'` and `engineEfforts` is not exported).

- [ ] **Step 3: Implement `AGY_EFFORTS`, `engineEfforts`, `modeFits`, `effortFits`, and `engineChatEffort` in `zumi-bot-server/shared/src/chatRun.ts`**

Export `AGY_EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const` and `engineEfforts(engine: Engine): readonly Effort[]`. Update `modeFits` to allow all `CHAT_MODES` for `'claude'` and `'agy'`. Update `effortFits` to check `engineEfforts(engine).includes(effort)`. Update `engineChatEffort` to return `chat.effort` when it fits, else `DEFAULT_EFFORT` when `effortFits(engine, DEFAULT_EFFORT)`, else `undefined`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run zumi-bot-server/shared/tests/chatRun.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add zumi-bot-server/shared/src/chatRun.ts zumi-bot-server/shared/tests/chatRun.test.ts
git commit -m "feat(shared): enable Antigravity chat modes and effort levels"
```

---

### Task 2: Deduplicate base models in `agyInfo.ts`

**Files:**
- Modify: `zumi-bot-server/backend/src/core/agy/agyInfo.ts:39-56`
- Test: `zumi-bot-server/backend/tests/core/agyEngine.test.ts:30-75`

**Interfaces:**
- Produces:
  - `stripAgyEffortSuffix(model: string): string` — strips trailing `-(low|medium|high|xhigh|max)$` from an Antigravity model ID (leaving models without an effort suffix like `gemini-pro-orchestrator-neon` intact).
  - `parseAgyModels(output: string): string[]` — parses `agy models` stdout and returns deduplicated base model IDs in order of first appearance.

- [ ] **Step 1: Write the failing tests in `zumi-bot-server/backend/tests/core/agyEngine.test.ts`**

Update the `parseAgyModels` and `listAgyModels` tests to assert:
- Combined IDs `gemini-4-neon-high`, `gemini-4-neon-xhigh`, `gemini-4-neon-medium`, `gemini-4-neon-low` collapse to a single `'gemini-4-neon'`.
- `claude-opus-5-5-high`, `claude-opus-5-5-medium` collapse to `'claude-opus-5-5'`.
- Suffix-free IDs like `gemini-pro-orchestrator-neon`, `gemini-pro-orchestrator`, `gemini-pro-orchestrator-argon` are preserved verbatim.
- `listAgyModels` returns deduplicated base IDs `['gemini-4-neon', 'claude-opus-5-5']`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run zumi-bot-server/backend/tests/core/agyEngine.test.ts -t "parseAgyModels|listAgyModels"`
Expected: FAIL (returns suffixed IDs like `gemini-4-neon-high`).

- [ ] **Step 3: Implement `stripAgyEffortSuffix` and update `parseAgyModels` in `zumi-bot-server/backend/src/core/agy/agyInfo.ts`**

Add `const EFFORT_SUFFIX = /-(low|medium|high|xhigh|max)$/` and `export const stripAgyEffortSuffix = (model: string): string => model.replace(EFFORT_SUFFIX, '')`. In `parseAgyModels`, add `stripAgyEffortSuffix(token)` to the `found` Set after validating `token.includes('-') && MODEL_ID.test(token)`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run zumi-bot-server/backend/tests/core/agyEngine.test.ts -t "parseAgyModels|listAgyModels"`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add zumi-bot-server/backend/src/core/agy/agyInfo.ts zumi-bot-server/backend/tests/core/agyEngine.test.ts
git commit -m "feat(agy): deduplicate base model IDs from agy models output"
```

---

### Task 3: Wire `agy` modes (including Turbo) & standalone `effort` through `agyEngine`, `acpModes`, `acpRunner`, and `ChatService`

**Files:**
- Modify: `zumi-bot-server/backend/src/core/acp/acpModes.ts:30-62`
- Modify: `zumi-bot-server/backend/src/core/acp/acpRunner.ts:24-54,109-179,730-791`
- Modify: `zumi-bot-server/backend/src/core/engines/agyEngine.ts:13-72`
- Modify: `zumi-bot-server/backend/src/core/chat/chatService.ts:4118-4130`
- Test: `zumi-bot-server/backend/tests/core/agyEngine.test.ts`

**Interfaces:**
- Consumes:
  - `Effort`, `RunMode` from `@zumibot/shared/chatRun` (Task 1)
  - `ACP_ASK_MODE` from `@zumibot/shared/acp`
- Produces:
  - `acpModes.ts`: `askSwitch(res: unknown, current: readonly string[], target = ACP_ASK_MODE): AskSwitch | null` and `askHeld(ask: AskSwitch, answer: unknown, target = ACP_ASK_MODE): boolean` (backward-compatible default `ACP_ASK_MODE`).
  - `acpRunner.ts`:
    - `AcpRunOptions` adds optional `effort?: string` and `mode?: string`.
    - `thoughtSwitchFor(res: Obj | null, level: string): { configId: string; value: string } | null` — resolves `level` against `thought_level` options, clamping downward along `['low', 'medium', 'high', 'xhigh', 'max']` to the highest supported option ≤ requested when exact match is absent, and returning `null` if no `thought_level` option exists or it is already at the resolved value.
  - `agyEngine.ts`:
    - `AgyTurnConfig` adds optional `effort?: Effort` and `permissionMode?: RunMode`.
    - `agyArgs(addDirs?: readonly string[], permissionMode?: RunMode): string[]` — adds `'--dangerously-skip-permissions'` only when `permissionMode === 'auto'`.
    - `agyAcpMode(permissionMode?: RunMode): string` — maps `'acceptEdits'` → `'accept-edits'`, `'plan'` → `'plan'`, `'auto'` / `'manual'` / `undefined` → `'default'`.

- [ ] **Step 1: Write the failing tests in `zumi-bot-server/backend/tests/core/agyEngine.test.ts`**

Add tests covering:
- `agyArgs`:
  - `agyArgs(['/tmp/a'], 'auto')` → `['acp', '--dangerously-skip-permissions', '--add-dir', '/tmp/a']`
  - `agyArgs(['/tmp/a'], 'manual')` → `['acp', '--add-dir', '/tmp/a']` (review focus item 5)
  - `agyArgs(undefined, 'acceptEdits')` → `['acp']`
  - `agyArgs(undefined, 'plan')` → `['acp']`
- `agyEngine.start`:
  - forwards `effort`, `mode: 'accept-edits'` for `permissionMode: 'acceptEdits'`, `mode: 'plan'` for `permissionMode: 'plan'`, and `--dangerously-skip-permissions` + `mode: 'default'` for `permissionMode: 'auto'`.
- `thoughtSwitchFor`:
  - exact match (`'low'` when options are `['low', 'medium', 'high']`) → `{ configId: 'thought_level', value: 'low' }`
  - clamping (`'xhigh'` when options are `['low', 'medium', 'high']` and current is `'low'`) → `{ configId: 'thought_level', value: 'high' }` (review focus item 3)
  - model without `thought_level` configOption → `null` (review focus item 3)
- `startAcp` with fake `agy acp` process (update fake `agy` to support `'plan'` mode too):
  - standalone `effort: 'low'` with NO `model` still calls `session/set_config_option` for `thought_level: 'low'` (review focus item 2)
  - base `model: 'claude-opus-5-5'` + `effort: 'xhigh'` (on fake offering `low|medium|high`) switches model to `'claude-opus-5-5'` then clamps `thought_level` to `'high'` (review focus item 3)
  - `mode: 'accept-edits'` and `mode: 'plan'` switch session mode to `'accept-edits'` / `'plan'` AFTER model switch (review focus item 4)
  - legacy combined `model: 'claude-opus-5-5-high'` with no explicit `effort` continues to work, while explicit `effort: 'low'` overrides the legacy suffix.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run zumi-bot-server/backend/tests/core/agyEngine.test.ts`
Expected: FAIL on new assertions.

- [ ] **Step 3: Implement `acpModes.ts`, `acpRunner.ts`, `agyEngine.ts`, and `chatService.ts`**

1. In `zumi-bot-server/backend/src/core/acp/acpModes.ts`: parameterize `askSwitch` and `askHeld` with `target = ACP_ASK_MODE`.
2. In `zumi-bot-server/backend/src/core/acp/acpRunner.ts`:
   - Add `effort?: string` and `mode?: string` to `AcpRunOptions`.
   - Update `thoughtSwitchFor(res, level)` to clamp downward along `const THOUGHT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max']` when exact `level` is not in `optionValues(thoughtOpt)`.
   - In `start()`: apply `plan.modelSwitch` when `o.model` is set; then compute `const targetEffort = o.effort ?? plan?.thoughtTarget ?? null` and apply `thoughtSwitchFor(sessionState, targetEffort)` whenever `targetEffort` is non-null (even when `o.model` is absent); finally enforce `const targetMode = o.mode ?? ACP_ASK_MODE` via `askSwitch(sessionState, current, targetMode)` and `askHeld(ask, switched, targetMode)`.
   - Note: `applyOption` should use a failure handler that fails with `modelFailedText` for model switches, and for `thought_level` switches ignores non-auth RPC errors gracefully if the server rejects it (or fails on `authRequired`).
3. In `zumi-bot-server/backend/src/core/engines/agyEngine.ts`:
   - Add `effort?: Effort` and `permissionMode?: RunMode` to `AgyTurnConfig`.
   - Update `agyArgs(addDirs, permissionMode)` to include `'--dangerously-skip-permissions'` when `permissionMode === 'auto'`.
   - Add `agyAcpMode(permissionMode)` mapping `'acceptEdits'` → `'accept-edits'`, `'plan'` → `'plan'`, else `'default'`.
   - Forward `effort` and `mode: agyAcpMode(config.permissionMode)` in `d.run(...)`.
4. In `zumi-bot-server/backend/src/core/chat/chatService.ts` (`agyRun`):
   - Pass `...(spec.effort !== undefined ? { effort: spec.effort } : {})` and `permissionMode: runModeNow` to `this.agy!.start(...)`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run zumi-bot-server/backend/tests/core/agyEngine.test.ts zumi-bot-server/backend/tests/core/acpModes.test.ts zumi-bot-server/backend/tests/core/acpRunner.test.ts`
Expected: PASS (all existing ACP tests remain green).

- [ ] **Step 5: Commit**

```bash
git add zumi-bot-server/backend/src/core/acp/acpModes.ts zumi-bot-server/backend/src/core/acp/acpRunner.ts zumi-bot-server/backend/src/core/engines/agyEngine.ts zumi-bot-server/backend/src/core/chat/chatService.ts zumi-bot-server/backend/tests/core/agyEngine.test.ts
git commit -m "feat(agy): wire Turbo/4-mode execution and standalone effort through ACP runner"
```

---

### Task 4: Frontend Options pickers (Mode & Effort) for Antigravity

**Files:**
- Modify: `zumi-bot-server/frontend/src/state/runPickers.ts:36-123`
- Test: `zumi-bot-server/frontend/tests/runPickers.test.ts`

**Interfaces:**
- Consumes: `engineEfforts`, `engineChatEffort`, `engineChatMode`, `modeFits`, `DEFAULT_EFFORT` from `@zumibot/shared/chatRun` (Task 1).
- Produces:
  - `modePicker('agy', chat)` returns all 4 options: `[null (Auto), 'manual' (Ask permissions), 'acceptEdits' (Accept edits), 'plan' (Plan mode)]` with Antigravity-specific hints (Auto clearly stating Turbo / auto-approve mode).
  - `effortPicker('agy', chat)` returns a `ChoiceView` with options `['low', 'medium', 'high', 'xhigh']` (`Low`, `Medium`, `High`, `Extra high`) and `DEFAULT_EFFORT` (`'medium'`) when unset or unsupported (e.g. `'max'`).

- [ ] **Step 1: Write the failing tests in `zumi-bot-server/frontend/tests/runPickers.test.ts`**

Update the Antigravity tests to assert:
- `modePicker('agy', {})` offers `[null, 'manual', 'acceptEdits', 'plan']` with labels `['Auto', 'Ask permissions', 'Accept edits', 'Plan mode']`, default `['Auto', null]`, and non-empty hints on all 4 options (with Auto's hint mentioning Turbo / auto-approve).
- `modePicker('agy', { permissionMode: 'acceptEdits' })` has `['Accept edits', 'acceptEdits']` and `permissionMode: 'plan'` has `['Plan mode', 'plan']`.
- `effortPicker('agy', {})` offers `['low', 'medium', 'high', 'xhigh']` with labels `['Low', 'Medium', 'High', 'Extra high']` and current `['Medium effort', 'medium']`.
- `effortPicker('agy', { effort: 'xhigh' })` has `['Extra high effort', 'xhigh']`.
- `effortPicker('agy', { effort: 'max' })` falls back to `['Medium effort', 'medium']` (review focus item 1).
- `runSummary({ label: 'gemini-4-neon' }, modePicker('agy', { permissionMode: 'plan' }), effortPicker('agy', { effort: 'high' }))` is `'gemini-4-neon · Plan · High'`.
- Generic `acp` and `ag-ui` remain `Ask permissions` only with `effortPicker === null`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run zumi-bot-server/frontend/tests/runPickers.test.ts`
Expected: FAIL (`AUTO_OFFERED.agy` is `false` and `effortPicker` returns `null` for `engine !== 'claude'`).

- [ ] **Step 3: Update `zumi-bot-server/frontend/src/state/runPickers.ts`**

1. Set `AUTO_OFFERED.agy = true`.
2. Add Antigravity copy for `auto`, `manual`, `acceptEdits`, and `plan` in `MODE_HINT.agy` and `MODE_LINE.agy`:
   - `MODE_LINE.agy`:
     - `auto`: `'Turbo mode: auto-approves edits and commands'`
     - `manual`: `"Asks before edits and commands per Antigravity's settings"`
     - `acceptEdits`: `'Edits files freely, asks before commands'`
     - `plan`: `'Plans first before making changes'`
   - `MODE_HINT.agy`: clear tooltips for each of the 4 modes (noting Turbo skips prompts except explicit Antigravity deny rules).
3. Update `effortPicker(engine, chat)`: read `const levels = engineEfforts(engine)`; if `levels.length === 0` return `null`; otherwise map `levels` into `options` with `EFFORT_LABEL` and `EFFORT_LINE`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run zumi-bot-server/frontend/tests/runPickers.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add zumi-bot-server/frontend/src/state/runPickers.ts zumi-bot-server/frontend/tests/runPickers.test.ts
git commit -m "feat(frontend): enable 4-mode and standalone effort pickers for Antigravity"
```

---

### Task 5: Docs update & full verification

**Files:**
- Modify: `docs/architecture/chat-mode-and-effort.md`
- Modify: `CLAUDE.md`

- [ ] **Step 1: Update architecture docs**

1. In `docs/architecture/chat-mode-and-effort.md`: add an **Antigravity (`agy`)** paragraph documenting the 4 modes (`Auto` Turbo via `--dangerously-skip-permissions`, `Ask permissions` via `default`, `Accept edits` via `accept-edits`, `Plan mode` via `plan`) and standalone Effort (`low | medium | high | xhigh` via `thought_level` configOption with downward clamping/skip).
2. In `CLAUDE.md`: update the `--dangerously-skip-permissions` sentence to note the narrow exception for native Antigravity (`agy acp`) in `auto` (Turbo) mode, keeping `CLAUDE.md` under 16 KB.

- [ ] **Step 2: Run full test suite, typecheck, and lint**

Run:
```bash
npm test
npm run typecheck
npm run lint
```
Expected: All workspace unit tests (including `shared/tests/repoDocs.test.ts`), `typecheck`, and `lint` pass with zero errors.

- [ ] **Step 3: Commit**

```bash
git add docs/architecture/chat-mode-and-effort.md CLAUDE.md
git commit -m "docs: document Antigravity Turbo mode and standalone effort"
```
