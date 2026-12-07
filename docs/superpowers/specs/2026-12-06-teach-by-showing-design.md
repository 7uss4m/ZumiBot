# Teach by showing (short design)

**Intent.** The user does a task once while sharing their screen and talking it through. ZumiBot keeps a few key frames and
what was said over each, and Zumi Bot turns them into a Claude Code skill or a workflow. The user opted out of the design
questions ("just dive in"), so every call below is the builder's.

**Goals.** One recording, any app on screen (not only the agent's browser). Output is a skill or a workflow, picked by the
user or by Zumi Bot. Reuse what exists: `getDisplayMedia` and the shell's picker (screen share), the transcription route
(voice input), attachments (chat send), `skill_save`/`workflow_save` (Zumi Bot).

**Non-goals.** No replay of desktop clicks (there is no desktop input recorder; browser recording stays the way for exact
web replay). No new store, no new MCP tool, no frame on the server outside the chat's own attachments.

**Anti-goals.** Capturing anything the user did not start: capture begins only from the Start click and the shell's
picker, shows a bar while it runs, and ends on Stop, Cancel, the browser's own stop or page close. Nothing leaves the page
before the user presses Send in the review.

## Approaches

1. **Frames as attachments of one Zumi Bot message (picked).** Key frames become the message's image attachments (at most
   `ATTACH_MAX_FILES` = 10), the narration per step is the message text, sent as Zumi Bot's `/learn-from-demo` command.
   Zero new backend plumbing; the frames are kept exactly like any image a user attaches.
2. A demo store plus `demo_get`/`demo_frame` automation tools. More frames, but a new data file, an IPC change to carry
   images, and a new retention rule.
3. Live: stream frames into a running Zumi Bot turn. Costly, and the model sees every frame.

## How it works

- **Start** from the command palette: **Teach by showing**. A small panel: what to make (Skill, Workflow, Let Zumi Bot
  choose), an optional name, Narrate with the mic (on when voice input is on). Start opens the screen picker.
- **Recording.** A bar shows time, steps (n/10), **Mark step**, **Stop**, **Cancel**. Every 500 ms a 32×18 grey sample is
  taken; a key frame is kept when the screen differs from the last key frame (mean change ≥ 12 of 255), has settled (two
  samples in a row differ by < 3) and 2 s have passed since the last one. Mark step keeps one now. The first frame is taken
  at start. Frames are JPEG 0.85, long edge at most 1600 px. At 10 steps auto capture stops; narration keeps adding to the
  last step. 15 minutes at most.
- **Narration.** One `MediaRecorder` segment per step: each key frame closes the segment before it, so step k holds what was
  said while step k's screen showed. After Stop each segment goes through `/api/voice/transcribe` in turn (clips under
  0.6 s skipped).
- **Review.** Each step: thumbnail, its narration (editable), Remove. Send to Zumi Bot stages the frames and sends
  `/learn-from-demo <kind> <name>` plus `Step n (image n): <narration>` lines to a new Zumi Bot chat, as a command pick.
- **Zumi Bot.** "Learning from a demo" section: read the steps against the images, generalise (values become parameters),
  ask one question only when the demo leaves the goal unclear, then `skill_save` or `workflow_save` (agent steps; a browser
  part may suggest recording it in the agent's browser for exact replay), and reply as for "Making a chat repeatable".

**Left to the builder.** Thresholds above may be tuned; pure parts live in `state/teach.ts` (tested), DOM in
`net/teachRecorder.ts`.
