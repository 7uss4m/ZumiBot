# Proof Reel

An agent that finished a task card films itself using the change in its own ZumiBot browser, and the clip sits on the card. ZumiBot records; no tool takes a file, picture or video. The approved design is `docs/superpowers/specs/2026-12-23-proof-reel-design.md`.

| Part | Where |
| --- | --- |
| Types, limits, trimming, clip clock | `shared/src/proof.ts` |
| When, results, files' life | `core/proof/proofService.ts` |
| Files on disk | `core/proof/proofStore.ts` |
| The hidden message; the tree comparison | `core/proof/proofPrompt.ts`, `treeMark.ts` |
| Capture, secret watch, ffmpeg (browser worker) | `core/browser/proofCapture.ts`, `proofWatch.ts`, `proofEncoder.ts`, `browserLaunch.ts` |
| Wiring, HTTP, RPC | `wiring/proof.ts`, `http/proofs.ts`, `rpc/handlers/proofHandlers.ts` |
| UI | `CardProof.tsx`, `ProofPanel.tsx`, `ProofPlayer.tsx`, `state/proof.ts`, `styles/proof.css` |

## When a proof runs

- **Switch** (`TodoItem.recordProof`): `onTurnEnd` calls `proof.workEnded(e, goalGoesOn)` before the check starts, so a quick check cannot end unseen. With a check to follow, the proof waits for `checkEnded`, passed or not. A turn that failed, was stopped or leaves a question open starts none. Attempts and Autopilot cards are skipped; the button works on them.
- **Button** (`proof:record`): card In review or Done, chat not archived and not on another server ([Teleport](teleport.md)), its worktree folder still there. The server looks and never rebuilds a removed worktree.
- The hidden message's queue id is the proof's id, and `RunMark.proof` carries it into the turn. `ChatMeta.proofTurn` is written with `inFlight`. Such a turn moves no card, gets no board note, takes no steered message, and its `TurnEnd.proof` goes to `proof.turnEnded` only: no check, goal, notification, read mark, attempt, routine event or limit wait.
- Starting the app asks for approval like any process. The card says "Waiting for your approval in its chat." meanwhile.
- A work turn that starts marks the clip `stale`, and takes a proof still queued back out.
- `treeMark` before and after: when the agent changed files, the proof says so and the check runs again (`rerun`, which starts no further proof).
- 10 minutes at most, waits included (`PROOF.turnMs`).

## The agent's tools

On the browser bridge, listed only in a proof turn: `browser_proof_start {url, steps, width?, height?}`, `browser_proof_step {step, state, note?}`, `browser_proof_finish`, `browser_proof_none {reason}`. The url must be http or https on localhost, 127.0.0.1 or [::1], on a port that a process **of this chat** listens on now; anything else could film another checkout. Titles, notes and reasons are scrubbed. A step's result is the agent's claim; one never marked is "Not reached".

## Recording

- **Own browser run.** `beginProof` restarts the agent's browser for the turn: 2x with GPU flags when Chrome really draws on a graphics card, else 1x with the usual flags. The flags alone are not trusted, since software drawing at 2x reaches about half the frames. A browser the user controls is not restarted (`browserBusy`).
- **Own CDP session**, `Page.startScreencast` at JPEG quality 90, separate from the live viewer, whose 10 frames/s cap and quality drops stay as they are.
- **Ticks.** For each 40 ms tick the encoder gets the newest frame stamped no later than it: exactly 25 frames/s from uneven input. Frames are ordered by timestamp, not arrival: under load Chrome delivers some late, and the clip must never step back. A frame whose tick was already released takes the next one and waits for the next check: a still page sends one frame per change, so dropping it would leave the old picture in the clip. `ProofTimeline` keeps 0.5 s before and 1.2 s after every action and every done or failed mark. Stillness is never used, because a blinking cursor keeps sending frames.
- **Encoding.** JPEGs on a pipe to `ffmpeg`, `libx264`, `yuv420p`, 2000k cap. An `ffmpeg` without `libx264` counts as none. Without one, or when it fails: one picture per step.
- **Measured** on an i5-10500 with a GTX 1660 SUPER, filming ZumiBot's own UI: 99-100% of ticks fresh at 2x and at 1x, the live viewer still at 10 frames/s, at most 21 MB per 90 s. Chrome and ffmpeg together use 5-6 cores at 2x (9 with the viewer open), 2-3 at 1x.
- **Limits:** 90 s, 25 MB, 8 steps. Later steps get `skip: 'limit'`.
- **Pointer.** Frames hold no mouse, so action times and positions go into `manifest.json` and the player draws pointer and ring. A downloaded MP4 has neither.

## Secrets and sign-in

- **Hold, check, release.** Frames wait in memory, about 2 s of them. `proofWatch` observes the page from an isolated world the page cannot reach; the server compares all text and field values shown since the last check with every Vault secret. A match, or a check that fails, drops every frame back to the last clean check, and capture starts again only once the screen shows the page as it is now. Nothing dropped reaches ffmpeg or the disk.
- Another origin is never filmed. Filming pauses while a password or one-time-code field shows, from a Vault fill until the page moves on, during a request for user help, and while the user controls the browser (`skip: 'signIn'`).
- An unreadable Vault means no proof (`vault`).
- **Known limit:** text drawn as pixels (canvas, images) cannot be read, so a secret shown only that way is not caught.

## Files

`<data>/proofs/<todoId>/<proofId>/`: `clip.mp4` or `step-<n>.jpg`, `poster.jpg`, `manifest.json`. Folders 0700, files 0600. The manifest is the commit point: a new proof replaces the old one only once it is stored. A removed card's files go after a minute, so Undo still finds them. At start, unfinished recordings become "The server restarted during the recording." and files without a card are swept.

Clips are neither synced nor backed up. `TodoProof.host` names the machine that has them; elsewhere the card says so. `GET /api/proofs/<todoId>/<proofId>/<file>` sits behind sign-in, takes fixed names only and answers ranges. Embeds and guests have no access.

## The card

`CardProof` shows the switch, the check result (`ChatMeta.check`) and `ProofPanel`. Approve is `todos:move` to Done and merges nothing. Send back (`proof:sendBack`) carries only the moment and the text: the server cuts the frame from the stored clip and sends both through the card's reply path, moving a Done card to In review first.

## Tests

`shared` and `frontend` `proof.test.ts`; `tests/core/proof/`; `tests/core/proof*.test.ts` for capture, watch and encoder; `proofChrome.test.ts` (project `backend-serial`, real Chrome and ffmpeg: secrets in text, in fields and flashed between checks, sign-in, other origins); `tests/http/proofs.test.ts`; `tests/rpc/proofHandlers.test.ts`; `npm run e2e:proof` ([E2E](e2e.md)).
