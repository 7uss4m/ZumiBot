# Mission Control as an office floor

Builds on `2026-11-29-mission-control-design.md` (the grid version, already built). Only the drawing and "where is each
agent" change; the data path (turn costs, tile states, linger, pop-out, notification fix) stays.

## Intent

The user wants Mission Control to feel like a small company: every agent has its own office, a room chat is a meeting
room, and when one agent asks another, it gets up and walks to the other agent's office. It is for a second monitor and
promo videos, so it should look warm, alive and readable from a distance, with the agents as the most visible thing.

## Decisions the user made

- **Look:** the "Cozy studio" style (warm wood floor, rugs, plants, desk lamps), furnished: each office has a window, a
  desk with a monitor, a door in the bottom wall that swings open, a nameplate. The approved mockup is
  `docs/superpowers/specs/2026-11-29-mission-control-office-mockup.html` (a brainstorm fragment: open it in a browser
  for the art, scale and animation; its icons use one shape and outline colours that option B below replaces).
- **Size:** compact offices, five to a row; the agent is the biggest thing in each. Offices keep their size; more agents
  add rows.
- **Every agent has an office**, working or not.
- **Asleep** (not doing anything): eyes closed, a "z z Z" drifting up, the office dimmed, monitor off.
- **Working:** eyes open, the head bobs and tilts and the eyes look around, exactly as the app's working icon does today.
- **Asking:** the asking agent walks out of its door, along the corridor, into the other agent's office, and back when
  answered.
- **Meeting rooms:** members of a running room sit at the room's table and stay awake (working state) even when it is
  not their turn.
- **Agent icon colours (option B):** the body is a pale tint of the agent's colour and the eyes are the agent's full
  colour (open eyes when awake, closed-eye arcs in that colour when asleep). No white outline around the icon.
  - **Changed after review:** after trying a pale body with full-colour eyes (faint on the cream floor, even with a
    darker floor) and darker-shade eyes (no longer the agent's colour), the user asked for solid agents: the body is
    the agent's colour and the eyes a light tint of it (`officeColors`, 20% colour on `--office-eye-light`), on the
    original cream floor. `tests/officeContrast.test.ts` holds eyes vs body and body vs both floors to ≥ 1.3:1.

## Goals

- One office per agent in `agents` (the same list and order the sidebar uses), including Zumi Bot and Codex agents.
- One meeting room per room chat with a running turn; it lingers `LINGER_MS` (30 s) dimmed after the room goes quiet,
  then goes.
- Each agent appears in exactly one place, first match wins:
  1. **Visiting:** a chat whose `asked.by` is this agent is running → it stands in the asked agent's office with a
     speech bubble; its own office reads "Visiting <name>".
  2. **In a meeting:** a room it is a member of is running → it sits at that room's table, awake; its office reads
     "In the meeting".
  3. **Working:** one of its own single chats is running → at its desk, awake, lamp on, monitor scrolling.
  4. **Asleep:** otherwise.
- What an office shows while working: the nameplate (name, then the current tool, `toolLabel` title), a speech bubble
  with the latest line (plain text, one line, clamped), this turn's cost tag, and the state pulse.
- Waiting on the user (approval or question card): the office (or meeting room) frame pulses, with a "Needs approval" /
  "Has a question" badge, as tiles do now.
- Moving between places animates: out of the door, along the corridor, in at the other door; doors swing as the agent
  passes. With `prefers-reduced-motion`, the agent appears in the new place (no walk, no bob, Zzz static).
- Click an office → opens the chat that agent is working in (the newest running one), else its most recent chat; with
  no chat at all, nothing (or the new-chat screen for it — builder's call). Click a meeting room → opens that room.
  Clicks in the pop-out still go to the main window.
- Header unchanged: running and waiting counts, total cost of the turns shown, Pop out, Full screen, Close.
- Dark theme: an evening version of the same office (darker wood and walls, brighter lamps and monitors), from the
  app's tokens.

## Non-goals

- Dragging offices, naming rooms on the floor, decorations per agent, sound.
- Showing history; the floor is "now" plus the 30 s linger.
- A phone-optimised layout (it must stay usable: offices wrap to fewer per row).

## Anti-goals

- **Agents hard to see.** The icon must be the most visible thing in an office; furniture stays small and muted.
- **A floor that jumps.** Office positions never change while the page is open except when agents are added or
  removed; meeting rooms are added after the offices and keep their place while they exist.
- **Walking that lies.** An agent is never drawn in two places; mid-walk it is in neither office's seat.
- **Slowing the app.** Same rule as today: items load only for running chats while the page is open; animations are CSS
  (transform/opacity), not per-frame JS.

## Constraints

- Today's pure module `frontend/src/state/missionControl.ts` (`runningTiles`, `stepTiles`, `endLabel`, `costText`,
  `waitingCount`, `totalUsd`) and `MissionControl.tsx`, `mission.css` are what change; `useTurnCosts`, `TurnCosts`, the
  routes, pop-out mode and desktop window stay.
- The ask relation is already in chat meta: `ChatMeta.asked = { by, from, fromTitle, chain }` on the chat the asked
  agent answers in. A room's members are `group.members`; its working members `group.active`.
- Agent colour and shape come from `AgentSummary.color` / `icon` via `state/bot.ts` (`agentColor`, `shapeOf`) and
  `botShapes.ts`; `BotIcon.tsx` already draws the working bob, tilt and eye motion (and handles reduced motion).
- Frontend tests cover pure modules only, so placement and movement logic must be pure and tested.
- Docs: update `docs/architecture/mission-control.md` and the user page
  `zumi-bot-docs/src/content/docs/chatting/mission-control.mdx`.

## Approaches

1. **DOM floor (picked).** Offices and rooms are absolutely positioned boxes laid out by a pure layout function; agents
   are separate absolutely positioned elements placed by a pure "where is each agent" function; walking is a CSS
   transition through corridor waypoints computed from the layout. Reuses `BotIcon`, CSS tokens and themes; text stays
   real text (readable, accessible); cheap to test.
2. **SVG scene.** One SVG for the whole floor. Crisp scaling, but text wrapping, focus and click targets are harder, and
   it duplicates styling the app already has in CSS.
3. **Canvas.** Smoothest for many sprites, but no real text, no accessibility, no CSS themes, everything redrawn by
   hand. Overkill for tens of agents.

The user handed the how to me; approach 1 is my call.

## Design

### Pure modules (frontend `state/`)

- **Layout** (`officeLayout`): from the agent list and the meeting rooms shown, returns office rects (five per row at a
  width the page passes; fewer when narrower), the corridor y per row, door points, desk seat points, visitor points,
  and meeting room rects with seat points. Stable for the same inputs.
- **Placement** (`agentPlaces`): from chats, approvals, turn costs and the tile data `runningTiles` already computes,
  returns for each agent `{ place: office | visit(target) | meeting(roomChatId), state: asleep | working | approval |
  asked, line, tool, usd }` using the first-match rule above, plus the meeting rooms to show (with linger, reusing
  `stepTiles`' linger idea).
- **Path** (`walkPath`): from an agent's previous and next point and the layout, the waypoints (seat → own door →
  corridor → target door → target point). The component animates through them.

### Component

- `MissionControl.tsx` draws the floor: offices (window, desk + monitor, door leaf, nameplate, cost tag, badge,
  speech bubble), corridor runners between rows, meeting rooms (table, whiteboard, wall screen with room name / members /
  speaker, cost), and one agent layer above them.
- Agent sprite: a variant of `BotIcon` (e.g. `look="office"`) that fills the body with a pale tint of the agent colour
  (`color-mix` with the surface) and draws the eyes as a filled shape in the full colour; working keeps today's bob,
  tilt and eye motion; asleep draws closed-eye arcs in the full colour, a slow breathe and the Zzz.
- Walking: when an agent's place changes, the sprite steps through the `walkPath` waypoints with CSS transitions (a few
  hundred ms per segment, a walking wobble while moving); the doors on its path swing while it passes.

### Styling

- `mission.css` replaced by the office styles; light theme = the warm daytime office from the mockup, dark theme = the
  evening version. Uses the app's agent colour tokens (`--agent-*`), never hard-coded per-agent colours.

## Testing

- Unit: layout (rows, wrap, stable positions, rooms after offices), placement (each first-match rule, an agent in a
  running room and also asked, asleep default, linger of rooms, Zumi Bot and agents with no colour), walk path
  (waypoints through doors and corridor, same-office no-op), the office click target choice.
- Browser check by the controller with the fake claude: asleep/working/approval states, an A→B ask walking there and
  back, a room running, light and dark, reduced motion.

## Calls made after the builder check (mine, from the user's earlier choices)

- **A turn ending.** The office stays awake but dimmed for `LINGER_MS` (30 s) with the end label and final cost
  (`endLabel`, `withFinalCost` as today: "Done · $0.42", "Stopped", "Error", "Paused", "Usage limit · resumes …"), then
  the agent falls asleep. A new turn wakes it at once. Same rule the user chose for tiles. A visitor walks home as soon
  as the asked chat stops running (no linger for visits).
- **An agent with several running chats.** The office shows the most urgent one (waiting on the user first, then the
  newest running): its line, tool and state; the cost tag sums all its running turns; the badge pulses if any of them
  waits; a small "+N chats" chip says how many more. Click opens the shown one. The header total still adds every turn.
- **The visitor's bubble** reads "Asking <host>…" (no item loading needed). The host office keeps showing the host's own
  line, tool and cost. The visitor's own office reads "Visiting <host>".
- **Crowding.** An office has two visitor spots; more visitors show as a "+N" chip at its door. A chain (A visits B
  while B visits C) is drawn as is: A stands in B's office while B is away. A meeting table seats up to 8 (the room
  widens with members up to that); more show as "+N".
- **An agent in two running rooms** sits in the room where it is in `group.active`; else the room whose turn started
  first.
- **Moving.** If the destination changes mid-walk, the agent turns from where it is (the component tracks the sprite's
  current point). On first load and after a reconnect, agents appear in place with no walk.
- **Fitting the screen.** The header stays fixed; the floor scales down to fit the window (it is for a second monitor),
  to a minimum scale where office text stays readable; past that the floor scrolls. Meeting rooms come after the
  offices, as in the mockup.
- **Agents.** Offices for every entry in `agents` (`AgentSummary.builtIn` marks Zumi Bot, drawn with its own shape and
  `--bot-zumi` colour as `BotIcon` does). An agent with no colour uses `--bot-fg` for the eyes and its tint for the
  body. A running chat whose agent is not in the list (deleted or renamed) gets a temporary office at the end, labelled
  with the chat's agent name, while it runs.
- **Sizes from the mockup:** office 160 × 150 px with a 6 px wall, corridor carpet 24 px, icon 62 px, pale body =
  `color-mix(in srgb, <agent colour> 28%, <office floor>)`.

## Left to the builder

- Exact furniture art and sizes (keep the mockup's spirit), timings other than the 30 s linger, how many rows fit
  before the page scrolls, the empty-chat click behaviour, and the component split.
