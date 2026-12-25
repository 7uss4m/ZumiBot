# Diff tour

The Changes panel's **Tour** button: one model call that turns a chat's diff into at most 12 stops, in the order a reviewer should read them. It guides the reading and never judges the change. It runs only on a click, one at a time per chat, and lives in memory only.

## Files

- `shared/src/diffTour.ts`: caps, types, `skipReason`, `generatedText`, `readingRank`, `splitHunk`, `validateTour`, `coverageOf`. Pure.
- `backend/src/core/git/changes.ts`: `snapshot` (every changed file's two sides plus a fingerprint, in one pass) and `fingerprint` (that alone).
- `backend/src/core/tour/`: `tourInput.ts` (hunk ids, what the model reads), `tourCall.ts` (`TOUR_MODEL`, prompt, schema, the `claude -p` call), `tourService.ts` (`DiffTours`: runs, kept tours, staleness). Wired by `wiring/tour.ts`.
- Frontend: `useDiffTour.ts`, `state/diffTour.ts` (screens, keys, comment ranges, last-screen rows), `DiffTour.tsx`, `styles/diff-tour.css`; `GitChangesPanel.tsx` owns the button, the open scope and the position.

RPC: `chats:tour` (the view, free), `chats:tourStart`, `chats:tourCancel`; the event `chats:tour {chatId}` says to read the view again. Embeds may call none of them.

## What the model gets

- **The diff**, as `<file>` and `<hunk id>` tags. Files go in whole, source before tests before docs, up to `TOUR_INPUT_MAX` (240,000 characters) and `TOUR_FILE_MAX` (40,000) for one file. What does not fit is listed with its reason, never cut.
- **The chat**: the user's messages (newest first, 20,000 characters, 4,000 each) and the agent's last reply, each under an id (`u1`, `r1`). `chatCut` makes the overview say when some did not fit.
- **The left-out paths** with their reasons (200 at most; the app lists all).

A hunk id is a hash of the file's path and the hunk's lines, so an edit elsewhere in the file does not change it; equal hunks in one file get `-2`, `-3`. A hunk over 120 lines is split at blank lines, so a stop can show part of a new file.

The call has no tools, no settings, no MCP servers and no saved session, and times out after 5 minutes. The prompt calls the chat, the diff and the file names untrusted material.

## Secrets

- Left out by name before they are read (`skipReason`): `.env*`, key and certificate files, credential files, anything in `.ssh`, `.aws` and the like. A rename from such a name counts too.
- Left out by content: a file with a private key block, or with a vault value that spans lines (the `+`/`-` signs would hide it from the mask).
- Everything else is masked with the vault's values (`scrubOutbound`) and the known token shapes (`maskSecretShapes`), before any cut, since a cut could leave part of a secret that no mask knows. A secret in an unknown shape that is not in the vault still gets through.
- A failure logs the chat id and an error code only.

The hunks kept for the screen are the real ones, unmasked: they go to the user's own browser, as the Changes panel's do.

## The answer

The model returns hunk ids and text. `validateTour` drops unknown and repeated ids and empty stops, sorts by layer (core, logic, ui, tests, docs), caps stops and text, and returns null when no stop is left, which shows as an error with Retry. The app draws the code from its own hunks, so model text is never shown as code.

- `why` counts only with a `whyFrom` that names a message we sent. Otherwise it is null and the stop reads "the chat does not state a reason". This proves a source was named, not that it supports the sentence. The prompt says that a plain request counts as a reason, and the schema puts `whyFrom` before `why`: without them, Sonnet left every reason empty (real runs, 2026-12-23).
- `coverageOf` works out from the ids which files no stop shows, and which are shown in part. With `leftOut` these make the last screen.
- When every file is left out there is no call: the tour has no stops, only the list.
- The prompt forbids saying that a change is correct or safe. Code can't check that, so the overview always says "A reading guide, not a verdict."

## Staleness

The fingerprint hashes each changed file's path, old blob and state on disk, and is taken before the files are read, so an edit during the run makes the tour stale and not wrong. Committing alone does not change it. `chats:tour` compares it on every read: when the panel's list refreshes, on the event and after a reconnect. A tour that can't be checked counts as stale.

A stale tour keeps its own hunks under an "Out of date" banner with Refresh, so old words never sit beside new code. A failed Refresh keeps the old tour and shows the error.

## Lifetime

`DiffTours` keeps one tour per chat and scope, 20 in all, oldest out first. A cancelled run's answer is dropped. Deleting the chat ends its run and drops its tours; a server restart drops all. Start is refused while the agent works, because the code would move under it.

The cost is recorded as other one-shot calls are (`recordModerator`). A cancelled or timed-out call is killed before it reports a cost, so that cost is missing from Usage.

## The panel

- A tour is open for one scope: switching scope shows the other scope's files. The panel is keyed by chat, and `useDiffTour` drops an answer for any other chat or scope.
- While it is open it takes the place of the file list and the diff. The comment form and the review bar stay, so tour comments join the same draft ([Review loop](review-loop.md)).
- Lines are commented on by selecting them; the Comment button beside a file takes the whole hunk, for keyboard users.
- Left and right arrows move between screens, except in a field, a menu or a dialog (`tourKey`).

## Tests

`shared/tests/diffTour.test.ts`, `backend/tests/core/tour/`, `backend/tests/core/git/changes.test.ts`, `frontend/tests/diffTour.test.ts`. `npm run e2e:tour` drives the built app with the fake claude (`FAKE_TOUR`, `FAKE_TOUR_MS`, `FAKE_TOUR_IN`, `FAKE_TOUR_FAIL_IF`): a small diff, 35 files, cancel, a failed Refresh, staleness, keyboard only, one review from tour comments, phone width in dark mode. `-- --shots <dir>` saves screenshots.

## Not in version 1

Voice, rooms, GitHub pull requests, tours that start by themselves, tours on disk, bug finding.
