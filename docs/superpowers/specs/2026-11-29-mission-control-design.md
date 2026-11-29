# Mission Control: every running agent on one screen

## Intent

A full-screen grid with one tile per running agent. Each tile shows the agent's latest line, its current tool and a live
cost counter; tiles waiting on the user pulse. A click opens the chat. It is meant for a second monitor (watch many
agents at once without hopping between chats) and for promo videos, so it has to look calm and alive, not like a log.

## Goals

- One tile per **running turn**: a single chat's turn is one tile; a room with three members working is three tiles,
  each labelled with the room's title. Workflow step, routine and agent-to-agent ask chats count: they are running
  agents too.
- A tile is keyed by **chat and agent** (a single chat's own agent; a room member). When the same chat and agent start
  another turn while its tile still lingers (queued tasks, a moderator handing the same member back-to-back turns, a
  routine's next message, Continue), the new turn takes over that tile in place: it brightens again and its cost and
  elapsed time start over. So a lively room never piles tiles up at the end. (My call, from the "grid that jumps"
  anti-goal.)
- A tile shows: the agent (its avatar shape and color, as elsewhere in the app), the chat's title, the latest line,
  the current tool, the turn's state, how long the turn has run, and the turn's cost so far.
- Waiting tiles pulse: a permission, browser or vault card (`approval`) and a question or plan card (`asked`), with a
  label saying which.
- **Finished tiles linger dimmed** for about 30 seconds, then fade out. (The user's choice: calmer to watch and better
  on video than tiles vanishing at once.) The label says how the turn ended, with its final cost: "Done · $0.42",
  "Stopped", "Error", "Paused", "Paused at spend cap", "Usage limit · resumes 3:40 PM", or "Waiting for Continue" (a
  room at its hop cap). A tile exists only while its turn runs (`inFlight`, or the member is in `group.active`);
  paused, limit-waiting and hop-cap rooms are ended turns, so they linger and fade like any other, never pulse and are
  not counted as waiting. A running turn whose pause was asked but has not landed reads "Pausing…". (My call: the card
  says "every running agent", and a paused one is not running.)
- A header: how many running, how many waiting, the total cost of the tiles shown, and buttons for Pop out, Full screen
  and Close.
- Its own address, `/mission`, opened from a Rail button and a command palette entry.
- **Pop out**: in the desktop app, its own window that remembers its size and place (for the second monitor); in a
  browser, a new browser window. Both load `/mission/popout` (see Pop-out mode).
- A click on a tile opens that chat.

## Non-goals

- Answering approvals from the tile. A click opens the chat; the card is answered there.
- Idle agents, history, or a dashboard of past turns. Only running turns and the lingering finished ones.
- A phone layout beyond "it works": on a narrow screen the grid is one column.
- Changes to the island, notifications or the Inbox.

## Anti-goals (fails even if it technically works)

- **A grid that jumps.** Tiles keep their place: ordered by when their turn started, new ones added at the end, a
  leaving one fades before the grid closes the gap. Text updates must not resize tiles (fixed tile height, clamped lines).
- **Slowing the main app.** Items for running chats are loaded only while Mission Control is open.
- **A cost counter that double counts, or drops noticeably.** A moment of undercount while an exact figure replaces an
  estimate is acceptable; counting both is not.
- **Showing anything the chat would not.** Tool lines use the same `toolLabel` (hidden characters escaped) as the chat;
  the latest line is plain text, never rendered markdown or HTML.

## Constraints (how it works today)

- Every tab already receives every chat's pushes (`chats:push`: `meta`, `items`, text `delta`s, `approvals` counts). An
  `items` push only lands for a chat whose items were loaded once (`ensureItems` / `loadedChats` in `App.tsx`); the
  Inbox's ask cards load chats on request the same way (`loadAsked`).
- `state/groupChat.ts` already has `liveTurns` (a room's running turns, each with its items and `LiveState`
  `working | approval | asked`) and `liveState`'s rules; `state/toolLabel.ts` has `toolLabel`.
- Exact cost arrives only with a run's `result` (`onRunCost`, after `minusBaseline`). A mid-turn estimate exists only on
  the server: ChatService's `spend` events, handed to `SpendCaps.liveSpend` per CLI attempt (`<chatId>:<n>`), dropped by
  `spend.ended(attempt)`. Room member turns go through `ChatService.agentTurn`, so they report it too; Codex turns are
  priced (`codexEvents`); ACP and remote (AG-UI) agents are not priced.
- The desktop shell denies every `window.open`, same origin included (`lockToOrigin` in `zumi-bot-desktop/src/main/window.ts`).
  The island already asks the main window to open a chat (`island:openMain` → `showMain('bring')` + `desktop:islandOpen`).
- Frontend tests cover only pure modules in `src/state/` and `src/net/`: tile logic goes in a pure module.
- A new API method touches `ZumiBotApi` (`shared/src/types.ts`), `rpc/handlers.ts` and `frontend/src/net/api.ts`.
- Docs: a new area gets `docs/architecture/mission-control.md`, an index line in `CLAUDE.md`, and a user docs page in
  `zumi-bot-docs`.

## Approaches

1. **Tiles built in the browser from the pushes it already gets, plus one server push for live cost.** (Picked.)
   Reuses `liveTurns` / `liveState` / `toolLabel`, so tiles always agree with the chat view. Costs one items load per
   running chat while the page is open.
2. **Server builds a compact summary per turn and pushes it.** Lighter page, but a second copy of the
   working / waiting / current-tool rules on the server that would drift from the chat view, and it saves little since
   items are broadcast anyway.
3. **Cost only at turn end, no new push.** Counter sits at $0 then jumps once: loses the "live" the card asks for. Dropped.

The user asked for my recommendation and took approach 1.

## Design

### Server: each turn's cost

- A small in-memory service (suggested `core/usage/turnCosts.ts`, wired in `app.ts`) keeps, per chat and agent (the
  room member; a single chat's own agent), the cost of its **current or last** turn:
  `{ chatId, agent, usd, startedAt, endedAt? }`.
- A turn's entry resets when the turn starts (single chat turns and room member turns both start in ChatService) and
  stays after it ends, until the next turn of that chat and agent starts or the chat is removed. A restart forgets it.
- `usd` = the exact costs of the turn's finished attempts + the live estimates of its open attempts. It is fed from
  ChatService next to the spend caps: each `spend` growth adds to its attempt's estimate; an attempt's exact cost
  (the same figure `onRunCost` reports, after `minusBaseline` / `costSince`) replaces that attempt's estimate. An
  attempt that ends with no exact cost keeps its estimate. How ChatService hands these over is the builder's call;
  the rule is no double counting.
- API:
  - `chats.turnCosts(): Promise<TurnCost[]>`: every held entry, for a page load or a reconnect.
  - Event `chats:turnCost` with one `TurnCost`, `chats.onTurnCost(cb)` on the client. Throttled per turn (at most
    about 2 a second, latest value wins); the turn's end always sends its final value.
- `TurnCost` lives in `shared/src` (suggested `shared/src/missionControl.ts`).

### Frontend: tiles

- Pure module `frontend/src/state/missionControl.ts`, unit tested:
  - `missionTiles(...)`: from `chats`, the loaded chat views (items, `streaming`, `streamingBy`), the approval counts,
    the turn costs and `now`, the running tiles in start order. A single chat runs while `inFlight` and has no `group`;
    its turn's items are those after its last user message (builder's call if a cleaner marker exists). A room's tiles
    come from `liveTurns`. State per tile: `working | approval | asked`, plus `compacting` and `pausing` (a pause asked,
    not landed) where the chat meta says so.
  - Latest line: the turn's streamed text (a room member's `streamingBy[agent]`), else its newest assistant text, else
    "Thinking…" while a thinking item is newest, else "Working…". Last line or two, whitespace collapsed,
    `visibleText`-escaped, plain text.
  - Current tool: the newest tool item of the turn still running (`toolLabel` title, detail beneath in small type); if
    none runs, the last one used, dimmed; none yet, nothing.
  - Lingering: a tile whose turn ended is kept for `LINGER_MS` (30 000) as ended (its last line and tool frozen, the
    end label from Goals, its final cost), then dropped; a new turn of the same chat and agent takes it over in place.
    A pure step function taking the previous tiles, the new running set and `now` does this, so it is testable. How the
    end label is read (the turn's last items, `meta.pause` / `pauseCap`, `meta.resume`, `pausedAtEnd`) is the
    builder's call.
  - Cost text: `—` until the turn has a priced request (`usd > 0`), then dollars (reuse `formatUsd`); header total sums
    the tiles shown.
- While Mission Control is open, every running chat's items are loaded once (as `loadAsked` does), including chats that
  start running while it is open. Closing it loads nothing new.
- Component `components/MissionControl.tsx`, styles in `styles/mission.css`, following the app's tokens, accent and
  light/dark themes. A responsive grid (around `minmax(320px, 1fr)`) of fixed-height tiles, readable from across a desk.
  The pulse is a CSS animation; under `prefers-reduced-motion` it is a static highlight. Done tiles dim, then fade.
  Empty state: a calm "No agents running" screen. Visual detail beyond this is the builder's call.
- A ticking clock re-renders elapsed time once a second only while the page is open.

### Frontend: routing and entry points

- `/mission` and `/mission/popout` join `shared/src/appPaths.ts` and `state/route.ts`. At `/mission` the main app shows
  Mission Control alone, filling the window (no rail, sidebar or side panel), and everything else (notifications,
  presence) carries on as on any other view. `/mission/popout` is the pop-out's page mode (below).
- Rail button (`rail-mission`) and a command palette entry "Mission Control" open `/mission` in the same window. Close
  (and Esc when not full screen) goes back to where the user was (history back, else `/`).
- Full screen: the Fullscreen API on the page; Esc leaves it.
- Click on a tile:
  - In the main window: opens the chat (`openChat`, address follows).
  - In a popped-out window: the **main** window opens the chat and comes forward; the pop-out stays. Desktop: through
    the shell (below). Browser: `window.opener` (same origin, still open) is told to open it and asked to focus.
    Browsers often refuse to focus another tab from a popup, so the pop-out also shows a short toast, "Opened in your
    ZumiBot tab", and the click never looks like it did nothing. With no opener, the chat opens in the pop-out itself.

### Pop-out mode

- The pop-out loads its own address, `/mission/popout` (desktop and browser alike), and the app runs there as a
  **page mode**, the way the island page does (`islandBridge` in `App.tsx`): Mission Control only; notifications
  presence-only (`useNotifications`' `presenceOnly`), never the notification device; none of the hooks the island
  skips (workflows, board, Inbox messages, git status, process counts, update host); no history walking. Close closes
  the window (`window.close()`; a tab the script did not open falls back to `/mission`).
- **Requirement: the pop-out must never take desktop notifications from the main window.** The server sends a desktop
  notification only to the newest socket that reported presence with the device id (`notifyService.deliverTo`,
  `presence.connsOf`), and every window of one origin shares the device id from `localStorage`. The builder checks how
  the island window avoids this today (or whether it does), and makes the pop-out safe the same way, with a test. If
  the island turns out to have the same hole, fix both.

### Desktop shell: the pop-out window

- `DesktopBridge` gains two optional methods (older shells lack them, as with `sync?`): `openMission?()` and
  `missionOpenChat?(chatId)`. Without `openMission`, Pop out falls back to opening `/mission` in place.
- Shell side (suggested `zumi-bot-desktop/src/main/mission.ts`): one Mission Control window, created or focused on
  `openMission`; a normal framed window titled "ZumiBot Mission Control", loading `<origin>/mission/popout` with `lockToOrigin`,
  its own saved bounds (`mission-window.json` in userData, via `windowState.ts`), F11 / HTML full screen allowed. Closing
  it just closes it (it is not the main window: no close flow, no hide to tray). It closes on a server switch and on quit.
- `missionOpenChat(chatId)` → `showMain('bring')` and the main window is told to open the chat (the island's
  `desktop:islandOpen` path, or one like it). Only the main window acts on it; the mission window's own copy of the app
  must not.
- Ids from the page are checked in the main process like the island's are.

## Testing

- Unit: `state/missionControl.ts` (tiles from single chats and rooms, states, latest line, current tool, lingering and
  order), the turn cost service (reset, live growth, exact replaces estimate, no double count, throttle), route parsing,
  the new handler's argument checks.
- Desktop: the pop-out's pure parts (bounds, id checks) unit tested like the island's.
- End to end: the builder decides whether an `e2e` case (fake claude, one chat running, tile shows, approval pulses,
  click opens) fits in this change.

## Left to the builder

- Exact visuals (tile layout, typography, colors within the app's tokens, animation timings other than the 30 s linger).
- How ChatService hands live and exact cost to the turn cost service.
- File names marked "suggested".
- Whether the Rail button shows a running count.
- The e2e case above.
