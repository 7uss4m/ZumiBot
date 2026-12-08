# Antigravity Standalone Effort & Execution Modes (Turbo, Ask, Accept Edits, Plan)

## Intent & Why
Antigravity (`agy`) agents currently expose a flat list of 20 combined model+effort IDs (e.g. `gemini-4-neon-high`, `gemini-4-neon-medium`) in both Agent Studio and the chat Options menu, hide the standalone Effort picker, and lock every chat to `Ask permissions` with no way to enable Turbo (auto-approve), Accept edits, or Plan mode. Users want the same clean three-column **Options** experience (**Mode**, **Model**, **Effort**) as Claude chats, plus clean base models in Agent Studio.

## Goals
1. **Clean base models:** Show deduplicated base model IDs (e.g. `gemini-4-neon`, `gemini-4-carbon`, `gemini-4-hydrogen`, `gemini-pro-orchestrator*`, `claude-opus-5-5`, `claude-sonnet-5-5`) in Agent Studio and the chat Model picker.
2. **Standalone Effort picker:** Enable the Effort picker for Antigravity chats (`Low`, `Medium`, `High`, `Extra high`), passing `thought_level` to `agy acp` via `session/set_config_option`.
3. **4-mode picker (including Turbo):** Enable all four chat modes for Antigravity in the Options menu, matching Claude's Mode column:
   - **Auto (Turbo)** *(default when server mode is `auto`)* → spawns `agy acp --dangerously-skip-permissions`.
   - **Ask permissions** (`manual`) → `agy acp` with session mode `default`.
   - **Accept edits** (`acceptEdits`) → `agy acp` with session mode `accept-edits`.
   - **Plan mode** (`plan`) → `agy acp` with session mode `plan`.
4. **Backward compatibility:** Existing agent files or chats storing legacy combined model IDs (e.g. `gemini-4-neon-medium`) continue to work at runtime.

## Non-Goals & Anti-Goals
- **Generic `acp` agents stay strict:** Only native `agy` gets `--dangerously-skip-permissions` and the 4-mode picker. Generic `acp` agents keep their existing refusal of `--dangerously-skip-permissions` and stay locked to `Ask permissions`.
- **No Agent Studio effort field:** Like Claude, effort stays a per-chat option in the composer Options menu (not a new frontmatter field).
- **No orphan sessions on startup:** Model discovery must not call `agy acp` `session/new`.
- **Never fail a turn on unsupported effort level:** If a user picks an effort level that a specific model does not support (e.g. `xhigh` on `claude-opus-5-5`, or any effort on `gemini-pro-orchestrator*`), clamp to the highest supported level or skip `thought_level` gracefully rather than failing the turn.

## Constraints
- `ZUMIBOT_PERMISSION_MODE=manual` (server mode `manual`) must still make `Ask permissions` the effective default when a chat has no explicit `permissionMode`, just like Claude (`runMode(serverMode, chatMode)`).
- `agy acp` exposes `mode` config options `default`, `accept-edits`, `plan` (note the hyphen in `accept-edits` vs ZumiBot's `acceptEdits`).
- Changing the model on an `agy acp` session can reset `thought_level` and `mode`, so `acpRunner` must apply `model` first, then `thought_level`, then `mode` last.
- `shared/src/chatRun.ts` (`modeFits`, `effortFits`, `engineChatMode`, `engineChatEffort`) is the single source of truth shared by backend RPC validation (`chats:setPermissionMode`, `chats:setEffort`), `ChatService`, and frontend pickers (`runPickers.ts`).

## Approaches Considered

### Model Discovery
- **Option A (Picked) — Deduplicate `agy models` output:** Strip `-(low|medium|high|xhigh|max)$` from IDs parsed in `agyInfo.ts` so `AgyInfo.models` lists the 8 unique base models. Fast, read-only, creates no orphan sessions.
- **Option B — Probe `agy acp` `session/new`:** Read `configOptions` directly from a live ACP session. Rejected because it is slower and leaves empty sessions on disk.

### Modes & Effort Wiring
- **Picked:** Extend `modeFits` and `effortFits` in `shared/src/chatRun.ts` for `'agy'` (with `agy` effort options `low | medium | high | xhigh`), pass `runMode` and `effort` from `ChatService` through `AgyTurnConfig` → `AcpRunOptions`, add `--dangerously-skip-permissions` in `agyArgs` when `runMode === 'auto'`, and generalize `acpModes.ts` / `acpRunner.ts` to enforce a requested target mode (`default` | `accept-edits` | `plan`) instead of hardcoding `default`.

## Decided Details
- **Auto mode label & hint for Antigravity:** Keep the option label `Auto` (matching Claude's menu) with an Antigravity-specific hint clearly stating it runs in Turbo mode (auto-approves edits and commands without prompting, except explicit `agy` deny rules).
- **Effort levels for Antigravity:** Offer `low`, `medium`, `high`, `xhigh` (`DEFAULT_EFFORT = 'medium'`), omitting `max` which `agy` does not support. If a chat has `effort: 'max'` (e.g. switched from Claude), `effortFits('agy', 'max')` is false and it falls back to `DEFAULT_EFFORT`.
- **Model + effort precedence:** Because `ChatService.setEffort(id, 'medium')` stores `effort: undefined`, single Antigravity chats always pass `effort: engineChatEffort('agy', meta)` (default `'medium'`), which intentionally supersedes any legacy `-low|-medium|-high|-xhigh` suffix on a stored combined model ID (matching the `Medium` effort picker UI). Rooms and direct `agyEngine` / `startAcp` callers with `effort: undefined` still fall back to `modelSwitchPlan`'s suffix extraction.
- **Documentation:** Update `docs/architecture/chat-mode-and-effort.md` and `CLAUDE.md` (noting the narrow native `agy` Turbo exception to the `--dangerously-skip-permissions` rule) alongside the code.

## Left to the Builder
- Exact clamping/fallback order when `thought_level` doesn't contain the requested effort (e.g. `xhigh` → `high` if available, else skip).
- Exact copy for Antigravity's `MODE_HINT` / `MODE_LINE` entries in `runPickers.ts`.
- Unit tests across `shared`, `backend`, and `frontend` covering parsing, mode/effort validation, argv construction, ACP mode/thought_level switching, and picker UI state.
