# CLAUDE.md

ZumiBot is a UI for chatting with Claude Code agents (`~/.claude/agents/*.md`), alone or in group chats. It runs as a Node server reached from a browser (VPS mode, behind a proxy) or from a thin Electron shell (Local mode, which starts the same server on the PC).

## Commands

Run from the repo root (npm workspaces, Node >= 22).

```bash
npm test               # all unit tests (vitest projects: shared, frontend, backend, zumibot)
npx vitest run zumi-bot-server/backend/tests/core/chatService.test.ts   # one file
npx vitest run --project backend -t "some test name"   # one project, by test name
npm run typecheck      # tsc --noEmit in every workspace
npm run lint           # eslint: promise-safety rules
npm run build:server   # frontend (vite), then backend -> backend/dist/
npm run build          # build:server + desktop shell
npm run dev            # build:server, then electron-vite dev
npm run build:deb      # the .deb
npm run bump:patch     # bump every workspace + a CHANGELOG section (:minor, :major, bump:set -- X.Y.Z)
npm run desktop:check  # computer use: programs found or missing
```

[E2E suites, probes and the Codex smoke run](docs/architecture/e2e.md). After every Claude Code update run `npm run e2e` (it checks the hidden `--resume-session-at`/`--fork-session` flags that edit and resend use) and `probe:sandbox`. `npm run sync` and the Sync window: [Deploy and sync](docs/architecture/deploy-and-sync.md).

## Layout

- `zumi-bot-server/shared` – types and pure helpers used by both sides. Imported as `@zumibot/shared/<file>` (raw `.ts`, no build step). `types.ts` holds `ZumiBotApi`, the contract between UI and server.
- `zumi-bot-server/backend` – Node server, auth, CLI. Built by Vite into one self-contained `dist/server.mjs`, with `dist/login/` and `dist/web/` (the built frontend) copied next to it.
- `zumi-bot-server/frontend` – React 19 UI (Tiptap composer, react-markdown with KaTeX math and Mermaid diagrams). Markdown rendering: see [App shell UI](docs/architecture/ui.md). A second Vite build (`vite.sw.config.ts`) makes the service worker `dist/sw.js`, because a worker must be one classic, unhashed file.
- `zumi-bot-desktop` – Electron shell (package name `zumibot`). It never bundles the UI; it loads pages from the connected server.
- `zumi-bot-docs` – Astro Starlight site: the end-user docs for docs.zumibot.run.
- `docs/superpowers/` – specs, plans and handoff notes. The spec explains the why of most decisions; its phone/tablet non-goal is out of date.

## Architecture

**Transport.** One WebSocket per tab at `/ws`. The frontend's `net/api.ts` implements `ZumiBotApi` on top of `net/rpc.ts`, which sends `{id, method, args}` (`shared/src/rpc.ts`). The backend's `rpc/hub.ts` sends each call to a handler keyed `'area:verb'` (`chats:send`, ...), in `rpc/handlers/<area>Handlers.ts`. Handlers check every arg (untyped JSON) with `rpc/args.ts`. Server events (`chats:push`, ...) go to every tab. `chats:send` settles only when its turn ends, so a dropped socket rejects it while the turn runs on: when its message is already stored that rejection is quiet (`quietRejection` in `state/sendFailure.ts`); the reply or its error item arrives after the reconnect (`e2e:resilience` checks it). A new API method touches three places: `ZumiBotApi` in `shared/src/types.ts`, its area's handler, the mapping in `frontend/src/net/api.ts`. Uploads (`/api/attachments/stage`) and downloads are plain HTTP routes (`http/server.ts`).

**Chat items as deltas.** `rpc/itemsFeed.ts` sends only the items past each chat's last pushed list, with a `seq`. The client (`state/itemSync.ts`, `resync.ts`) splices them in and reloads on a gap. Pages load newest-first (`ITEMS_PAGE`), older on scroll up. A jump to an old message loads in one request (`until`, see [Message search](docs/architecture/message-search.md)). After stored items are rewritten without a push (an agent rename), call `feed.reset()`.

**Wiring.** `backend/src/app.ts#startServer` locks the data dir, calls one `wire<Area>(ctx, needs)` per area in `src/wiring/` (no DI; a new area is one file and one call, see [Wiring](docs/architecture/wiring.md)), and listens on `127.0.0.1` only. Entry: `main.ts` → `cli.ts` (`serve | busy | set-password | setup-2fa`).

**Running claude.** `core/chat/claudeRunner.ts` spawns the `claude` CLI per turn: `-p --agent <name> [--resume <sessionId>] --input-format stream-json --output-format stream-json --permission-prompt-tool stdio`. `streamParser.ts` reads it. Tool permission requests come back over stdio (`controlProtocol.ts`) as approval cards. `AskUserQuestion` gets a question card instead; answers go back as `updatedInput.answers` (`chats:answerQuestions`). `ExitPlanMode` gets a plan card (`PlanCard.tsx`): Approve sends the input back unchanged and the CLI restores the earlier permission mode (a chat started in Plan mode gets `setMode` to the server's instead, see [Chat mode and effort](docs/architecture/chat-mode-and-effort.md)); Keep planning denies with optional feedback, so the agent revises and asks again (`chats:answerPlan`). A plan is never auto-allowed or remembered. Never add `--dangerously-skip-permissions` or `bypassPermissions`. The runner closes stdin at the `result` event and spawns with `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`: background tasks (async subagents, `run_in_background`, Monitor) would keep the CLI, and the chat, running past the reply. `claudeLocator.ts` finds the binary; `shellEnv.ts` takes `PATH` from the user's shell. Tests use fake claude/moderator scripts and recorded stream fixtures in `backend/tests/fixtures/`.

**Single chats vs. groups.** `ChatService` runs one agent per chat. `GroupService` runs rooms. Group sends never go through `ChatService.send`: its claim on the chat would collide. A moderator (`moderator.ts`, a `claude` call with a JSON schema) picks the next speakers from `@mentions`, the queue (`groupQueue.ts`) and a hop cap. A member may be a Codex agent: its turns run on Codex while the moderator stays a `claude` call ([Codex agents](docs/architecture/codex.md)). Renaming an agent must move remembered approvals first, synchronously, so the agents-folder watcher's removal pass finds them moved; then running group rooms, stored chats, settings and the sidebar; voice talk settings, then routines last, both caught and logged (`agents:save`, `agentsSync.ts`).

**Dev/test hooks.** Read them through `devEnv()` (`backend/src/devEnv.ts`), which ignores them when `NODE_ENV=production`: `ZUMIBOT_PERMISSION_MODE=manual`, `ZUMIBOT_TEST_PICK_FOLDER`, etc. `ZUMIBOT_TEST_VOICE_URL` and `ZUMIBOT_TEST_WAIT_SCALE`: see [E2E](docs/architecture/e2e.md). The packaged desktop sets `NODE_ENV=production`. `ZUMIBOT_VAULT_KEY_FILE` is not a dev hook (production reads it too), but every test server points it at a temp folder, never the real `~/.config/zumibot-vault`.

**Data.** `ZUMIBOT_DATA_DIR`, default `~/.local/share/zumibot`. [data.md](docs/architecture/data.md) lists its files; a few per-chat files are in their feature's doc.

## Docs by area

Feature detail lives in `docs/architecture/`, one doc per area. Read an area's doc before changing it (an area's folder has a pointer `CLAUDE.md`) and update it in the same change. A new area gets a doc, an index line here and a folder pointer. No feature detail here: `shared/tests/repoDocs.test.ts` fails past 16 KB. Frontend files have no pointers: match the name prefix (`Workflow*`, `Vault*`, `Todo*`, ...) or `grep -l <FileName> docs/architecture/*.md`.

- [Wiring](docs/architecture/wiring.md): `src/wiring/`, `app.ts`, `control.ts`
- [Agent packs](docs/architecture/agent-packs.md): `core/packs/`, `agentPack*.ts`, `AgentPack*.tsx`
- [Engines](docs/architecture/engines.md): `core/engines/`, `shared/src/engine.ts`
- [Protocol engines](docs/architecture/protocol-engines.md): ACP and AG-UI, `core/acp/`, `core/agui/`
- [E2E suites and probes](docs/architecture/e2e.md): `zumi-bot-server/e2e/`, any `e2e:*` script, fake CLIs in `backend/tests/fixtures/`
- [Updates and showcase](docs/architecture/updates.md): `core/update/`, `shared/src/update.ts`, `Update*.tsx`, `useUpdate.ts`, `zumi-bot-site/`, `zumi-bot-gallery/`, `CHANGELOG.md`, `release.yml`
- [User docs](docs/architecture/user-docs.md): `zumi-bot-docs/`; a change users can see updates its page there
- [Deploy and sync](docs/architecture/deploy-and-sync.md): `zumi-bot-server/deploy/`, desktop `sync*.ts`
- [Install and setup](docs/architecture/install.md): `setupServer.ts`, `auth/setup*.ts`, `Dockerfile`, `install.sh`
- [Codex agents](docs/architecture/codex.md): `core/codex/`, `shared/src/engine.ts`, anything engine-aware (`provider: codex`)
- [Git worktrees](docs/architecture/worktrees.md): `core/git/`, `shared/src/worktree.ts`, `GitChip.tsx`, `GitChangesPanel.tsx`, `useGitStatus.ts`, `state/gitStatus.ts`
- [Review loop](docs/architecture/review-loop.md): `core/attempts/`, `core/github/`
- [Edit, Resend, Fork](docs/architecture/edit-resend-fork.md): `versions.ts`, `fork.ts`, `sessionPoints.ts`, version switcher
- [Mid-turn messages](docs/architecture/mid-turn-messages.md): `steer.ts`, `sendKeys.ts`
- [Room clone](docs/architecture/room-clone.md): `roomClone.ts`, `roomSummary.ts`, `CloneRoomDialog.tsx`
- [Council](docs/architecture/council.md): `council*.ts`, `CouncilRound.tsx`
- [Agent commands](docs/architecture/agent-commands.md): `shared/src/commands.ts`, `commandResolver.ts`, `/` menu, `ModelPicker.tsx`, `/later`
- [Chat mode and effort](docs/architecture/chat-mode-and-effort.md): `shared/src/chatRun.ts`, `runPickers.ts`, `ChoicePicker.tsx`, Plan mode's approval
- [`/btw` side questions](docs/architecture/side-questions.md): `core/btw/`, `SidePanel.tsx`, `SideThreadView.tsx`
- [Thinking](docs/architecture/thinking.md): `thinkingDisplay.ts` (`--thinking-display`), `ThoughtRow.tsx`, `thought`, `thoughtBy`
- [Context and Compact](docs/architecture/context-and-compact.md): `ContextMeter.tsx`, `ColdNotice.tsx`, `keepWarm.ts`, Compact
- [App shell UI](docs/architecture/ui.md): `Settings.tsx`, `Rail.tsx`, `CommandPalette.tsx`, `FileViewer.tsx`, `ToolCallRow`, `agentNames.ts`, `liveTurns`, `SidePanelMenu`, `state/sidePanel.ts`
- [Routines](docs/architecture/routines.md): `core/routines/`, `core/hooks/`, `RoutineEditor.tsx`
- [Workflows](docs/architecture/workflows.md): `core/workflows/`, `shared/src/workflow*.ts`, `WorkflowEditor.tsx`, `StepInspector.tsx`, `TriggerInspector.tsx`, `net/useWorkflows.ts`, `workflowEvents.ts`, `fileWatchers.ts`, `mailWatchers.ts`, `shared/src/runWorkflow.ts` (`/run-workflow`)
- [Workflow steps](docs/architecture/workflow-steps.md): `httpCalls.ts`, `httpStep.ts`, `workflowRooms.ts`, `stepRules.ts`, `workflowChat.ts`, `freshStart.ts`
- [Workflow canvas](docs/architecture/workflow-canvas.md): `WorkflowCanvas.tsx`, `state/workflow*.ts`, `WorkflowNotes.tsx`, `WorkflowGroups.tsx`
- [Saved history](docs/architecture/definition-history.md): `core/history/`, `HistoryDialog.tsx`
- [Usage](docs/architecture/usage.md): `core/usage/`, `UsageView.tsx`, `CostChip.tsx`, `pricing.ts`
- [Jev](docs/architecture/jev.md): `core/jev/`, `JevSettings.tsx`
- [Notifications](docs/architecture/notifications.md): `core/notify/`, service worker, `NotificationsSettings.tsx`
- [Reply media](docs/architecture/media-cards.md): `core/media/`
- [Files panel and Restore](docs/architecture/files-panel.md): `core/files/`, `FilesPanel`, `fileRestore.ts`
- [Dispatched agents](docs/architecture/dispatched-agents.md): `core/dispatch/`, `shared/src/dispatch.ts`
- [Turn X-ray](docs/architecture/turn-xray.md): `core/xray/`, `shared/src/xray.ts`, `XrayPanel.tsx`
- [Background processes](docs/architecture/processes.md): `core/processes/`, `shared/src/processes.ts`, `Process*.tsx`
- [Run button](docs/architecture/run-blocks.md): `runBlock.ts`, `runResults.ts`
- [Pause and Resume](docs/architecture/pause-resume.md): `pause*.ts`, `chatTmp.ts`, Pause/Resume UI
- [Spend caps](docs/architecture/spend-caps.md): `core/caps/`, `shared/src/spendCaps.ts`, `SpendCapInput.tsx`, `dailySpendCap:`
- [Usage limit waits](docs/architecture/usage-limit-waits.md): `limitResumes.ts`, `limitNotice.ts`
- [Unread and Archive](docs/architecture/unread-and-archive.md): `readMarks.ts`, `unread.ts`, `archive.ts`, `ArchivedNav.tsx`
- [Message search](docs/architecture/message-search.md): `core/search/`, `shared/src/search.ts`, `MessageHits.tsx`
- [Hive recall](docs/architecture/recall.md): `core/recall/`, `shared/src/recall.ts`
- [Chat export](docs/architecture/chat-export.md): `core/export/`, `chatExport.ts`, `ExportDialog.tsx`
- [To-dos, cards and the task board](docs/architecture/todos.md): `core/todos/`, `shared/src/todos.ts`, `Todo*.tsx`
- [Inbox](docs/architecture/inbox.md): `Inbox*.tsx`, `state/inbox.ts`, `workflowMessages.ts`
- remind: docs/architecture/reminders.md
- [Night Shift](docs/architecture/night-shift.md): `core/nightShift/`, `nightShift.ts`, `NightShift*.tsx`, `ShiftReport.tsx`
- [Mission Control](docs/architecture/mission-control.md): `MissionControl.tsx`, `Office*`
- [Agent asks](docs/architecture/agent-asks.md): `core/asks/`, `AskCard.tsx`, `AskedBar.tsx`
- [Chat and card references](docs/architecture/references.md): `#` list, `state/refInput.ts`, `RefMenu.tsx`, `core/refs/`, `shared/src/refs.ts`
- [Zumi Bot automations](docs/architecture/zumi-bot-automations.md): `core/automations/`, `zumiBot.ts` prompt
- [Voice input](docs/architecture/voice-input.md): `core/voice/`, `useDictation.ts`
- [Voice requests](docs/architecture/voice-conversations.md): `voiceTalk*`, `useVoiceTalk.ts`, `voiceRoute.ts`, `voiceTitle.ts`, `voiceWords.ts`, `VoiceTalkView.tsx`
- [Agent Coach](docs/architecture/agent-coach.md): `core/coach/`, `shared/src/coach.ts`, `Coach*.tsx`, `AgentCoachCard.tsx`
- [Agents and memory](docs/architecture/agents.md): `core/agents/`, `core/memory/`, `approvalStore.ts`, Agent Studio
- [Computer use](docs/architecture/computer-use.md): `core/desktop/`, `DesktopPanel.tsx`
- [Share your screen](docs/architecture/screen-share.md): `core/screen/`, `shared/src/screen.ts`, `Screen*.tsx`, `screenShare.ts`, `displayMedia.ts`
- [Terminal input](docs/architecture/terminal-input.md): `core/terminalInput/`, `InputRequest*`
- [Browser audit tools](docs/architecture/browser.md): `core/browser/`
- [Browser recording](docs/architecture/browser-recording.md): `recordingSession.ts`, `browserStep.ts`
- [Vault](docs/architecture/vault.md): `core/vault/`, `shared/src/vault.ts`, `deploy/vaultSync.mjs`, `VaultSettings.tsx`
- [Channels](docs/architecture/channels.md): `core/channels/`
- [Connectors](docs/architecture/connectors.md): `core/connectors/`, `shared/src/connectors.ts`, `ConnectorsSettings.tsx`, `state/connectors.ts`
- [Governance](docs/architecture/governance.md): `core/audit/`, `core/isolation/`
- [Servers, plugins, skills and hooks](docs/architecture/extensions.md): `core/extensions/`, `shared/src/extensions.ts`, `ExtensionsSettings.tsx`, `AgentLoadout.tsx`, `AgentOwnExtensions.tsx`, `state/extensions*.ts`, `extensionForms.ts`, `agentLoadout.ts`
- [Auth](docs/architecture/auth.md): `backend/src/auth/`
- [Data folder](docs/architecture/data.md): `ZUMIBOT_DATA_DIR`, any new file in the data dir
- [Fleet view](docs/architecture/fleet.md): fleetRelay.ts, fleetAnswer.ts, railState.ts, serverView.ts, shared/src/fleet.ts, state/fleet.ts, useFleet.ts
- [Desktop shell](docs/architecture/desktop-shell.md): `zumi-bot-desktop/src/`, `IslandView.tsx`, `state/island*.ts`, `IslandSettings.tsx`

## Testing notes

- All vitest projects use the `node` environment. Frontend tests cover only the pure modules in `src/state/` and `src/net/`, so keep logic out of components.
- The backend's HTTP/WebSocket tests use `tests/http/helpers.ts`. The frontend's socket tests use `tests/net/fakeSocket.ts`.

## Conventions

- Secrets never go into logs, URLs or error messages; error messages name the env var, never its value.
- Dependencies are pinned to exact versions; every workspace shares one version (use `bump:*`).
- Comments are short and say *why* (an ordering constraint, a race, a security reason).
- The previous Electron app at `/home/mhdaljuboori/Developments/Desktop/ClaudeBot` is read-only reference. Never edit it.
- Ask before installing the `.deb`, touching the VPS, using sudo, changing DNS, or handling the real password/2FA.
