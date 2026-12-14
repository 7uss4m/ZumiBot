# Primary Peer (Hub) — Single Point of Truth for Laptop + VPS

**Date:** 2026-12-14  
**Status:** Proposed  
**Repo:** ZumiBot

## Goal

Run two ZumiBot instances — an always-on server (`office`, at `https://zumibot.example.com`) and a local laptop desktop app — while keeping one shared **single point of truth** on `office` for:

1. **Memory (`Mem0`)** — *Already done* (one Mem0 server for both, e.g. `https://mem0.example.com`, with the same `ZUMIBOT_MEMORY_USER_ID`).
2. **Board (`todos`)** — one live task board with both local (`office`) and peer (`<agent>@laptop`) assignees.
3. **Workflows** — definitions, triggers, and run history hosted on `office`, viewable and runnable from both UIs.
4. **Routines & Watches** — scheduled on `office` only (never sleeping or double-firing), controlled from both UIs.
5. **Apps (`MiniApps`)** — pinned mini-apps and live data feeds hosted on `office`, rendered identically on laptop and phone.
6. **Missions (`Night Shift` / `Goals`)** — coordinated on `office` with steps/tasks able to target either local (`office`) or peer (`<agent>@laptop`) agents.

Meanwhile, **Chats & Sessions** (`chats/`, `chats.json`) and **Agents / Skills / Agent Memory** (`~/.claude/{agents,skills,agent-memory}`) stay local to each machine (with `npm run sync` / `VPS_CONTAINER` keeping agents & skills aligned when desired, and `@agent@peer` handling cross-machine delegation).

---

## Architecture: Hub Setting in `Settings → Peers`

Instead of introducing separate URLs, tokens, and auth flows per subsystem, reuse the existing authenticated Peer connection (`/api/peer/*` with bearer token in `peers.json`):

- **New setting** (in `settings.json` + **Settings → Peers**):
  - `hubPeerId: string | null` — defaults to `null` (standalone local mode works unchanged with no Hub, and switching back to `None` returns to local mode anytime). When multiple peers are paired, pick which single peer is the primary Hub; other paired peers remain normal peers for `@agent@peer` asks and assignments.
  - `hubModules`: `{ board: boolean, workflows: boolean, routines: boolean, apps: boolean, missions: boolean }` (all `true` by default when `hubPeerId` is set).
- **Transport & Auth:** Laptop backend proxies the enabled modules' RPC/MCP calls to `https://<hub>/api/peer/<module>/...` using the paired peer's outbound bearer token. On the Hub, `/api/peer/{todos,workflows,routines,miniapps,nightshift}/*` require `peer.mine === true` (owner-only).
- **Offline behavior:** Fail fast with a clear *"Hub (`office`) is unreachable"* banner/error rather than silently diverging into a second local file.

---

## Phased Implementation Plan

### Phase 1 — Board (`todos`) + Cross-Machine Assignees
1. **Peer HTTP endpoints (`http/peer.ts`):**
   - Expose `GET /api/peer/todos`, `POST /api/peer/todos` (add), `PATCH /api/peer/todos/:id` (edit/check/assign/move/comment), `DELETE /api/peer/todos/:id`, `GET /api/peer/todos/:id/files`.
2. **Laptop proxy (`todosHandlers.ts` + `todoIpc.ts`):**
   - When `hubPeerId` is set and `hubModules.board` is enabled, route both UI RPC calls (`todos:*`) and agent MCP calls (`zumibot_todos`) to the Hub's `/api/peer/todos/*` endpoints.
   - Forward WebSocket/change notifications (or short-poll while the board drawer is open) so UI updates appear promptly.
3. **Remote assignee support (`taskCards.ts`):**
   - `taskCards.ts#placeFor` currently requires `assignee` to be a local agent in `d.agents()`. Allow `<agent>@<peer>` assignees when the peer is paired and reachable, and route `To do` card dispatch to that peer via `/api/peer/asks` (or `peerAsks`).
   - In the laptop UI, show both local agents and Hub agents (`<agent>@office`) in the board assignee picker.

### Phase 2 — Workflows, Routines & Watches
1. **Peer HTTP endpoints (`http/peer.ts`):**
   - `/api/peer/workflows/*` (list, get, save, delete, run, runs, abort)
   - `/api/peer/routines/*` (list, save, delete, toggle, run, runs)
2. **Laptop proxy (`workflowsHandlers.ts`, `routinesHandlers.ts`):**
   - When `hubModules.workflows` / `hubModules.routines` is enabled, UI reads and writes `office`'s workflows/routines directly.
   - Disable the local laptop scheduler for `routines` when `hubModules.routines` is enabled so schedules never double-fire.

### Phase 3 — Apps (`MiniApps`)
1. **Peer HTTP endpoints (`http/peer.ts`):**
   - `/api/peer/miniapps/*` (list, get, create, update, setData, setRefresh, remove)
2. **Laptop proxy (`miniAppsHandlers.ts` + `miniAppIpc`):**
   - Laptop UI and laptop agents (`zumibot_miniapps`) read/update `office`'s pinned apps and live JSON feeds.

### Phase 4 — Missions (`Night Shift` / `Goals`)
1. **Hub-owned Night Shift (`nightShiftStore.ts`, `nightShiftHandlers.ts`):**
   - Proxy `nightShift:*` RPCs to `office` when `hubModules.missions` is enabled.
   - Allow each mission task/step to specify either a local agent on `office` or a peer agent (`<agent>@laptop`), keeping execution state and PR tracking in one place on `office`.

---

## Separate vs. Shared Summary

| Subsystem | Scope | Reason |
|---|---|---|
| Memory (`Mem0`) | Shared (`https://mem0.example.com`) | One knowledge base across all agents & devices |
| Board, Workflows, Routines, Apps, Missions | Hub (`office` via `/api/peer/*`) | Single source of truth; 24/7 execution without duplicates |
| Chats & Sessions | Per machine | Fast local execution, offline tolerance, clean process trees |
| Agents, Skills, Agent Memory | Per machine + `npm run sync` | Local edits + two-way sync (`VPS_CONTAINER` supported) |
| Channels (`Telegram` / `Slack`), Backups | `office` only | One bot listener; nightly backup + laptop pull |
