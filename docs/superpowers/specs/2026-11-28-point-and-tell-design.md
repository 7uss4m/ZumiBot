# Point-and-tell: pick a UI element, the agent fixes it

In the agent's Browser panel the user turns on **Pick** mode, clicks an element on the live page, and gets a chip in the
message box carrying the element's selector, an HTML snippet, its computed styles and a cropped screenshot. A chip is a
**Target** (the thing to change) or a **Reference** (what it should look like, usually on the v5 design site). After the
turn, ZumiBot shoots every target again and shows a before/after slider in the Changes panel, with a toggle to compare
the after-shot against the reference instead.

Paths below are under `zumi-bot-server/` unless they start with `docs/`.

## Why

The user's daily work is W5 pixel-perfect re-skinning of the Workiom web app: making a screen match the Workiom 5.0
design (`https://workiom.github.io/v5/`). Today they describe an element in words or paste a screenshot, the agent hunts
for it in the code, guesses at the v5 values, and the user checks the result by eye in another window. Point-and-tell
removes the three weak steps: the element is named exactly (selector, HTML, box), the target values are measured, not
guessed (the reference chip's computed styles), and the check is a slider in the same app.

## Goals

- Pick any visible element of the page in the Browser panel with one click; hovering outlines what a click would pick.
- A picked element becomes a chip in the composer; the chip can be switched between Target and Reference, removed, and
  sent with ordinary text.
- The agent receives, per chip: role, page URL, selector, HTML snippet, computed styles, box, and the crop as an image.
- After a turn that carried target chips, ZumiBot takes an after-shot of each target on its own, waiting for the dev
  server's rebuild, and the user can **Re-shoot** at any time.
- The Changes panel shows one card per target per message: a slider, Before ↔ After by default, Reference ↔ After by
  toggle.
- No new way for page content to leak a Vault secret, and no way for the page to forge or steer a pick.

## Non-goals

- Pixel-diff overlays, match scores, or the agent iterating on its own until the after matches the reference.
- Light/dark or LTR/RTL variants of a shot (one shot per target, in whatever state the page is in).
- Before/after for chats without a git folder (the Changes panel only exists for those). The chips themselves work in
  any chat.
- Picking inside the desktop (computer use) panel.
- Agent-side tools for picking; the agent's existing `browser_*` tools are unchanged.
- Syncing shots to another machine; Fork and Clone room never carry them (already true of `browser-shots/`).

## Anti-goals (a failure even if it works)

- Anything of ours injected into the page's DOM or JS world (an overlay element, a new init script, an exposed binding).
  The page could read it or forge a pick, and an overlay would change the very element being measured and shot. (The
  existing `selectPickerScript` init script for `<select>` is unrelated and stays.)
- A highlight that shows up in a screenshot: in the pick's own crop, in an after-shot, or in an agent's
  `browser_screenshot` / `browser_save_screenshot`.
- An after-shot taken before the rebuild lands, showing the old build as "after" with no hint that it may be stale.
- A selector-only re-find: a W5 re-skin often changes the element's classes, which is exactly the case this is for.
- A chip format only Claude understands: Codex agents and Edit/Resend must keep working.

## Constraints

- The live view is JPEG frames of the agent's Chromium over `/ws/browser` (`http/browserSocket.ts`), at most 10
  frames/s. The frontend has no DOM of the page; every element read happens in the browser worker
  (`core/browser/chromiumAdapter.ts`, reached through `workerAdapter.ts` → `browserWorker.ts`).
- Anything read from the page is untrusted: the worker rebuilds results itself (as `cleanStyle` does for computed style),
  and the server runs the vault scrub (`scrubBrowserResult`, `core/vault/scrub.ts`) and the cut (`cutBrowserResult`,
  `browserTools.ts`) on every text field before it leaves the server, failing closed. Today only agent results get this
  (`browserManager.run`); viewer `navigate` results are never scrubbed, so the pick path must add it explicitly.
- Viewer ops today: only `viewport` and `answer` run without control; everything else goes through `manager.manual()`,
  which requires the viewer to hold control. Agent commands hold a lease (`leases.acquire`), not control.
- The browser shuts down after two idle minutes and loses its tabs; the after-shot may find no page open.
- Shots live under `<data>/browser-shots/<chatId>/` through `BrowserShots` (200 files a chat, names
  `[a-z0-9][a-z0-9_-]{0,63}`, 5 MiB a PNG, deleted with the chat by `chats:remove`, excluded from sync, Fork and Clone
  room). It has no read method and no HTTP route serves it yet.
- Images reach the CLI as attachments: `messagePrompt` (`core/chat/steer.ts`) gives each image both a base64 content
  block (`imageBlocks`) and a path note (`withNote`). Structured user-item fields are rendered into the prompt by small
  helpers (`withReply` in `core/chat/reply.ts` is the model), applied to the turn and to history reseeds.
- `chats:send` arguments are untyped JSON and are checked in the handler; a new API method touches `ZumiBotApi`
  (`shared/src/types.ts`), `rpc/handlers.ts` and `frontend/src/net/api.ts`.
- Frontend logic goes in pure modules under `frontend/src/state/` so it can be unit tested (no DOM tests exist).
- Nothing here changes how the CLI runs; never `--dangerously-skip-permissions`.

## Approaches considered

1. **Pick in the browser worker (chosen).** The panel sends pointer positions over the existing browser socket; the
   worker hit-tests the page itself (CDP), reads the element with the code the audit tools already use, and the server
   scrubs the result and stores the crop. The server takes the after-shot itself when the chat goes idle. Trade-off: the
   hover outline trails the pointer by one round trip (about 50-100 ms, against a view of at most 10 frames/s). Nothing
   enters the page; every existing check still applies.
2. **A picker script injected into the page.** Instant hover, but the page can see and forge it, the outline changes
   the measured DOM, it is lost on every reload (and Angular reloads on every rebuild), and it breaks the browser code's
   rule that nothing page-side is trusted. Dropped.
3. **The agent takes the after-shot itself**, told to by the prompt. No turn-end machinery, but it depends on the agent
   remembering, fires before the rebuild finishes, and agents without the browser tools get none. Dropped; Re-shoot
   covers the manual case.

The user chose 1.

## Decided by the user

- Pick mode lives in the agent's Browser panel. A click adds a chip with selector, HTML snippet, computed styles and a
  cropped screenshot. The user types the instruction next to it.
- A second element can be picked as a **Reference** (typically on the v5 site in another tab).
- After the turn ZumiBot re-shoots the target and shows a before/after slider in the **Changes panel**.
- The slider has a toggle: **Before ↔ After** (default) and **Reference ↔ After**.
- The worker-side approach (above).
- Their W5 dev server does a full page reload on each rebuild (drives the after-shot's wait, section 5).
- The flow as played back: Pick toggle in the panel header, Pick stays on for several picks, works in view-only mode,
  Target/Reference switch on each chip, up to 5 chips a message, only targets re-shot, wait for the rebuild then shoot,
  Re-shoot button, re-find by id/`data-*`, then DOM path, then box, reopen the URL if the browser closed, a "UI changes"
  section at the top of the Changes panel, stored in the chat's data folder and deleted with it.

## Design

### 1. Pick mode in the Browser panel (`BrowserPanel.tsx`, `useAgentBrowser.ts`, `net/browser.ts`)

```
┌ Browser · w5-dev ──────────── [⌖ Pick] ↗ ✕ ┐
│   ┌────────────┐                           │
│   │   Save     │◄─ button.btn-primary 96×36│
│   └────────────┘   (outline drawn by the   │
│                     panel over the picture)│
└────────────────────────────────────────────┘
```

- A **Pick** toggle in the panel header, next to Expand (crosshair icon, `aria-pressed`). Shown only when the panel
  belongs to a chat (the target has a `chatId`): a chip needs a composer to land in.
- While on, pointer moves over the surface send a throttled `pick` hover (at most every 66 ms, latest position wins)
  instead of page input. The worker answers with the element's box and a short label (tag, first class, `W×H`). **The
  panel draws the outline itself**, as a rectangle over the canvas from that box (same CSS-to-screen mapping as
  `browserPoint`, inverted), with the label beside it. *My call, a change from the playback's "Chrome's inspector
  outline":* Chrome's `Overlay.highlightNode` is composited into the page, so it would also land in the pick's crop, in
  after-shots and in an agent's own screenshots taken meanwhile, and it needs a CDP session kept alive across the
  screencast's restarts. A panel-drawn outline has none of that and looks the same to the user.
- The outline is cleared when the page scrolls or a new frame shows a different generation/tab, and redrawn on the next
  move.
- A click picks: the worker reads the element (section 2) and the chip lands in the composer. Pick stays on so several
  elements can be picked; **Esc** or the toggle turns it off; closing the panel, a new page generation, or a scope change
  turns it off.
- Picking reads the page only, so it needs no control and works in view-only mode while an agent works. Pick and **Take
  control** are exclusive in the UI (turning one on turns the other off): pointer events mean one thing at a time. A pick
  is refused while a page dialog is open (the page runs no script then) with the panel's normal error line.
- Touch: a tap picks, no hover.

### 2. The pick command

**Socket and manager.** A new `BrowserRequest` op `pick {watchId, generation, tabId, x, y, hover}` (union and
`parseBrowserRequest` in `shared/src/browser.ts`), handled in `browserSocket.ts` like `viewport` (no control check) but
after the epoch and stamp checks (`checkStamp`). It calls a new `manager.pick(viewerId, point, hover)`, which:

- requires a frames viewer of a live entry (`viewer(id)`), and a target with a `chatId` for a non-hover pick;
- runs the worker command through `bounded()` but serialized with the entry's other work, so it never interleaves with an
  agent's command or a viewer's manual action (a new per-entry queue, or `manualWork` without the control check:
  *builder's call*). Hovers are dropped, not queued, while something else runs, so a busy agent never builds a backlog;
- scrubs and cuts every text field of the result (`scrubBrowserResult` then `cutBrowserResult`, as `run()` does),
  failing closed;
- on a non-hover pick, writes the crop through `BrowserShots` as `pick-<id>` and records the pick (section 7). The PNG
  never travels back over the socket; the reply carries the chip data and the pick id, and the crop is fetched by URL.

**Worker.** A new worker op (`WorkerInstance` method, `browserWorker.ts` switch, `ChromiumInstance` method), not a
`BrowserCommand` (no agent can send it):

1. Hit-test with CDP `DOM.getNodeForLocation` at the CSS point (`includeUserAgentShadowDOM: false`,
   `ignorePointerEventsNone: false`, so click-through overlays are skipped) and walk up to the nearest element. Inside a same-origin iframe it continues in the
   frame; a cross-origin frame picks the `<iframe>` element itself. The x/y bounds checks match `input`.
2. `hover: true` → return `{rect, label}` only.
3. `hover: false` → read:
   - **Selector candidates**, in order, each kept only if it matches exactly this element: `#id`;
     `[data-testid|data-test|data-cy="…"]`; an attribute selector from `name` / `aria-label` / `role`; a class selector;
     the DOM path (`tag:nth-of-type(n)` from the nearest ancestor with a unique id, else from `body`). Built page-side,
     then rebuilt Node-side from plain strings (only the five kinds, each cut to 300 characters).
   - **Box**: `getBoundingClientRect()` plus the page's scroll offsets and the viewport size at pick time.
   - **HTML snippet**: `outerHTML` with elements past depth 2 collapsed to `…`, attribute values cut to 100 characters,
     the whole cut to 2 KiB plus `SCRUB_MARGIN`. Values of `input` / `textarea` and the value of any vault-filled field
     are dropped. *My call on depth and sizes.*
   - **Computed style**: the existing `readStyle` with `COMPUTED_STYLE_PROPS`, through `cleanStyle`.
   - **Crop**: the existing element screenshot (PNG, CSS pixels, 5 MiB cap, `image_too_large` otherwise). An element
     larger than the viewport is shot clipped to the viewport.
   - **Page**: the full URL and title. *My call:* the full URL is kept only in `picks.json` (0600, server-side) so the
     after-shot can reopen and recognise hash- or query-routed screens (`#/…`, `?recordId=`); everything that leaves
     the server (socket reply, chip, prompt block, item, Export) shows origin + path only, since a query or hash can
     carry tokens.

### 3. The chip in the composer (`Composer.tsx`, `Attachments.tsx`, a new `state/draftPicks.ts`)

```
[◎ Target · button.btn-primary · localhost:4200 ×]
[◇ Reference · .v5-btn · workiom.github.io ×]
make this match the v5 button
```

- Chips sit in the composer's attachment row beside file chips (`DraftAttachments`), with the crop as a thumbnail. Each
  has a Target/Reference switch (click the role label) and ×. New chips default to Target.
- At most 5 chips a message, counted apart from file attachments.
- Draft picks are held per chat in `App.tsx`, next to `draftFiles`, and follow the same lifetime.
- A chip stays valid after the page changes: it is a record of what was picked, not a live handle.

### 4. What the agent receives

`chats:send` gains an optional `picks: {id, role}[]` (at most 5). The handler checks each id is a recorded,
not-yet-sent pick of this chat; then:

- Each crop is copied into the attachment store (`AttachmentStore.stageBytes`) as `target-1.png`, `reference-1.png`, …
  and committed with the message's other staged files, so the agent gets it as an image attachment whatever its engine.
  These do not count against the file attachment cap.
- The user item stores the user's own text plus a new structured field `picks: PickMark[]` (pick id, role, label,
  page origin + path, the attachment id of its crop, and the **frozen prompt block** for that pick: selector
  candidates, box, scrubbed HTML and style, at most 4 KiB). *My call:* the block is frozen into the item at send time,
  not rebuilt from `picks.json`, because Fork, Clone room and sync carry user items and attachments but never
  `picks.json`; a reseed or Export in a fork or on the other machine must still have it. Chat items already hold
  scrubbed page text from browser tool results, so this adds no new kind of data to synced files. The thread shows
  picks as chips under the message, not as text.
- A new helper `withPicks` (beside `withReply`) appends the frozen blocks to the prompt, for the turn and for history
  reseeds:

  ```
  <picked_elements>
  Target 1: button.btn-primary on http://localhost:4200/app/settings (image: target-1.png)
  Selector: [data-testid="save-btn"]   Fallback: main > form > div:nth-of-type(3) > button
  Box: 96×36 at (412, 640), viewport 1280×800
  HTML: <button class="btn btn-primary" data-testid="save-btn">Save</button>
  Style: color rgb(255,255,255); background-color rgb(37,99,235); font-size 14px; …

  Reference 1: .v5-btn on https://workiom.github.io/v5/buttons (image: reference-1.png)
  …
  </picked_elements>
  ```

- Edit and Resend keep the picks (a resend carries the same `picks` field and attachments); Export writes the block.
  Codex agents get the same text and images. Mid-turn messages may carry picks too. *My call on the tag and layout.*
- **Engines that cannot take images** (an ACP agent without `promptCapabilities.image`, any AG-UI agent): the send
  goes through with the text block only, no crop attachments, and each pick's line says
  `(image not sent: this agent cannot take images)`. The composer shows the same note on the chips. *My call:* refusing
  the send or hiding Pick would lose the selector and styles, which are most of the value.

### 5. The after-shot

- **When.** On `onIdle(chatId)` (`ChatService` deps: the one "run ended" signal for single turns and group rooms), a
  new pick service takes every target sent in this chat that has no after-shot yet and shoots them in order. No change
  to `TurnEnd`. A card belongs to the user message its picks came with.
- **Browser access.** It runs as a server-owned command on the pick's own profile (recorded at pick time; in a room,
  the agent whose browser was picked from). It takes a lease like an agent turn does (a synthetic owner for the chat),
  so it queues behind any running agent command and waits while a viewer holds control; if it cannot get the lease
  within 30 s it fails with "browser busy" and the card offers Re-shoot. While it holds the lease it sets the pick-time
  viewport as the lease's size override (as `set_viewport` does), dropped on release. *My call.*
- **Waiting for the rebuild.** The user's W5 dev server does a **full page reload** on each rebuild (user's answer), so
  the positive sign is a top-level load of the picked tab after the turn's last file write:
  - The pick service notes the time of each Edit/Write (and other file-changing tool calls ChatService already sees for
    the Files panel snapshots) in a chat with pending targets; the worker reports top-level load events of each tab
    with their time.
  - At idle: if the tab already loaded after the last write, the page is fresh: wait for network idle (no request in
    flight for 500 ms) plus 1 s for rendering, then shoot.
  - Otherwise wait for that load, up to **60 s** from idle, then network idle plus 1 s, then shoot.
  - No load within 60 s: shoot anyway, and the card says "No reload seen: the dev server may not serve this folder,
    or the build failed". This also covers a worktree chat whose dev server serves the source checkout. ZumiBot never
    reloads the page itself: with a full-reload dev server, a missing reload means no new build to show.
  - No file write in the turn: shoot after network idle, and the card says "No file changes in this turn".
  - Re-shoot skips the wait for a reload (network idle plus 1 s only).
  *My call on the numbers:* 60 s covers a slow Angular rebuild of a large app; the user did not give a rebuild time.
- **No page open** (idle shutdown, tab closed): open the picked full URL in a new tab, then wait as above. If an open
  page is on another URL (compared in full, so a different record or view counts), navigate back to the picked URL
  first.
- **The next run is not held back.** `onIdle` also starts the chat's next queued message, routines and wake-ups; the
  after-shot races them rather than delaying the user's next message. If a later turn in this chat starts before the
  shot is taken, the shot still runs (queued behind that turn's browser commands, within the 30 s cap) and the card
  notes "taken after a later message started". *My call:* a queued message never waits on a screenshot; Re-shoot
  covers the rare bad shot.
- **Finding the element again.** Try each stored selector candidate in order and take the first that matches exactly
  one visible element; if none, shoot the recorded box region with the page scrolled to the recorded offsets. The card
  notes "matched by box" for the fallback.
- **Stored** through `BrowserShots` as `pick-<id>-after`; Re-shoot overwrites it (only the latest after is kept).
- **Failures** (browser unavailable, page error, element and box both empty) leave the card failed with the reason and
  **Pick again**, which opens the panel in Pick mode for that chat; the next pick replaces that card's target and is
  shot at once.

### 6. The comparison in the Changes panel (`GitChangesPanel.tsx`)

```
Changes panel ─────────────────────────────────
 UI changes · "make this match the v5 button"  [Re-shoot]
 ◎ button.btn-primary · localhost:4200
 ┌───────────────┬───────────────┐
 │   before      ┃     after     │   ◄ drag
 └───────────────┴───────────────┘
 Compare: (•) Before ↔ After  ( ) Reference ↔ After
 Files ─────────────────────────────────────────
 src/app/…/save-button.component.scss  +4 −2
```

- A **UI changes** section between the summary/scope rows and the file list, one card per target per message, newest
  first, titled by the start of that message; past the latest three messages the rest fold under "Earlier".
- Each card: the target's label and page, the slider, the compare toggle (Reference ↔ After enabled only when that
  message carried a reference; with several references, a small select of which one), **Re-shoot**, and a status line
  (waiting for rebuild / shooting / matched by box / may show the old build / browser busy / failed).
- The slider: two images stacked, the top one clipped by a draggable divider; arrow keys move it; images of different
  sizes are both drawn at the after-shot's size, top-left aligned.
- Images: a new authenticated route `/api/browser-shots/<chatId>/<name>.png` in `http/server.ts`, serving only names
  of the `pick-` shape that the pick records list for that chat, `image/png`, `nosniff`, `no-store`. `BrowserShots`
  gains a `pathOf(chatId, name)` (symlink-refusing, like `save`).
- Data: `picks:list(chatId)` returns the chat's cards; `picks:reshoot(chatId, pickId)`; a broadcast `picks:changed
  {chatId}` makes open panels reload. The section also reloads when the chat stops running (as `useGitChanges` does).

### 7. Storage, deletion, sync

- Crops and after-shots: `<data>/browser-shots/<chatId>/` through `BrowserShots`, sharing its 200-file cap (the cap
  error shows on the chip or card). Deleted with the chat; never synced, forked or cloned.
- Pick records (profile, full page URL and title, selector candidates, box, viewport, scrubbed HTML and style, role,
  the message id once sent, after-shot status) in `browser-shots/<chatId>/picks.json`, 0600, written atomically. The
  prompt block itself lives frozen in the user item (section 4), so a fork, clone or synced copy keeps the chips and the
  block but has no after-shot cards. A pick not
  sent within 24 h is dropped with its crop. Listed in `docs/architecture/data.md`.

## Testing

- Unit (backend): selector candidate building and uniqueness; the HTML snippet cut; scrub of every pick field (a vault
  secret in the HTML, a style value and the title); `chats:send` pick-id checks; `withPicks` on the turn and on reseeds;
  the after-shot's wait logic on a fake clock; re-find order and the box fallback; the shot route refusing names the
  records do not list.
- Unit (frontend, pure `state/` modules): pick mode (exclusive with Take control, off on generation change), hover
  throttling, chip rules (cap, role switch), the outline's box-to-screen mapping, the slider's position math.
- Real Chrome (`chromiumAdapter.test.ts` style): hit-test on a fixture page including an iframe and a
  pointer-events-none overlay; element crop with no highlight in it; re-find after the element's classes change.
- E2E against the built server with the fake claude (`e2e:browser` or a new suite): pick → chip → send → the stored item
  has picks and the CLI got the block and images → chat idles → after-shot card in the Changes panel → Re-shoot.

## Docs

- `docs/architecture/browser.md`: pick mode, the socket op, the worker op, the after-shot.
- `docs/architecture/worktrees.md` (Changes panel): the UI changes section.
- `docs/architecture/data.md`: `picks.json` and the pick shot names.
- The Browser panel's page in `zumi-bot-docs/`.

## Left to the builder

- Module and component names, the pick store's shape, and how `manager.pick` is serialized with the entry's work.
- How the server-owned after-shot lease is built in `browserManager.ts` / `browserLeases.ts`, within the rules above
  (queues behind agent commands, never takes control from a viewer, 30 s cap).
- The outline and label's look; icons.
