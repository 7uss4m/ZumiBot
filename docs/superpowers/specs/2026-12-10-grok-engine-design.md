# Native Grok Build engine (`provider: grok`) — design

Approved 2026-12-10. Short design: a new engine that follows the native Antigravity (`agy`) one.

## Intent

Let a ZumiBot agent run its turns on xAI's Grok Build CLI (`grok`), natively, the way `provider: agy` runs Antigravity:
one `provider:` line in the agent file, a "Grok" engine label, model and effort pickers, and approval cards.

## Goals / non-goals / anti-goals

- Goals: chats and room turns on Grok; model pick from `grok models`; effort pick; approval cards; Agent Studio card with
  Test; clear refusals for a missing CLI or no sign-in.
- Non-goals (now): rewind, Edit/Resend fork, `/btw`, compact, pause, vault keys, plan cards, cost, dispatch, keep-warm.
  Each is a cap that stays `false`, like `AGY_CAPS`.
- Anti-goal: anything that skips permission prompts. No `--always-approve`, no `/always-approve`, no `bypassPermissions`,
  no Turbo mode for Grok (the CLAUDE.md exception covers only Antigravity).

## Constraints (probed against grok 2.0.15, 2026-12-10)

- `grok agent stdio` speaks ACP v1: `loadSession: true`, `sessionCapabilities {list, resume, close}`, image prompts,
  `authMethods` `cached_token` (default) and `grok.com`.
- `session/new` returns modes `default` (Agent), `plan`, `ask`, and one config option `model` (select:
  grok-4.7, grok-4.6, composer-2.5, grok-4.5); `_meta.x.ai/sessionConfig` mirrors it. `acceptsUnlistedModelIds: true`.
- No documented ACP field for a system prompt: instructions go as the runner's existing preamble on a new session's first
  prompt (`takesSystem` false).
- Effort is a process flag: `grok agent --reasoning-effort <e> stdio`. Model also exists as `grok agent -m`, but the
  config option is used so it matches `agy`.
- `grok agent` rejects `--no-auto-update` (it is a top-level flag only); not passed.
- `grok models` prints "Default model: X" then "Available models:" lines `* id (default)` / `- id`.
- Grok emits many `_x.ai/*` notifications (settings, announcements, mcp progress, hooks); the runner must ignore unknown
  notifications quietly.

## Approaches

- **A. Native engine over ACP (`grok agent stdio`) through `startAcp`, like `agy`.** Chosen: approval cards work through
  `session/request_permission`, and most of the code exists.
- B. Headless `grok -p --output-format stream-json`. Claude-like flags (`--resume`, `--fork-session`), but no stdio
  permission prompt, so it needs `--always-approve`: ruled out by the never-bypass rule.
- C. Generic `provider: acp` with `grok agent stdio` as the command. Works today, but no model list, no effort, no Grok
  label or refusals; not "native".

## Design

- `shared`: `'grok'` joins `Engine` and `Provider` (`ENGINE_LABEL.grok = 'Grok'`), `GROK_CAPS` (`files`, `rooms`,
  `questions`, `models` on, rest off), `GROK_REFUSALS` (missing CLI, signed out, model failed), `modelFits('grok', …)`.
  Every exhaustive `Record<Engine, …>`/switch that typecheck flags gets its `grok` case, copied from `agy`'s where the
  behavior is the same.
- `backend/core/grok/grokLocator.ts`: `ZUMIBOT_GROK_BIN`, PATH, `~/.local/bin/grok`, login shell.
- `backend/core/grok/grokInfo.ts`: parse `grok models`, exposed as `agents:grokInfo` (API method, handler, frontend).
- `backend/core/engines/grokEngine.ts`: argv `agent [--reasoning-effort <e>] stdio`; mode map `plan` → `plan`, else
  `default`; `resume` → ACP resume, fork → refused; compact → refused; model via `session/set_config_option`.
- Wiring in `wiring/engines.ts`, `chatService`, side/rooms, extensions, connectors, exactly where `agy` is wired.
- Frontend: agent engine picker, Agent Studio Grok card with Test, model/effort/mode pickers (no accept-edits, no Turbo).
- Tests: `grokEngine.test.ts` (argv, start, mode, refusals, info parsing) beside `agyEngine.test.ts`; shared/frontend
  engine tests extended. A real smoke run against the installed `grok`.
- Docs: `engines.md` Grok paragraph, `protocol-engines.md`, `chat-mode-and-effort.md`, user docs page, CHANGELOG.

## Left to the builder

- Exact effort values Grok accepts (probe `--reasoning-effort` with each ZumiBot `Effort`; hide the picker values it
  refuses).
- Whether the `ask` mode is worth exposing (default: no, map ZumiBot modes only).
- How `startAcp` handles the `authenticate` step for `cached_token` (check the agy path; Grok may need it called).
