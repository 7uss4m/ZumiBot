# Proof Reel, version 1: design

Date: 2026-12-23
Status: approved 2026-12-23. The first build step failed at 2x with today's browser settings (step 0). The user then chose: 2x with a graphics card, else 1x. Lines marked **(call)** are my choices, not the user's.

## Intent

When an agent finishes a task card, it films itself using the new feature in its own ZumiBot browser. The clip sits on the card, so the user can review by watching, then approve or send the card back from the exact moment that looks wrong.

## Goals

- A **Record proof** switch on a task card, off by default, and a **Record proof** button on finished cards while their worktree exists.
- The agent starts the app, declares a short list of steps and performs them. ZumiBot records.
- The card shows the clip beside the check result, with clickable steps, captions, pointer and click rings, **Approve** and **Send back**.
- An honest result every time: a clip, a clip with a failed step, or "No proof" with the reason.

## Non-goals

Main Settings switch, Night Shift switch, swipe feed, voice-over, desktop apps, public sharing.

## Anti-goals

- Video the agent supplied, or could have supplied.
- A Vault secret in a stored frame.
- A recording that makes the app look slower than it is, or that slows the live viewer.
- A proof run that moves, reopens or fails a finished card.

## What exists today

- `chromiumAdapter.ts` runs one screencast for the live viewer: at most 10 frames/s, JPEG quality falling from 80 to 40 on big frames. Its frame timestamps are dropped. The browser already renders at 2x (1280x800, so 2560x1600 pixels).
- The browser runs in a separate worker process, on Linux only. The server scrubs secrets from text results, but a picture cannot be scrubbed. Vault fills are masked in the field they fill.
- `CheckLoop` runs a chat's check command after its turn and sends hidden messages to the agent. **The check result shows only in the chat today, not on the card**, so this work adds it to the card.
- A turn in a task chat moves its card: In progress, then In review, or New if it fails.
- Starting a background process asks the user in every permission mode, unless that exact command and folder were already allowed.

## Approaches

How the recording is made:

1. **A second screencast in the browser worker, encoded there (picked).** Its own CDP session, quality and frame rate. Full-size frames never cross to the server process, and the worker's existing cleanup covers ffmpeg.
2. Raise the live viewer's limits and record its frames. Less code, but viewer resizes and quality drops would reach the clip.
3. Playwright's built-in video. Almost free, but no 2x, no frame timestamps and no way to hold a frame back before it is written.

When the agent films:

1. **A separate hidden turn after the card's work and check are done (picked).** It films the final code, and works the same from the switch and the button. It costs one extra model turn.
2. Inside the working turn. Cheaper, but the check has not run, and later edits make the clip wrong.

## Design

### 0. Spike first, with a stop

The first build step. A throwaway script films a real app through `BrowserManager` and the real worker, before any product code. App **(call)**: ZumiBot's own built UI on a temporary data folder with made-up data: a full board, a long chat with diagrams, the whiteboard and the animated Office view.

It runs each scene three ways: no recording, recording, and recording with the live viewer open. It also compares encoding during capture with encoding afterwards.

| Measure | Holds up when **(call)** |
| --- | --- |
| New frame available per 40 ms tick, while the page itself paints at 25/s or more | at least 95% of ticks |
| Longest gap while the page keeps painting | 200 ms |
| Page's own paint rate while recording | at least 80% of its rate without |
| Size | 25 MB or less for 90 s |
| CPU | reported in cores for Chrome and ffmpeg; no pass mark |

It also checks that frame timestamps and action times share a clock, and that two screencasts can run on one page. I report the numbers and wait. If 25 frames/s fails, work stops there.

**Result, 2026-12-23 (i5-10500, GTX 1660 SUPER, 1280x800 page): 2x with today's browser flags fails.** Ticks = share of 40 ms ticks with a new frame.

| Setup | Ticks | Page paint rate while recording | Chrome + ffmpeg, cores | Largest size, scaled to 90 s |
|---|---|---|---|---|
| 2x, today's flags | 65-92% | 45-52% of normal | 3.1-3.5 | 15 MB |
| 2x, today's flags, live viewer open | 52-75% | 35-43% | 3.1-3.5 | not worked out |
| 2x drawn by the GPU (`--enable-gpu --use-angle=gl-egl --ignore-gpu-blocklist`), viewer open | 99-100% | about 100% | 5.8-6.4 | 25 MB |
| 1x, no GPU, viewer open | 99-100% | 85-100% | 2.4-3.1 | 20 MB |

The first two rows cover board, long chat, whiteboard and Office view; the last two leave out the whiteboard. Samples were 3-6 s, plus one 25 s chat run. Lower JPEG quality, fewer ffmpeg threads, encoding afterwards and a Vulkan GPU did not fix 2x. Frame timestamps matched the page clock within 30 ms, and two screencasts ran on one page. No small VPS was tested.

**Repeat on the chosen setups, same day.** Bitrate cap lowered from 2200k to 2000k.

| Setup | Ticks | Page paint rate | Chrome + ffmpeg, cores | Size |
|---|---|---|---|---|
| 2x on the GPU, board, 88 s | 99% | 60/s | 5.7 | 20.5 MB |
| 2x on the GPU, whiteboard, viewer open | 100% | 60/s | 6.5 | under the cap |
| 1x, whiteboard, viewer open | 100% | 57/s | 3.1 | under the cap |
| 1x, browser and ffmpeg held to 2 cores, all four scenes | 96-100% | 79-99% of normal | 1.3-1.7 | under the cap |
| GPU flags with no GPU (software drawing), board | 49% | 13/s | 6.7 | not usable |

The long chat on 2 cores is the tightest case: 96% of ticks, and the page at 79% of its normal rate, just under the 80% mark. The last row is why the server must look at what Chrome really draws with and not trust the flags.

### 1. When a proof runs

- **Switch on:** once the task chat's turn ends well, its goal loop has ended and its check has ended (passed or not), `ProofService` queues one hidden message in that chat. Any later work turn that ends well makes a new proof, which replaces the old one.
- **Button:** shown on cards In review or Done whose task chat has a worktree folder that still exists. The server checks again and never rebuilds a removed worktree. A card that ran without a worktree has no button, but its switch works.
- The proof turn **never moves the card**, triggers no goal, check, Autopilot or Night Shift step, and sends no "replied" notification. The card shows "Recording proof…".
- Files are compared before and after the turn. If the agent changed any, the check runs again and the proof says so.
- A later work turn marks the clip "From before the latest changes".
- Not automatic for parallel attempts or Autopilot cards **(call)**; the button works on them once they are finished and have a task chat.
- Time limit 10 minutes **(call)**, including waiting for approvals. An app start command not yet allowed still shows the normal approval card. If nobody answers, the result is "No proof: waiting for approval to start the app".

### 2. What the agent does

The hidden message asks the agent to start the app with the process tool, then use four browser tools that work only during a proof turn:

- `proof_start {url, steps, width?, height?}`: 1 to 8 steps, each a title of at most 80 characters. The size is then fixed.
- `proof_step {step, state: "start" | "done" | "failed", note?}`
- `proof_finish {}`
- `proof_none {reason}`

`url` must be on this computer, on a port that one of **this chat's own processes** listens on. That stops a proof of the wrong checkout. No tool takes a file, picture or video, and clips are written only by the worker. Step titles, notes and reasons are scrubbed.

A pass or fail is the agent's own claim; the clip is what lets the user judge it. A step never marked done shows "Not reached". A turn that ends early keeps what was filmed.

### 3. Recording

**Sharpness (user's choice).** The proof turn restarts the agent's browser for filming: 2x with Chrome's GPU flags when it really draws on a graphics card, else 1x with today's flags. Afterwards the browser closes and the next use starts as it does today. Restarting closes the agent's open tabs and may lose sign-ins that live only for the session. If the user controls the browser, it is not restarted and the card says "No proof" with that reason.

**Capture.** `Page.startScreencast` on its own CDP session, JPEG quality 90, no quality drops, following the active tab. While filming, the agent's fixed page size wins over a viewer's resize, as it does today.

**Timeline.** Every browser action inside a step, and every `done` or `failed` mark, keeps the time from 0.5 s before it starts to 1.2 s after it ends. Overlaps join; the rest is cut. So "each step" is trimmed **per action (call)**, because the agent thinks for seconds between two actions of one step. The `done` mark keeps the result on screen even after a slow load. Stillness is never used.

For each 40 ms tick inside a kept window, the encoder gets the newest frame whose timestamp is not later than the tick. That gives an exact 25 frames/s from uneven input.

**Encoding.** `ffmpeg` reads JPEGs from a pipe and writes H.264 MP4 (`yuv420p`, fast start) with a bitrate cap. A machine whose `ffmpeg` lacks `libx264` counts as having none. Unapproved frames stay in memory only, in a buffer of about 2 seconds.

**Pointer.** The worker reports the time, position and kind of each action. They go in the clip's manifest, never into the agent's results.

**Without ffmpeg,** or if it fails: one picture per step, taken at its `done` or `failed` mark, through the same secret check.

**Limits (call):** 90 s of kept video, 25 MB, 8 steps. At the limit filming stops and later steps say "Not filmed: clip limit".

### 4. Secrets and sign-in

- **Only the app is filmed.** Frames from any other origin are dropped, which covers outside sign-in pages.
- **Sign-in pauses filming.** It pauses while a password or one-time-code field is visible, from any Vault fill until the page moves on, during a request for user help, and while the user controls the browser. The clip shows "Sign-in skipped". A feature that *is* a sign-in page therefore shows those steps as "Not filmed: sign-in".
- **Hold, check, release.** A frame is held until a text check taken after it comes back clean. The worker collects all text and field values the page has shown since the last check, using an observer the page cannot reach, and the server compares them with every Vault secret. A match, or a check that fails, drops every frame back to the last clean check. Nothing dropped reaches ffmpeg or the disk.
- If the Vault cannot be read, its secrets are unknown, so the result is "No proof".

**Known limit:** text drawn as pixels (a canvas, an image, a chart library) cannot be read, so a secret shown only that way would not be caught. Closing that needs text recognition on every frame, which I left out. "Never" holds for page text and fields, not for pixels.

### 5. Storage

- `TodoItem.recordProof?: true` and `TodoItem.proof?` (`{id, at, chatId, state, kind, durationMs, steps, reason?, stale?}`), with `state` `recording | ready | failed | none`.
- `<data>/proofs/<todoId>/<proofId>/`: `clip.mp4` or `step-<n>.jpg`, `poster.jpg`, `manifest.json` (pointer events). Folders 0700, files 0600.
- One proof per card. A new one replaces the old only once it is stored.
- Removing a card deletes its clip one minute later, so Undo still works. A sweep at start-up removes clips of removed cards and unfinished recordings.
- Clips stay on the machine that made them: out of sync and backup **(call)**. The other machine says "Recorded on another machine".
- `GET /api/proofs/<todoId>/<proofId>/<file>`, behind sign-in, fixed file names only, with the range requests the media route already has.

### 6. The card

```
┌ Proof ──────────────────────────  ✓ Check passed ┐
│ ┌──────────────────────────────┐  1 ✓ Open board │
│ │                              │  2 ✓ Add filter │
│ │        clip      ➤ ◎         │  3 ✗ Clear it   │
│ │  ┌ 2 · Add filter ┐          │     "Still 3    │
│ └──────────────────────────────┘      cards"     │
│ ▶ ━━━━━━●━━━━━ 0:12 / 0:31                       │
│ [Approve]  [Send back…]             Record again │
└──────────────────────────────────────────────────┘
```

- A click on a step jumps to it. Captions, pointer and rings are drawn over the player, so a downloaded MP4 has none. On a narrow card the steps go under the clip. Reduced motion turns off the ring animation.
- **Approve** moves the card to Done. It merges nothing.
- **Send back** pauses the clip and opens a text box with the moment ("0:12, step 2, Add filter") and its frame. Sending uses the card's existing reply path, so the agent continues in the same chat. The server cuts the frame from the stored clip, so the browser cannot substitute a picture.
- **No proof** shows one line with the reason and **Record again**. Reasons: no UI, the app did not start, no browser on this server, Vault unreadable, approval not given, stopped, time limit, server restarted, and the agent's own words for anything else.

### 7. Where the code goes

- Backend: `core/proof/` (`proofService`, `proofStore`, `proofPrompt`, `proofTimeline`), `core/browser/proofCapture.ts` and `proofEncoder.ts` in the worker, `wiring/proof.ts`, `http/proofs.ts`, `rpc/handlers/proofHandlers.ts`.
- Shared: `shared/src/proof.ts` (types, limits, trimming, the time map).
- Frontend: `ProofPanel.tsx`, `ProofPlayer.tsx`, `state/proof.ts`.
- API: `proof:setRecord`, `proof:record`, `proof:canRecord`, `proof:sendBack`. Approve uses the existing `todos:move`. No new npm packages.

## Tests

- Test-first for the pure parts: window joining, tick filling, the time map, limits, card states, turn rules, reasons.
- Real Chrome: frame rate on an animated page, the live viewer unaffected, a secret in text, in a field and flashed between two checks (none may reach the clip), sign-in pause, another origin.
- Real ffmpeg: size, frame count, seeking; plus the no-ffmpeg path.
- `npm run e2e:proof` with the fake agent: switch, clip, step click, Send back with its frame, Approve, failed step, No proof, and removing a card.

## Docs

New `docs/architecture/proof-reel.md`. Updates to `browser.md`, `todos.md`, `chat-check.md`, `vault.md`, `data.md`, `deploy-and-sync.md`, `backup.md`, `e2e.md` and `wiring.md`. User docs: a new Proof Reel page under Projects, and a changelog line. The root `CLAUDE.md` is exactly at its 16 KB limit, so its new index line needs an equal trim elsewhere in that file.

## Order of work

The spike is done (step 0). Next is the [plan](../plans/2026-12-23-proof-reel.md), for the user's review. After a go, Codex implements the rest test-first in small tasks and I review each one. Nothing is committed unless you ask.
