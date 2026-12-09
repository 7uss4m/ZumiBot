# Mini-Apps v2: live data, agent tools, ask, refresh

Goal: a pinned Mini-App stays alive. Agents and routines can feed it data and update it, and the app can ask its agent a question and get the answer back. Read `docs/architecture/mini-apps.md`, `CLAUDE.md` and the area docs named below before changing code.

Hard rules (from `CLAUDE.md`):
- Test first for every pure rule. Frontend logic lives in `src/state/` or `src/net/`, never only in components.
- Network stays blocked inside the iframe (`connect-src 'none'`). Data reaches an app only through the host bridge.
- Never add `--dangerously-skip-permissions` or `bypassPermissions`. Secrets never in logs, URLs or errors.
- A new API method touches `ZumiBotApi` (`shared/src/types.ts`), `rpc/handlers/miniAppsHandlers.ts` and `frontend/src/net/api.ts`. New data files go in `docs/architecture/data.md` and the backup scope.
- Update `docs/architecture/mini-apps.md` and `zumi-bot-docs/src/content/docs/chatting/mini-apps.md` in the same change. Keep root `CLAUDE.md` under 16 KB.
- Do not commit, push or switch branches. Leave changes in the working tree.

## 1. Data feed (`zumi.data`)

- Store: `<dataDir>/miniapps-data/<id>.json`, separate from user `state`, written by agents/routines only. Cap `MINIAPP_DATA_MAX` = 512 KiB, `writeFileAtomic`, removed with the app, in backup.
- RPC: `miniapps:getData`, `miniapps:setData` (server-side callers and UI "Clear data"). Broadcast `miniapps:dataChanged {id, updatedAt}`.
- Bridge: `zumi.data.get()` returns `{value, updatedAt}`; `zumi.data.onChange(cb)` fires when the host pushes `zumi:data` after a broadcast. No gesture needed (read-only). Inline unpinned widgets have no data feed (returns `null`).
- Tests: store caps and corrupt-file handling, handler arg checks, bridge gating, push on change.

## 2. Agent tools (`zumibot_miniapps` MCP bridge)

Follow the existing bridge pattern (`core/todos/todoBridge.ts`, `core/processes/processBridge.ts`, its prompt file and the `chatService.ts` wiring).
- `miniapps_list` — id, title, format, chat, updatedAt, data updatedAt.
- `miniapps_get` — code, data, title (no user `state`).
- `miniapps_set_data(id, json)` — writes the data feed. Allowed without a card for the agent whose chat created the app; other agents go through the normal permission request.
- `miniapps_update(id, code, title?)` — always a normal permission request (approval card), never auto-allowed or remembered. On success resets `trust` like `MiniAppStore.update` already does.
- Side/probe form (watches, scheduled checks): only `list`, `get`, `set_data`; `update` refused with `Not available in a scheduled check`.
- Every write is audited like the existing `MiniApp` audit entries.
- Shorten `MINIAPP_SYSTEM` and mention the tools there in one line.

## 3. `zumi.ask(prompt)` returns an answer

- Bridge call `zumi.ask(text)` → Promise<string>. Needs a trusted gesture (same rule as `sendPrompt`), confirm dialog unless the app's `trust.askChatIds` has the chat (revocable in Permissions; code edit resets it).
- Server: runs a side question on the app's source chat through `core/btw` (no tools, the existing deny hook), does not write a chat item or set unread. Timeout 3 min, one ask in flight per app, prompt capped at 4 000 chars, answer capped at 64 KiB. Audited.
- If the source chat is gone, reject with a clear error.
- Tests: gating, cap, one-in-flight, source-gone error.

## 4. Refresh schedule

- `MiniAppView` gets **Refresh…**: pick every 15 min / 1 h / 6 h / daily, or off. It creates or updates a quiet routine (see `docs/architecture/routines.md`) bound to the app (`app.refresh = {routineId, every}`) whose prompt tells the source agent to update the app with `miniapps_set_data`. Deleting the app or turning refresh off deletes that routine. Renaming an agent must keep it working (follow the rename order in `CLAUDE.md`).
- Shows "Updated 5 min ago" from data `updatedAt`, and a **Refresh now** button that runs the routine once.
- Tests: pure schedule ↔ routine mapping, cleanup on delete.

## 5. Cleanups

- Move logic out of `MiniAppFrame.tsx` (695 lines) and `MiniAppView.tsx` (540) into `state/` modules with tests. Components should mostly render.

## Done when

- `npm test`, `npm run typecheck` and `npm run lint` pass in this worktree.
- Docs updated as listed. Report back: what you built per section, files touched, anything skipped and why.
