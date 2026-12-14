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

### Phase 2 — decisions (2026-12-14, after Phase 1)

Phase 1 found that a Local-mode laptop answers 404 on every peer route, so the hub can never call it: anything the hub wants run on the laptop waits until the laptop pulls it. Phase 2 follows that model and is split in two.

**2a — Routines and watches (the `routines` module).**
- The laptop's Routines view reads and edits the hub's routines (`POST /api/peer/routines/call`, an allowlist of the `routines:*` methods, names mapped as on the board: the hub's `x` is `x@<hub>` on the laptop, the laptop's `y` is `y@<laptop>` on the hub).
- The laptop's own scheduler stops firing its own routines while the module is on, so nothing fires twice. Its routines stay in its `routines.json`, untouched, and come back when the module is switched off.
- **Watches stay with their chat.** A watch belongs to one chat, and a chat never leaves its server, so an agent's watch is made, scheduled and run where its chat is. The laptop keeps scheduling its own watches while the module is on, and its Routines list shows them beside the hub's. (The spec's "scheduled on `office` only" can't hold for a watch on a laptop chat: its check has to run in that chat.)
- **A hub routine for a laptop agent** (a new chat with `coder@laptop`, or a laptop chat as the target, `target.peer`) is timed on the hub (schedule, missed policy, end date, webhook condition) but runs on the laptop: the hub records the run as `waiting` with `peer`, the laptop pulls it (`GET routines/jobs`, `POST routines/take`), runs it through its own runner under the same run id, and reports each change back (`POST routines/report`). While one run waits for a laptop that is off, later firings are skipped as missed, so a laptop that was off for a week runs once, not seven times.
- A routine that starts a room with agents from both servers is refused (rooms stay on one server).

**2b — Workflows (the `workflows` module)**: built. Same pull model: the hub runs every workflow; an Agent step or For each item that names a laptop agent waits on the hub as a step job until the laptop takes it, runs the turn in its own chat and reports the chat, cost and end, and the run goes on on the hub. Decisions:
- A watch's workflow (its follow-up steps) stays on its chat's server, like the watch.
- Rooms and Browser steps take the running server's agents only; a Chat step names the hub's chats.
- `/run-workflow` in a laptop chat runs only the laptop's own workflows; hub ones run from the Workflows view.
- A laptop step's turn ends its hub slot: Pause there fails it, and no usage-limit wait or spend cap holds it.
- Turn cost is reported to the hub per turn; the laptop's step chats are not archived when the run ends.

### Phase 3 — Apps (`MiniApps`)
1. **Peer HTTP endpoints (`http/peer.ts`):**
   - `/api/peer/miniapps/*` (list, get, create, update, setData, setRefresh, remove)
2. **Laptop proxy (`miniAppsHandlers.ts` + `miniAppIpc`):**
   - Laptop UI and laptop agents (`zumibot_miniapps`) read/update `office`'s pinned apps and live JSON feeds.

### Phase 3 — decisions (2026-12-14): built

- The hub holds every app, its saved state and its data feed; an app's chat stays on its server (`app.peer` names it on the hub).
- What needs that chat (`readFile` in its folder, `ask`, a prompt) runs on the chat's server: from the laptop, a laptop-chat app's calls run on the laptop, a hub-chat app's on the hub. On the hub, those calls for a laptop-chat app are relayed: held until the laptop's next pull takes them, refused at once while the laptop is not connected (follow-up, 2026-12-14).
- A refresh of a laptop-chat app is a hub routine targeting that chat, which runs on the laptop; it needs the Routines module on too.
- A paired server may change an app's title, format, code, trust, refresh recipe and last opened time, never its chat or folder.
- The laptop's own apps stay in its `miniapps.json`, untouched, and come back when the module is off. Each is also copied to the hub once, under its id, with its permissions, state and feed (follow-up, 2026-12-14); its refresh schedule is set again there.
- Renaming a laptop agent also renames it on the laptop's apps on the hub (follow-up, 2026-12-14).

### Phase 4 — Missions (`Night Shift` / `Goals`)
1. **Hub-owned Night Shift (`nightShiftStore.ts`, `nightShiftHandlers.ts`):**
   - Proxy `nightShift:*` RPCs to `office` when `hubModules.missions` is enabled.
   - Allow each mission task/step to specify either a local agent on `office` or a peer agent (`<agent>@laptop`), keeping execution state and PR tracking in one place on `office`.

### Phase 4 — decisions (2026-12-14): built

- The hub's Night Shift runs the hub's own agents only. A card for a laptop agent is skipped with "Night Shift skips this: it runs the hub's own agents only." Laptop agents in hub shifts are a possible later step: PR fence, budget, quiet notices and the report would have to cross servers.
- With Missions (and Board) on, the laptop's Night Shift panel and Inbox reports are the hub's (`POST /api/peer/nightshift/call`). Each card's outcome is read on the hub, and the report opens no hub chat on the laptop.
- While the Board is on the hub, the laptop's own Night Shift opens no shift and starts no card (it would run the frozen local board). This fixes a Phase 1 gap.
- Goals (`/reach-goal`) belong to their chat and stay where it is; Autopilot stays per machine.

---

## Separate vs. Shared Summary

| Subsystem | Scope | Reason |
|---|---|---|
| Memory (`Mem0`) | Shared (`https://mem0.example.com`) | One knowledge base across all agents & devices |
| Board, Workflows, Routines, Apps, Missions | Hub (`office` via `/api/peer/*`) | Single source of truth; 24/7 execution without duplicates |
| Chats & Sessions | Per machine | Fast local execution, offline tolerance, clean process trees |
| Agents, Skills, Agent Memory | Per machine + `npm run sync` | Local edits + two-way sync (`VPS_CONTAINER` supported) |
| Channels (`Telegram` / `Slack`), Backups | `office` only | One bot listener; nightly backup + laptop pull |
