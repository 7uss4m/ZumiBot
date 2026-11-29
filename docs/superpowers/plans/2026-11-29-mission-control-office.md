# Mission Control Office Floor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redraw Mission Control as a company floor: an office per agent (asleep or working), meeting rooms for running rooms, agents walking to the office of the agent they ask.

**Architecture:** Three new pure modules in `frontend/src/state/` (layout, placement, walk path) feed a rewritten `MissionControl.tsx`; agents are one absolutely positioned layer over a DOM floor; walking is CSS transitions through waypoints. The data path (turn costs, `runningTiles`/`stepTiles`, pop-out, notifications) is unchanged, and `MissionControl`'s props stay the same, so `App.tsx` is not touched.

**Tech Stack:** TypeScript, React 19, CSS (tokens, `color-mix`, `light-dark`), vitest (node env).

**Spec:** `docs/superpowers/specs/2026-11-29-mission-control-office-design.md` (read it, including "Calls made after the builder check"), mockup `docs/superpowers/specs/2026-11-29-mission-control-office-mockup.html` (open in a browser for the art).

## Global Constraints

- Never commit, stash or reset (user rule). Leave all changes in the working tree.
- `LINGER_MS = 30_000` (reuse from `state/missionControl.ts`). Office 160 × 150 px, wall 6 px, corridor carpet 24 px, icon 62 px, five offices per row at full width.
- Pale body: `color-mix(in srgb, <agent colour> 28%, <office floor colour>)`; eyes (open, or closed arcs when asleep) in the full agent colour; no outline around icons. Zumi Bot: its own shape and `--bot-zumi`; no colour: `--bot-fg`.
- Exact copy: "Asleep", "Visiting <name>", "In the meeting", "Asking <name>…", "Needs approval", "Has a question", "+N chats", "+N" (overflow chip). End labels via existing `endLabel`.
- Reduced motion (`prefers-reduced-motion: reduce`): no walking (jump), no bob, no breathe, Zzz static.
- Plain text only for agent-written text (`visibleText`, as `runningTiles` already does).
- Frontend tests live flat in `zumi-bot-server/frontend/tests/`. No DOM/component tests exist; keep logic pure.
- Keep `MissionControl`'s `Props` exactly as today.

## Review Focus

1. **Agent in two places:** visiting + meeting + own chat at once must resolve to exactly one place (first-match rule). Test in Task 2.
2. **Agents list changes while open** (agent added/deleted): existing offices keep their positions; a deleted agent's running chat gets a temporary office at the end. Tests in Tasks 1 and 2.
3. **Many agents / small window:** scale-to-fit never goes below the minimum scale; past it the floor scrolls; header stays fixed. Test the scale function in Task 1.
4. **Visitor arriving at a crowded office (3+ visitors) and a room with 9+ members:** "+N" chips, never overlapping sprites. Tests in Tasks 1–2.
5. **Destination change mid-walk:** path starts from the sprite's current point, not its old seat. Test in Task 3.

---

### Task 1: Office layout (pure)

**Files:**
- Create: `zumi-bot-server/frontend/src/state/officeLayout.ts`
- Test: `zumi-bot-server/frontend/tests/officeLayout.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const OFFICE_W = 160, OFFICE_H = 150, GAP = 20, CORRIDOR = 44, PER_ROW_MAX = 5, MIN_SCALE = 0.6
  export interface Point { x: number; y: number }
  export interface OfficeRect { key: string; agent: string; x: number; y: number; w: number; h: number; seat: Point; door: Point; visit: [Point, Point] }
  export interface RoomRect { chatId: string; x: number; y: number; w: number; h: number; door: Point; seats: Point[] }   // seats.length ≤ 8
  export interface FloorLayout { offices: OfficeRect[]; rooms: RoomRect[]; corridors: { y: number }[]; width: number; height: number }
  export function officeLayout(o: { agents: readonly string[]; rooms: readonly { chatId: string; members: number }[]; width: number }): FloorLayout
  export function fitScale(floor: { width: number; height: number }, box: { width: number; height: number }): number // min(1, box/floor), never below MIN_SCALE
  ```
  Rules: offices in the given agent order, `min(PER_ROW_MAX, fit)` per row for `width`; a corridor below each office row (y = row bottom); rooms after the last office row, each `w` growing with `min(members, 8)` seats, wrapping to new rows; points in floor coordinates.

- [ ] **Step 1:** Tests: `five per row at 920`; `three per row at 560`; `same agents → same rects` (stable); `adding an agent at the end keeps earlier rects`; `room seats capped at 8`; `rooms come after offices`; `door is bottom-centre of an office, top-centre of a room`; `fitScale: 1 when it fits, ratio when not, MIN_SCALE floor`.
- [ ] **Step 2:** `npx vitest run zumi-bot-server/frontend/tests/officeLayout.test.ts` — FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command — PASS.
- [ ] **Step 5:** Leave uncommitted.

### Task 2: Agent placement (pure)

**Files:**
- Create: `zumi-bot-server/frontend/src/state/officePlaces.ts`
- Test: `zumi-bot-server/frontend/tests/officePlaces.test.ts`

**Interfaces:**
- Consumes: `MissionTile`, `LINGER_MS`, `endLabel` (state/missionControl.ts); `ChatMeta`, `AgentSummary`, `isGroup` (shared types).
- Produces:
  ```ts
  export type Place = { kind: 'office' } | { kind: 'visit'; host: string } | { kind: 'meeting'; chatId: string }
  export type Mood = 'asleep' | 'working' | 'approval' | 'asked' | 'ended'
  export interface AgentSpot { agent: string; place: Place; mood: Mood; tile: MissionTile | null; more: number; usd: number; openChatId: string | null; temp: boolean }
  export interface OfficeRoom { chatId: string; title: string; members: string[]; tile: MissionTile | null; ended: boolean }
  export function officePlaces(o: { agents: readonly AgentSummary[]; chats: readonly ChatMeta[]; tiles: readonly MissionTile[]; now: number }): { spots: AgentSpot[]; rooms: OfficeRoom[] }
  ```
  `tiles` is `stepTiles`' output (running + lingering). Rules (first match): visit (a running chat with `asked.by === agent` → host = that chat's agent) → meeting (a running room listing the agent in `group.members`; prefer the room where it is in `group.active`, else earliest `startedAt`) → own office with its tiles (urgent first: approval/asked, then newest `startedAt`; `more` = other running tiles; `usd` = sum of running tiles' usd; `mood` from the shown tile; a lingering ended tile → `'ended'`) → `'asleep'`. `openChatId` = shown tile's chat, else the agent's most recently updated chat, else null. An agent named by a running chat but missing from `agents` → a spot with `temp: true` at the end. Rooms: running rooms plus rooms with a lingering tile (`ended: true`), in first-seen order.

- [ ] **Step 1:** Tests: `asleep by default`; `working from own running chat`; `visit beats meeting beats own chat`; `two rooms: active one wins`; `several chats: approval shown first, more = 2, usd summed`; `ended tile → mood ended within LINGER_MS`; `deleted agent gets temp spot`; `Zumi Bot (builtIn) gets an office`; `room lingers as ended after its turn`; `openChatId falls back to latest chat`.
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run — PASS.
- [ ] **Step 5:** Leave uncommitted.

### Task 3: Walk path (pure)

**Files:**
- Create: `zumi-bot-server/frontend/src/state/officeWalk.ts`
- Test: `zumi-bot-server/frontend/tests/officeWalk.test.ts`

**Interfaces:**
- Consumes: `FloorLayout`, `Point` (Task 1); `Place` (Task 2).
- Produces:
  ```ts
  export const STEP_MS = 450
  export function spotPoint(layout: FloorLayout, agent: string, place: Place, index: number): Point   // seat, visit spot [index], or room seat [index]
  export function walkPath(layout: FloorLayout, from: Point, fromDoor: Point | null, to: Point, toDoor: Point | null): Point[]
  ```
  `walkPath`: `[fromDoor, corridor point under fromDoor, corridor point under toDoor, toDoor, to]` (corridor y = nearest corridor between them; skip doors that are null, e.g. already in the corridor mid-walk); same office → `[to]`.

- [ ] **Step 1:** Tests: `office to office through both doors and the corridor`; `same place → single point`; `mid-walk (fromDoor null) starts in the corridor`; `office to meeting room enters by the room's top door`; `visit index 2+ → overflow uses index 1 point` (chip handled by component).
- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement. **Step 4:** Run — PASS. **Step 5:** Leave uncommitted.

### Task 4: Office bot look

**Files:**
- Modify: `zumi-bot-server/frontend/src/components/BotIcon.tsx` (new optional props `look?: 'office'`, `asleep?: boolean`)
- Modify: `zumi-bot-server/frontend/src/state/bot.ts` (pure `officeColors(color: string | null, builtIn: boolean): { eyes: string; body: string }` returning CSS expressions)
- Test: `zumi-bot-server/frontend/tests/bot.test.ts` (existing file; add cases)

**Interfaces:**
- Produces: `<BotIcon look="office" asleep={bool} working={bool} …/>` — body path filled with `body`, eyes drawn as a filled path (not a hole) in `eyes`; working keeps bob, tilt and `bot-eyes` motion; asleep draws closed-eye arcs (two short `q` curves under the eye centres, stroke `eyes`) and adds class `bot-asleep`. Default look unchanged everywhere else.
- `officeColors`: `eyes` = `agentColor(color)` or `var(--bot-zumi)` (builtIn) or `var(--bot-fg)`; `body` = `color-mix(in srgb, ${eyes} 28%, var(--office-floor))`.

- [ ] **Step 1:** Tests for `officeColors`: coloured agent, no colour, builtIn.
- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement helper and the BotIcon variant (closed-eye arc positions derived from each shape's eye path bounds — compute once per shape in `botShapes.ts`-adjacent pure helper `eyeCentres(shape)` with a test).
- [ ] **Step 4:** Run tests + `npm run typecheck` — PASS. **Step 5:** Leave uncommitted.

### Task 5: The office floor component and styles

**Files:**
- Modify (rewrite body, keep `Props`): `zumi-bot-server/frontend/src/components/MissionControl.tsx`
- Create: `zumi-bot-server/frontend/src/components/OfficeFloor.tsx` (floor, offices, rooms, agent layer)
- Modify (replace grid styles, keep header/toast/page styles): `zumi-bot-server/frontend/src/styles/mission.css`

**Interfaces:**
- Consumes: Tasks 1–4; existing `runningTiles`, `stepTiles`, `costText`, `waitingCount`, `totalUsd`, `endLabel`, `toolLabel` output on tiles.
- Behaviour: header unchanged (counts from tiles, total cost); floor sized by `officeLayout` for the container width (ResizeObserver), scaled by `fitScale`; offices draw window, desk+monitor (on/off), lamp glow when working, door leaf, nameplate (name + tool or status copy), cost tag, badge, "+N chats" chip, speech bubble with the shown tile's line (or "Asking <host>…" for a visitor in that office); dim when asleep; ended → dim + `endLabel`. Rooms: table with up to 8 seated members, whiteboard, wall screen (title, member count, speaker), cost, "+N" chip, linger dim. Agent layer: one sprite per spot, keyed by agent, positioned with `transform: translate()`; when its target changes, it steps through `walkPath` (from its current point) one waypoint per `STEP_MS` with a walking wobble class; doors on the path get an `open` class while passed; first render and reconnect place without walking. Click: office → `onOpen(spot.openChatId)` when not null; room → `onOpen(room.chatId)`; keyboard reachable (buttons). Theme: light = daytime office from the mockup, dark = evening (darker wood/walls, brighter lamps/monitors) via `light-dark()` tokens defined in `mission.css` (`--office-floor`, `--office-wall`, …). Reduced motion per Global Constraints.

- [ ] **Step 1:** Implement; `npm run typecheck`; `npx vitest run --project frontend`; `npm run build:server` — all PASS.
- [ ] **Step 2:** Leave uncommitted; the controller checks it in the browser with the fake claude (asleep/working/approval, an A→B ask walking there and back, a running room, light/dark, reduced motion).

### Task 6: Docs and full check

**Files:**
- Modify: `docs/architecture/mission-control.md` (office floor: modules, placement rule, walking, theme), `zumi-bot-docs/src/content/docs/chatting/mission-control.mdx` (user-facing: offices, sleeping/working, visits, meeting rooms, clicks)
- Keep `CLAUDE.md` under 16384 bytes (only change it if a new file must be indexed; prefer not to).

- [ ] **Step 1:** Write docs from the real code.
- [ ] **Step 2:** `npm test`, `npm run typecheck`, `npm run build:server` — PASS (a single flaky timing test: re-run its file once and report both).
- [ ] **Step 3:** Leave uncommitted.
