# CLAUDE.md

ZumiBot is a chat UI for Claude Code agents (`~/.claude/agents/*.md`), alone or in groups. Runs as a Node server via browser (VPS mode, behind a proxy) or a thin Electron shell (Local mode, same server).

## Commands

Run from root (npm workspaces, Node >= 22).

```bash
npm test # all unit tests
npx vitest run zumi-bot-server/backend/tests/core/chatService.test.ts # one file
npx vitest run --project backend -t "some test name" # one project by name
npm run typecheck # tsc --noEmit in every workspace
npm run lint # eslint: promise-safety rules
npm run build:server # frontend (vite), then backend -> backend/dist/
npm run build # build:server + desktop shell
npm run dev # build:server, then electron-vite dev
npm run build:deb # the .deb
npm run bump:patch # bump every workspace + a CHANGELOG section (:minor, :major, bump:set -- X.Y.Z)
npm run desktop:check # computer use: programs found or missing
```

[E2E suites, probes and the Codex smoke run](docs/architecture/e2e.md). After every Claude Code update run `npm run e2e` (it checks the hidden `--resume-session-at`/`--fork-session` flags edit and resend use), `probe:sandbox` and `probe:embed`. `npm run sync` and the Sync window: [Deploy and sync](docs/architecture/deploy-and-sync.md).

## Layout

- `zumi-bot-server/shared` – types and pure helpers for both sides, imported as `@zumibot/shared/<file>` (raw `.ts`). `types.ts` holds `ZumiBotApi`, the contract between UI and server.
- `zumi-bot-server/backend` – Node server, auth, CLI. Vite builds one self-contained `dist/server.mjs`, with `dist/login/` and `dist/web/` beside it.
- `zumi-bot-server/frontend` – React 19 UI (Tiptap, react-markdown, KaTeX, Mermaid).
- `zumi-bot-desktop` – Electron shell (package `zumibot`). Never bundles the UI; loads pages from the connected server.
- `zumi-bot-docs` – Astro Starlight user docs (docs.zumibot.run).
- `docs/superpowers/` – specs, plans and handoffs.

## Architecture

**Transport.** One WebSocket per tab at `/ws`. Frontend `net/api.ts` implements `ZumiBotApi` on `net/rpc.ts`, sending `{id, method, args}` (`shared/src/rpc.ts`). Backend `rpc/hub.ts` routes `'area:verb'` (`chats:send`, ...) to `rpc/handlers/<area>Handlers.ts`; handlers check args with `rpc/args.ts`. Server events (`chats:push`, ...) go to every tab. `chats:send` settles when its turn ends, so a dropped socket rejects it while the turn runs on, quietly when its message is stored (`quietRejection`, `state/sendFailure.ts`); the reply or error item arrives after reconnect. A new API method touches `ZumiBotApi` (`shared/src/types.ts`), its area's handler, and `frontend/src/net/api.ts`. Uploads (`/api/attachments/stage`) and downloads are HTTP routes (`http/server.ts`).

**Chat items as deltas.** `rpc/itemsFeed.ts` sends only the items past each chat's last pushed list, with a `seq`. The client (`state/itemSync.ts`, `resync.ts`) splices them in, reloading on a gap. Pages load newest-first (`ITEMS_PAGE`); a jump to an old message is one request (`until`, see [Message search](docs/architecture/message-search.md)). Items rewritten without a push (agent rename): call `feed.reset()`.

**Wiring.** `backend/src/app.ts#startServer` locks the data dir, calls one `wire<Area>(ctx, needs)` per area in `src/wiring/` (no DI; a new area is one file and one call: [Wiring](docs/architecture/wiring.md)), and listens on `127.0.0.1` only. Entry: `main.ts` → `cli.ts` (`serve | busy | set-password | setup-2fa`).

**Running claude.** `core/chat/claudeRunner.ts` spawns the `claude` CLI per turn: `-p --agent <name> [--resume <sessionId>] --input-format stream-json --output-format stream-json --permission-prompt-tool stdio`. `streamParser.ts` reads it. Tool approvals return over stdio (`controlProtocol.ts`) as cards. `AskUserQuestion` gets a question card; answers return as `updatedInput.answers` (`chats:answerQuestions`). `ExitPlanMode` gets a plan card (`PlanCard.tsx`): Approve keeps the input and the CLI restores the prior mode (a chat begun in Plan mode gets `setMode` to the server's: [Chat mode and effort](docs/architecture/chat-mode-and-effort.md)); Keep planning denies with optional feedback and the agent revises (`chats:answerPlan`). A plan is never auto-allowed or remembered. Never add `--dangerously-skip-permissions` or `bypassPermissions` (except native Antigravity `agy acp` in `auto` Turbo mode). The runner closes stdin on `result` and sets `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`, since background tasks (async subagents, `run_in_background`, Monitor) would outlive the reply. `claudeLocator.ts` finds the binary; `shellEnv.ts` reads the shell's `PATH`.

**Single chats vs. groups.** `ChatService` runs one agent per chat. `GroupService` runs rooms. Group sends skip `ChatService.send` (its chat claim would collide). A moderator (`moderator.ts`, a `claude` call with a JSON schema) picks the next speakers from `@mentions`, the queue (`groupQueue.ts`) and a hop cap. A Codex member's turns run on Codex; the moderator stays a `claude` call ([Codex agents](docs/architecture/codex.md)). Rename: synchronously move remembered approvals before agents-folder watcher removal; then running group rooms, stored chats, settings, sidebar; voice talk settings, routines last, both caught and logged (`agents:save`, `agentsSync.ts`).

**Dev/test hooks.** Read through `devEnv()` (`backend/src/devEnv.ts`), ignored when `NODE_ENV=production`: `ZUMIBOT_PERMISSION_MODE=manual`, ...: see [E2E](docs/architecture/e2e.md). Packaged desktop sets `NODE_ENV=production`. `ZUMIBOT_VAULT_KEY_FILE` is no dev hook; test servers point it at a temp dir, never `~/.config/zumibot-vault`.

**Data.** `ZUMIBOT_DATA_DIR`, default `~/.local/share/zumibot`. [data.md](docs/architecture/data.md) lists its files.

## Docs by area

Docs: `docs/architecture`. Read first; update with changes. New area: doc + index + pointer. Max 16 KB. Find frontend docs with `rg -l <FileName> docs/architecture`.

- [Wiring](docs/architecture/wiring.md): `src/wiring/`, `app.ts`, `control.ts`
- [Agent packs](docs/architecture/agent-packs.md): `core/packs/`, `agentPack*.ts`, `AgentPack*.tsx`
- [Engines](docs/architecture/engines.md): `core/engines/`, `core/grok/`, `shared/src/engine.ts`
- [Protocol engines](docs/architecture/protocol-engines.md): ACP and AG-UI, `core/acp/`, `core/agui/`
- [E2E suites and probes](docs/architecture/e2e.md): `zumi-bot-server/e2e/`, any `e2e:*` script, fake CLIs in `backend/tests/fixtures/`
- [Updates and showcase](docs/architecture/updates.md): `core/update/`, `shared/src/{update,desktopUpdate}.ts`, `desktopUpdat*.ts`, `Update*.tsx`, `useUpdate.ts`, `zumi-bot-{site,gallery}/`, `CHANGELOG.md`, `release.yml`
- [User docs](docs/architecture/user-docs.md): `zumi-bot-docs/`; user-visible changes update its page there
- [Deploy and sync](docs/architecture/deploy-and-sync.md): `zumi-bot-server/deploy/`, desktop `sync*.ts`
- [Install and setup](docs/architecture/install.md): `setupServer.ts`, `auth/setup*.ts`, `Dockerfile`, `install.sh`
- [Codex agents](docs/architecture/codex.md): `core/codex/`, `shared/src/engine.ts`, anything engine-aware (`provider: codex`)
- [Git worktrees](docs/architecture/worktrees.md): `core/git/`, `shared/src/worktree.ts`, `Git{Chip,ChangesPanel}.tsx`, `useGitStatus.ts`, `state/gitStatus.ts`; [conflict radar](docs/architecture/conflict-radar.md): `conflictRadar.ts`
- [Review loop](docs/architecture/review-loop.md): `core/attempts/`, `core/github/`
- [Edit, Resend, Fork](docs/architecture/edit-resend-fork.md): `versions.ts`, `fork.ts`, `sessionPoints.ts`, version switcher
- [Mid-turn messages](docs/architecture/mid-turn-messages.md): `steer.ts`, `sendKeys.ts`; [Undo](docs/architecture/undo-send.md): `undoSend.ts`
- [Branch map](docs/architecture/branch-map.md)
- [Table tools](docs/architecture/table-tools.md): `MarkdownTable.tsx`, `state/{tableTools,xlsx}.ts`
- [Whiteboard](docs/architecture/whiteboard.md): `core/whiteboard/`, `Whiteboard*.tsx`, `whiteboard.ts`
- [Room clone](docs/architecture/room-clone.md): `room{Clone,Summary}.ts`, `CloneRoomDialog.tsx`
- [Council](docs/architecture/council.md): `council*.ts`, `CouncilRound.tsx`
- [Agent commands](docs/architecture/agent-commands.md): `shared/src/commands.ts`, `commandResolver.ts`, `/` menu, `ModelPicker.tsx`, `/later`
- [Chat mode and effort](docs/architecture/chat-mode-and-effort.md): `shared/src/chatRun.ts`, `runPickers.ts`, `ChoicePicker.tsx`, Plan mode's approval
- [`/btw` side questions](docs/architecture/side-questions.md): `core/btw/`, `Side{Panel,ThreadView}.tsx`
- [Thinking](docs/architecture/thinking.md): `thinkingDisplay.ts` (`--thinking-display`), `ThoughtRow.tsx`, `thought{,By}`
- [Context and Compact](docs/architecture/context-and-compact.md): `{ContextMeter,ColdNotice}.tsx`, `keepWarm.ts`, Compact
- [App shell UI](docs/architecture/ui.md): `{Settings,Rail,CommandPalette,FileViewer}.tsx`, `ToolCallRow`, `agentNames.ts`, `liveTurns`, `SidePanelMenu`, `state/sidePanel.ts`
- [Routines](docs/architecture/routines.md): `core/routines/`, `core/hooks/`, `RoutineEditor.tsx`
- [Workflows](docs/architecture/workflows.md): `core/workflows/`, `shared/src/{workflow*,runWorkflow}.ts`, `*Inspector.tsx`, `net/useWorkflows.ts`, `workflowEvents.ts`, `{file,mail}Watchers.ts`
- [Workflow steps](docs/architecture/workflow-steps.md): `http{Calls,Step}.ts`, `workflowRooms.ts`, `stepRules.ts`, `workflowChat.ts`, `freshStart.ts`
- [Workflow canvas](docs/architecture/workflow-canvas.md): `Workflow{Canvas,Notes,Groups}.tsx`, `state/workflow*.ts`
- [Saved history](docs/architecture/definition-history.md): `core/history/`, `HistoryDialog.tsx`
- [Time-left hint](docs/architecture/turn-eta.md): `turnTimes*.ts`, `turnEta.ts`, `useTurnEtas.ts`
- [Usage](docs/architecture/usage.md): `core/usage/`, `{UsageView,CostChip}.tsx`, `pricing.ts`; [Wrapped](docs/architecture/wrapped.md)
- [Jev](docs/architecture/jev.md): `core/jev/`, `JevSettings.tsx`
- [Notifications](docs/architecture/notifications.md): `core/notify/`, service worker, `NotificationsSettings.tsx`
- [Reply media](docs/architecture/media-cards.md): `core/media/`
- [Files panel and Restore](docs/architecture/files-panel.md): `core/files/`, `FilesPanel`, `fileRestore.ts`
- [Dispatched agents](docs/architecture/dispatched-agents.md): `core/dispatch/`, `shared/src/dispatch.ts`
- [Turn X-ray](docs/architecture/turn-xray.md): `core/xray/`, `shared/src/xray.ts`, `XrayPanel.tsx`
- [Background processes](docs/architecture/processes.md): `core/processes/`, `shared/src/processes.ts`, `Process*.tsx`
- [Live preview links](docs/architecture/live-preview.md): `core/previews/`, `{shared/src,http}/preview.ts`, `{Preview*,MakePublicDialog}.tsx`
- [Run button](docs/architecture/run-blocks.md): `run{Block,Results}.ts`
- [Live Mini-Apps](docs/architecture/mini-apps.md): `core/miniapps/`, `shared/src/miniApps.ts`, `MiniApp*`, `AppsSidebar.tsx`, `chatToApp.ts`
- [Mini-App share](docs/architecture/mini-app-share.md): `miniAppShare*`, `miniAppScan.ts`
- [Check command](docs/architecture/chat-check.md): `core/checks/`, `chatCheck.ts`, `CheckChip.tsx`
- [Reach goal](docs/architecture/reach-goal.md): `core/goals/`, `reachGoal.ts`, `GoalChip.tsx`
- [Pause and Resume](docs/architecture/pause-resume.md): `pause*.ts`, `chatTmp.ts`, Pause/Resume UI
- [Spend caps](docs/architecture/spend-caps.md): `core/caps/`, `shared/src/spendCaps.ts`, `SpendCapInput.tsx`, `dailySpendCap:`
- [Usage limit waits](docs/architecture/usage-limit-waits.md): `limit{Resumes,Notice}.ts`
- [Unread and Archive](docs/architecture/unread-and-archive.md): `readMarks.ts`, `unread.ts`, `archive.ts`, `ArchivedNav.tsx`
- [Message search](docs/architecture/message-search.md): `core/search/`, `shared/src/search.ts`, `MessageHits.tsx`
- [Hive recall](docs/architecture/recall.md): `core/recall/`, `shared/src/recall.ts`
- [Chat export](docs/architecture/chat-export.md): `core/export/`, `chatExport.ts`, `ExportDialog.tsx`
- [To-dos, cards and the task board](docs/architecture/todos.md): `core/todos/`, `shared/src/todos.ts`, `Todo*.tsx`
- [Inbox](docs/architecture/inbox.md): `Inbox*.tsx`, `state/inbox.ts`, `workflowMessages.ts`
- [Welcome back](docs/architecture/welcome-back.md): `core/welcome/`
- [Reminders](docs/architecture/reminders.md)
- [Remembered threads](docs/architecture/remembering.md)
- [Autopilot](docs/architecture/autopilot.md): `core/autopilot/`, `shared/src/autopilot.ts`
- [Night Shift](docs/architecture/night-shift.md): `core/nightShift/`, `nightShift.ts`, `NightShift*.tsx`, `ShiftReport.tsx`
- [Mission Control](docs/architecture/mission-control.md): `MissionControl.tsx`, `Office*`
- [Agent asks](docs/architecture/agent-asks.md): `core/asks/`, `AskCard.tsx`, `AskedBar.tsx`
- [Peer asks](docs/architecture/peer-asks.md): `core/peers/`, `Peer*.tsx`
- [Chat and card references](docs/architecture/references.md): `#` list, `state/refInput.ts`, `RefMenu.tsx`, `core/refs/`, `shared/src/refs.ts`
- [Zumi Bot automations](docs/architecture/zumi-bot-automations.md): `core/automations/`, `zumiBot.ts` prompt
- [Voice input](docs/architecture/voice-input.md): `core/voice/`, `useDictation.ts`, `useSpeech.ts`
- [Voice requests](docs/architecture/voice-conversations.md): `voiceTalk*`, `useVoiceTalk.ts`, `voice{Route,Title,Words}.ts`, `VoiceTalkView.tsx`
- [Autoskill](docs/architecture/autoskill.md): `core/autoskill/`
- [Agent Coach](docs/architecture/agent-coach.md): `core/coach/`, `shared/src/coach.ts`, `*Coach*.tsx`
- [Ratings](docs/architecture/ratings.md): `core/ratings/`; [Your twin](docs/architecture/twin.md): `core/twin/`, `TwinSettings.tsx`
- [Agents and memory](docs/architecture/agents.md): `core/agents/`, `core/memory/`, `approvalStore.ts`, Agent Studio
- [Computer use](docs/architecture/computer-use.md): `core/desktop/`, `DesktopPanel.tsx`; [My computer](docs/architecture/my-computer.md)
- [Share your screen](docs/architecture/screen-share.md): `core/screen/`, `shared/src/screen.ts`, `Screen*.tsx`, `screenShare.ts`, `displayMedia.ts`
- [Terminal input](docs/architecture/terminal-input.md): `core/terminalInput/`, `InputRequest*`
- [Terminals](docs/architecture/terminals.md): `core/terminals/`, `Terminal*.tsx`, `useTerminals.ts`, `state/terminals.ts`
- [Browser audit tools](docs/architecture/browser.md): `core/browser/`
- [Browser recording](docs/architecture/browser-recording.md): `recordingSession.ts`, `browserStep.ts`
- [Vault](docs/architecture/vault.md): `core/vault/`, `shared/src/vault.ts`, `deploy/vaultSync.mjs`, `VaultSettings.tsx`
- [Channels](docs/architecture/channels.md): `core/channels/`
- [Website embed](docs/architecture/website-embed.md): `core/embeds/`, `http/embed.ts`, `embed.js`, `WebsiteSettings.tsx`
- [Connectors](docs/architecture/connectors.md): `core/connectors/`, `shared/src/connectors.ts`, `ConnectorsSettings.tsx`, `state/connectors.ts`
- [Governance](docs/architecture/governance.md): `core/audit/`, `core/isolation/`
- [Servers, plugins, skills and hooks](docs/architecture/extensions.md): `core/extensions/`, `shared/src/extensions.ts`, `AgentLoadout.tsx`, `state/extensions*.ts`, `extensionForms.ts`, `agentLoadout.ts`
- [Invites](docs/architecture/invites.md): `core/invites/`, `guest*.ts`, `src/guest/`, `Invite*.tsx`
- [Auth](docs/architecture/auth.md): `backend/src/auth/`
- [Data folder](docs/architecture/data.md): `ZUMIBOT_DATA_DIR`, any new file in the data dir
- [Backup](docs/architecture/backup.md): `core/backup/`, `Backup*.tsx`
- [Diagnostics](docs/architecture/diagnostics.md): `*iagnostics*`
- [Fleet view](docs/architecture/fleet.md): `fleet*.ts`, `railState.ts`, `serverView.ts`, `useFleet.ts`
- [Desktop shell](docs/architecture/desktop-shell.md): `zumi-bot-desktop/src/`, `Island*.tsx`, `state/island*.ts`

## Testing notes

- Vitest projects run in `node`. Frontend tests cover only pure `src/{state,net}/` modules: keep logic out of components.
- Backend HTTP/WebSocket tests use `tests/http/helpers.ts`; frontend socket ones `tests/net/fakeSocket.ts`.

## Conventions

- Secrets never go into logs, URLs or errors; errors name the env var, never its value.
- Deps pinned exactly; every workspace shares one version (`bump:*`).
- Comments are short, say *why*.
- Old Electron app `/home/mhdaljuboori/Developments/Desktop/ClaudeBot`: read-only, never edit.
- Ask before: installing the `.deb`, VPS changes, sudo, DNS, the real password/2FA.
