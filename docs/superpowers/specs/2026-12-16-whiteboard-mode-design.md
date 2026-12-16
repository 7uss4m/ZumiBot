# Whiteboard mode

## Intent

There's a shared canvas inside each chat. The user sketches boxes, arrows and text there. The agent reads the sketch as a diagram (architecture, UI wireframe or flow) and can draw back on the same board. A `ui` box (a screen) can become a Mini-App in one click. The goal is a wow feature that's still useful: explaining an architecture or a screen by drawing it should beat typing it out.

## Goals

- A per-chat board in the right side panel: **Open Whiteboard**.
- Shapes: box, ellipse, diamond, note, text and ui (a screen frame). Arrows connect shapes and can carry labels.
- **Send to agent**: one click sends the board, plus an optional note, as a normal chat message.
- The agent draws back with a fenced ```` ```whiteboard ```` JSON block in its reply. The reply shows a card with a small preview and **Apply to board**, which merges by id.
- Picking a `ui` shape shows **Make Mini-App**, which sends a prompt asking the agent to `miniapps_create` that screen.
- The board is saved per chat on the server and survives reloads. All tabs stay in sync.

## Non-goals

- Freehand pen strokes, images on the board, live multi-user cursors.
- A new MCP tool for drawing. The fence is enough and works on every engine.
- Sending a screenshot of the board. The agent reads structure, not pixels.

## Anti-goals

- The agent must never change the board without a user click (no silent writes).
- Nothing from a ```` ```whiteboard ```` block runs as code. It's JSON, parsed key by key.

## Approach

The canvas uses React Flow (`@xyflow/react`, already a dependency and used by `WorkflowCanvas.tsx`). Custom node types cover the shape kinds; edges are the arrows. Alternatives considered: tldraw or Excalidraw (a new heavy dependency, licence questions, and their data model would have to be mapped anyway) and a hand-made SVG canvas (more code for drag, resize and zoom, all of which React Flow already gives us). React Flow wins because the repo already uses it and knows its quirks (see `docs/architecture/workflow-canvas.md`).

## Model: `zumi-bot-server/shared/src/whiteboard.ts`, already written

Use it and extend it if needed; don't duplicate it. It holds `Board`, `Shape`, `Arrow`, limits (`WB_*`), `parseBoard`, `parseBoardBlock`, `layoutMissing`, `shapesInside`, `boardPrompt` (the outline plus JSON the agent reads, wrapped in `<whiteboard>`), `miniAppPrompt`, `mergeBoards` and `WHITEBOARD_SYSTEM` (the system prompt line). Write `shared/tests/whiteboard.test.ts` covering all of these: bad input drops, aliases (`rect` → box), caps, arrows to missing shapes, merge by id, the outline text, and screens with nested shapes.

## Backend

- `core/whiteboard/whiteboardStore.ts`: one JSON file per chat at `<dataDir>/whiteboards/<chatId>.json`, written with `writeFileAtomic` (mode 0o600). Use one queue per store, like `RatingStore`. A chat id that isn't a safe file name is refused. A corrupt file is moved aside to `.corrupt-<ms>` and an empty board is returned. Methods: `get(chatId)`, `save(chatId, board)` (re-parsed with `parseBoard`, over `WB_JSON_MAX` refused), `apply(chatId, board, by)` (`mergeBoards`), `remove(chatId)`.
- `wiring/whiteboard.ts` + one call in `app.ts`, following `wiring/ratings.ts`. It broadcasts `whiteboard:changed` with `{chatId}` only.
- `rpc/handlers/whiteboardHandlers.ts`: `whiteboard:get(chatId)`, `whiteboard:save(chatId, board)`, `whiteboard:apply(chatId, board, by)`. Check args with `rpc/args.ts`, and refuse an unknown chat. Register it in `rpc/handlers.ts` and add `deps.ts` types.
- Add a `whiteboard` area to `ZumiBotApi` in `shared/src/types.ts`, with `onChanged(cb)`, and implement it in `frontend/src/net/api.ts`.
- A deleted chat removes its board: hook `chatRemoved` in `app.ts`, caught and logged by chat id only.
- `WHITEBOARD_SYSTEM` is appended next to `MINIAPP_SYSTEM` in `chatService.ts` (non-remote turns only, the same condition).
- Add `whiteboards/` to backup scope (`core/backup/backupScope.ts`) and to `docs/architecture/data.md`.
- Tests in `backend/tests/core/whiteboardStore.test.ts` and a handler test, following the existing ones.

## Frontend

- `state/sidePanel.ts`: add `'whiteboard'` to `SideView` and `chatViews`. `SidePanelMenu.tsx` gets an **Open Whiteboard** row (`side-open-whiteboard`, shape count beside it). `App.tsx` renders `WhiteboardPanel` for `shownSideView === 'whiteboard'`, like `BranchMapPanel`.
- `components/WhiteboardPanel.tsx` + `components/WhiteboardCanvas.tsx` (lazy-loaded so React Flow stays out of the main chunk if it isn't already there). It has the panel head (Back, title, ✕) and a toolbar: Select, Box, Ellipse, Diamond, Note, Text, UI screen, a colour swatch, Delete, Undo and Redo, Fit, Clear (with confirm). At the bottom are a note field and **Send to agent** (disabled while the board is empty or a reply runs). Arrows: drag from a node handle to another node, like the workflow canvas. Double-click a shape or arrow to edit its label inline. Resize with `NodeResizer` while picked. Snap to a 10 px grid.
- Pure logic goes in `state/whiteboard.ts` (node-tested in `frontend/tests/state/whiteboard.test.ts`): conversion between the board and React Flow nodes and edges, adding a shape at the view centre with a unique id, delete (which also removes connected arrows), the undo stack (max 100), the save debounce decision, and whether Send or Make Mini-App is enabled. Components stay thin.
- Saving: debounce 600 ms after an edit and call `whiteboard:save`. On `whiteboard:changed` from another tab, reload unless a local edit is pending.
- **Send to agent** sends `boardPrompt(board, note)` through the same send path the composer uses (`sendMessage(chatId, text, emptyDraftFiles, …)`, as `onExplain` in `FilesPanel` does).
- **Make Mini-App** appears when exactly one `ui` shape is picked and sends `miniAppPrompt(board, id)` the same way.
- `Markdown.tsx` `PreBlock`: a fence tagged `whiteboard` in a finished, non-foreign, non-read-only reply (reuse the Mini-App gating idea) becomes `WhiteboardBlockCard`: a static SVG mini preview of the shapes and arrows (no React Flow), the shape count, **Apply to board** (calls `whiteboard:apply` with the agent's name as `by`, then opens the Whiteboard view) and **Show JSON**. A parse error shows the code block plus the error line. Foreign or read-only content shows the plain code block.
- Styles: `styles/whiteboard.css`, imported where other panel CSS is imported. Add `--wb-1`..`--wb-6` in light and dark. Each shape kind has a distinct look: the diamond via clip-path or SVG, the note as a sticky colour, text with no border, and a ui frame with a title bar strip.
- A phone gets the same panel as a sheet: pan and zoom by touch, and a long press opens label editing.

## Docs

- New `docs/architecture/whiteboard.md`, plus an index line in `CLAUDE.md` under "Docs by area" (keep CLAUDE.md under 16 KB).
- A user docs page in `zumi-bot-docs` (see `docs/architecture/user-docs.md`).

## Done means

`npm run typecheck`, `npm run lint` and `npm test` all pass from the repo root. No commits.

## Calls made without the user (check these)

- Fence-based drawing instead of an MCP tool.
- Structure, not screenshots.
- Side panel placement, not a full-screen mode.
- Apply needs a click.
