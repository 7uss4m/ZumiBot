# Share your screen — design

Date: 2026-11-29. Status: for the user's approval.

## Intent

While debugging one of the user's own desktop apps, an agent can ask to see the user's **real** screen. The user approves every look. The agent only looks: it never clicks, types or moves anything on the real screen.

Why: computer use (see [Computer use](../../architecture/computer-use.md)) gives an agent its own private virtual desktop on the server. That does not help when the bug is in an app running on the user's own PC, and its spec made "the user's real screen" a non-goal. Today the user takes screenshots by hand and attaches them, which breaks the agent's look, change, look-again loop.

## Decisions (user)

1. **Look only.** The agent gets pictures of the user's screen or a window. No input reaches the real screen.
2. **The agent asks, the user approves every look.** Every frame the agent receives needs a click on a card for that frame. Nothing is remembered: "Allow for this chat" and "Allow always" never apply.
3. **Pick once per turn, then one click per look (option B).** The first look in a turn opens a screen/window picker; the capture then stays open (the browser's own "sharing" indicator shows) until the turn ends or the user stops it. Every later look in that turn shows a card with Allow / Deny and takes a frame from the open capture, with no picker.
4. **A separate screen tool (approach A).** A new per-turn MCP bridge, not part of the computer-use desktop bridge, and not a manual composer button.

5. **Countdown for whole screens.** A window share takes its frame at the click; a whole-screen share counts down 3 s so the user can switch to their app first (see Client side).

## Approaches considered

| | Approach | Trade-off | Verdict |
|---|---|---|---|
| A | Own per-turn bridge `zumibot_screen` with a `screen_look` tool; an in-chat card; the frame uploaded over HTTP and returned to the agent as an image | New card type, upload route, bridge and a picker in the desktop shell (medium size). Works in a browser tab, the desktop app and the island; needs no Xvnc. The agent can look again mid-turn. | **Picked** |
| B | Add the tool to the existing `zumibot_desktop` bridge | Saves one IPC socket, but that bridge exists only for `computerUse: true` agents, reports "unavailable" without Xvnc, and drags leases and stamps into a feature that needs neither. | Dropped |
| C | No agent tool: a "Share screen" button in the composer attaches a frame to the next message | Cheapest, every engine. But the agent cannot look mid-turn, every look ends its reply, and the agent does not ask. | Dropped |

## Goals

- An agent can call `screen_look` with a short reason; the user sees a card naming the agent and the reason.
- First look in a turn: **Share screen** opens the picker (the browser's own in a browser tab; the shell's own in the desktop app). The user picks a screen or a window; one frame is grabbed and sent; the capture stays open.
- Later looks in the same turn: **Allow** grabs a frame from the open capture; **Deny** sends nothing.
- A **Stop sharing** control is visible in the chat whenever this tab holds a capture for that chat, and stopping from the browser's own indicator works too.
- The capture ends when the chat stops running, at Stop (the chat's stop button), Stop sharing, the browser's own stop, or the tab closing.
- **"The turn" is "while the chat is running"** *(my call)*: in a single chat that is the agent's turn; in a room it is the whole round the user's message started, across every member the moderator picks, until the room goes quiet. One pick lasts that long. Each member's look still needs its own card, and several members may have a look pending at once (at most one per member turn). Stop sharing ends the chat's capture and answers every pending look in that chat with `stop`.
- The agent gets the frame as an image in the tool result, plus its pixel size. On Deny, Stop, timeout or cancellation it gets a short text result saying the user did not share.
- Works in VPS mode and Local mode, in a browser tab and in the desktop shell (main window and island popup), on Claude and Codex agents.

## Non-goals

- Live video or a continuous stream to the agent. The agent gets single frames, one per approval.
- Any input on the real screen (clicks, typing, scrolling), audio capture, or the agent choosing a region.
- Sharing across turns. Each turn starts with the picker again.
- Remembered approvals of any kind.
- Phones and tablets as the sharing side (mobile browsers have no `getDisplayMedia`). They still see and can Deny the card.

## Anti-goals (a failure even if it works)

- Any frame reaching the agent without a click for that exact frame.
- A frame written by ZumiBot to any of its own stores: the chat JSON, the items feed, live tool rows, dispatched-agent records, logs, the audit log or an error message. In ZumiBot, frames live only in memory, on the way from the browser to the bridge. *(my call, scope)* The agent CLI's own session transcript is outside this: Claude Code keeps the image in `~/.claude/projects/<cwd>/<session>.jsonl` and Codex in `~/.codex/sessions`, exactly as they keep an image the user attaches today, so the agent remembers what it saw in later turns, and Fork, Edit/Resend, `/btw` and `npm run sync` carry it as they carry any session. Rewriting the engines' session files would put resume, rewind, fork and sync at risk for little gain. The user docs page says so plainly.
- Capture still open after the chat stopped running or after the user stopped it.
- A card that hangs a turn forever, or that only one tab can answer.
- Screen sharing reachable from a run with no user to answer (routines, workflow steps, A→B asked runs, side runs).

## Constraints from the codebase

- The server may be on a VPS, so capture must happen in the user's client, never on the server.
- The main `/ws` has a 4 MiB `maxPayload` (`http/server.ts`), so frames go over plain HTTP, not RPC.
- `INLINE_IMAGE_MAX_BYTES` (3.75 MiB, `shared/src/attachments.ts`) bounds an image the agent can receive; an image that cannot fit is an error, never silently truncated (same rule as the browser and desktop).
- The desktop shell refuses every video capture today: `isPermissionAllowed` (`zumi-bot-desktop/src/main/navigation.ts`) allows only clipboard writes and audio-only `media`. Electron 45 needs `session.setDisplayMediaRequestHandler` for `getDisplayMedia`, and Electron has no built-in picker on Linux X11 (on Wayland the PipeWire portal shows its own).
- Bridges follow the existing pattern: a stdio MCP entry built by `backend/vite.config.ts` (like `desktopBridge`, `vaultBridge`), a per-turn capability in env (never argv), a private 0600 IPC socket using `core/ipc/` (`lineIpc.ts`, `ipcEndpoint.ts`), the capability redacted from errors (`notePrivateValues`), and `ChatService`'s "own bridge" rule so the bridge's own tool never shows a CLI approval card (as `ownVault`, `ownTodo`).
- A pending card counts as waiting, like an approval (as `browser-action` handoffs do), so notifications and the island's amber count fire.
- A new API method touches `ZumiBotApi` (`shared/src/types.ts`), `rpc/handlers.ts` and `frontend/src/net/api.ts`.
- Frontend tests cover only pure modules in `src/state/` and `src/net/`; keep rules there.

## Design

### Agent side

- New folder `backend/src/core/screen/` with its own `CLAUDE.md` pointer to a new `docs/architecture/screen-share.md`.
- `screenBridge.ts` (stdio MCP, server `zumibot_screen`), one tool:
  - `screen_look({ reason: string })`. `reason` is required, trimmed, at most 200 characters, shown on the card through `shared/src/visibleText.ts` (control and invisible characters escaped, as desktop summaries do).
  - Result on success: one image block (PNG, or JPEG when PNG cannot fit, see Frames) plus a text block such as `Screen frame 1920×1080 (window: "<title if the browser gives one>")`.
  - Result otherwise: text only, one of `The user did not share their screen.`, `The user stopped sharing.`, `No answer from the user in time.`, `Screen sharing is unavailable in this run.`
  - The tool call keeps the MCP request alive with progress notifications while it waits, as `desktop_request_user_action` does.
- `screenPrompt.ts` (appended system text, like `desktopPrompt`): use `screen_look` only when seeing the user's own screen helps (for example their desktop app's UI or an error dialog); say in `reason` what you want to see; ask the user to pick the app's window rather than the whole screen when that is enough; never ask to see passwords or secrets; if the user denies, do not ask again in the same turn unless they ask you to; the user must approve each look, so do not call it in a tight loop.
- Which runs get it *(my call)*: every user-driven run of a single chat or a room member, on any engine with `caps.bridges` (Claude and Codex), for every agent except Zumi Bot. Not routines, workflow steps, A→B asked runs or Compact. A `/btw` side run gets the same MCP args (the side-question design keeps MCP args identical for cache reuse) but its deny-all guard blocks the call, as it does for the desktop.
- The tool itself never needs a CLI approval: the card inside the call is the gate. So it joins the "own bridge" rule in `ChatService` (`ownScreen`), and is never subject to "Allow for this chat" / "Allow always" because there is nothing for those rules to answer.
- The tool row and stored result show the reason and `Screen shared.` / `Screen not shared.`; no image is stored or pushed, in live tool rows or in a dispatched subagent's records either (same as `Desktop command completed.`).

### Server side

- `screenRequests.ts`: holds pending looks in memory, keyed by request id, each bound to chat, agent, turn (the member's `ActiveTurn.turn` in a room) and the attempt's capability. One pending look per member turn at a time (a second call while one is pending gets `Screen sharing is unavailable in this run.` style refusal text; exact wording is the builder's).
- A look publishes a new chat item `screen-request` `{ id, ts, agent, turn, reason, status: 'pending' | 'shared' | 'denied' | 'stopped' | 'expired' | 'interrupted', width?, height? }`. It is updated in place when answered; it never holds image data.
- The look resolves when:
  - a frame is uploaded for it (→ `shared`, the image goes back through IPC to the bridge),
  - the user denies it or presses Stop sharing while it is pending (→ `denied` / `stopped`),
  - the wait passes `ZUMIBOT_SCREEN_WAIT_MS` (default 600000, 10 minutes, like `HANDOFF_IDLE_MS`) (→ `expired`) *(my call)*,
  - the turn is stopped or ends, or the bridge's request is cancelled (→ `interrupted`).
- Frame upload: `POST /api/screen/<chatId>/<requestId>` in `http/server.ts`, behind `createGate` and the same Origin check as other routes, body is the image (`image/png` or `image/jpeg`), at most `INLINE_IMAGE_MAX_BYTES`. The server checks the request is pending and belongs to that chat, checks the bytes are a PNG or JPEG (magic bytes) and reads the width and height from the header. A stale, answered or unknown request gets 409 and the bytes are dropped. Nothing is written to disk.
- Deny and Stop sharing go over a new RPC `screen:answer(chatId, requestId, 'deny' | 'stop')` (three places, see Constraints).
- `screenApplication.ts` wires the IPC server, the capability store (its own, so a browser or desktop capability never authorizes a screen call) and the per-turn plan, and `app.ts` passes `screenTurns` to `ChatService` like `desktopTurns`.

### Client side (browser tab and shell renderer)

- `state/screenShare.ts` (pure, tested): the card's view (which buttons show for a status, whether this tab holds a capture for the card's chat and turn, phone/no-`getDisplayMedia` case), and the frame size rule.
- `net/screenShare.ts`: holds at most one `MediaStream` per chat in memory, kept while that chat is running. It lives outside React components so scrolling a card away does not stop the capture.
  - **Share screen** (card pending, no capture for this chat in this tab): `navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })` from the click (user activation), grab one frame, upload it, keep the stream.
  - **Allow** (card pending, capture held for this chat): grab a frame from the held stream and upload it. If the stream has ended meanwhile, fall back to Share screen.
  - **Deny**: `screen:answer(..., 'deny')`.
  - Capture stops (tracks stopped, stream dropped) when: the chat stops running, the user presses Stop sharing, the track fires `ended` (browser's own stop), or the page unloads. Stopping with a look pending answers it `stop`.
- **When the frame is taken (user).** If the capture is a window (`track.getSettings().displaySurface === 'window'` in a browser; a `window:` source id in the shell), the frame is taken at the click. If it is a whole screen (`monitor`, a `screen:` source, or unknown), the card counts down 3 s ("3… 2… 1, switch to your app") with **Take now** and **Cancel**, then takes the frame. Cancel answers the look `deny`. Either way, each frame belongs to exactly one click. The same rule applies to the first frame after the picker closes. The countdown length is a constant (`SCREEN_COUNTDOWN_MS`, 3000).
- Frame grab: draw the stream's current frame from a hidden `<video>` to a canvas (works in Chrome and Firefox; `ImageCapture` is Chrome-only). Scale so the long edge is at most `SCREEN_MAX_EDGE` (1920 px) *(my call: readable UI text, and close to what vision models use)*. Encode PNG; if it is over `INLINE_IMAGE_MAX_BYTES`, encode JPEG at 0.9; if still over, fail the look with an error result.
- Any tab can answer a pending card. The tab that clicks Share holds the capture; if a later look is answered in another tab, that tab opens its own picker.
- Without `getDisplayMedia` (phones), the card says screen sharing needs a computer and offers only Deny; the card stays pending so the user can answer it from a computer.
- **Stop sharing** shows in the chat (above the composer, in the island popup too) while this tab holds a capture for that chat.
- `ScreenRequestCard.tsx` renders the card: agent, reason, status, and the buttons above. A decided card shows its outcome (`Shared 1920×1080`, `Not shared`, ...).

### Desktop shell

- `session.defaultSession.setDisplayMediaRequestHandler` allows a request only from the connected origin's app or island page main frame (pure check next to `isPermissionAllowed`, unit tested), audio never.
- It lists `desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize })` and shows a small modal picker (a new static page under `src/pages/`, using the existing `zumibotPages` preload) with thumbnails and names; Share calls back with the chosen source, Cancel calls back with nothing (the renderer sees `NotAllowedError`, the card stays pending).
- On Wayland, where `getSources` itself opens the portal picker and returns the chosen source, skip the shell's picker. On macOS the OS asks for Screen Recording permission the first time.
- `display-capture` is raised before the display-media handler, and also by the legacy `chromeMediaSource` getUserMedia, which would capture with no picker. So the permission request handler opens the picker (same origin, main frame, no audio, one at a time) and grants only after a pick, keeping it 5 s for that webContents; the display-media handler consumes it, or shows the picker itself when none waits. `isPermissionAllowed` keeps refusing camera video.
- An older shell (no handler) makes `getDisplayMedia` fail; the card shows "Update the desktop app to share your screen" and keeps Deny.

### Docs and tests

- `docs/architecture/screen-share.md`, an index line in `CLAUDE.md`, a pointer `CLAUDE.md` in `core/screen/`, a cross-link from `computer-use.md` and `desktop-shell.md`, a user page in `zumi-bot-docs`, and a `CHANGELOG.md` entry.
- Unit: `screenRequests` (pending, answer, double answer, timeout, abort, one-per-turn), the upload route (auth, Origin, size cap, magic bytes, stale 409), the shell's display-media check, `state/screenShare.ts`.
- E2E `npm run e2e:screen` (built server, headless Chrome with fake display capture flags, fake claude): a fake reply calls `screen_look` twice; the first card's Share uploads a frame and the fake bridge client sees an image; the second card's Allow sends a frame with no new picker; a third look denied returns text; the turn's end stops the tracks; a signed-out or hostile-Origin upload is refused.

## Left to the builder

- Exact refusal and result wording, card copy and styling (follow existing cards).
- Whether `screen-request` reuses parts of `BrowserActionCard.tsx` or is its own component.
- The picker page's layout in the shell.
- How the client learns "this turn ended" (existing running/turn state, whichever is already pushed).
- Whether the IPC socket and capability code can be shared with an existing bridge's, as long as capabilities stay separate per surface.
