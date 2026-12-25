# Backup and restore

**Settings › Backup & restore (`core/backup/`, `shared/src/backup.ts`, `http/backup.ts`, `wiring/backup.ts`,
`rpc/handlers/backupHandlers.ts`, `components/BackupSettings.tsx`, `net/backup.ts`, `state/backup.ts`).** Download the
data folder and the Claude setup as one zip, and restore that zip on another server (or this one), for a move to another
machine or a copy kept somewhere safe. `npm run sync` stays the two-way merge between a PC and its VPS; a backup is a
one-way, whole-server copy.

**What it holds.** `backupScope.ts` is the one list both sides read:

- `data/<path>`: every file of the data folder except the top-level names `keptHere()` names: the sign-in (`auth.json`),
  push keys and devices, the lock and control socket, `audit/`, runtime state (`browsers/`, `browser-runtime/`,
  `browser-shots/`, `workflow-files/`, `desktops/`, `claude-tmp/`, `grok-guard/`, `pause-flags/`, `processes/`, `pack-stash/`), secrets
  and trust confirmed on this machine (`routine-hooks.json`, `workflow-hooks.json`, `protocol-launch.json`,
  `terminals.json` (the terminals on/off switch),
  `channel-tokens.json`, `web-pick.json` (paired Chromes, see [Chrome extension](chrome-extension.md)), `peers.json` and `peer-chats/` (see [Peer asks](peer-asks.md)), `teleport/` (see [Teleport](teleport.md)), `voice.json` and `jev.json` (both hold an OpenRouter key in plain text), `workflow-mail.json`), per-machine state (`channel-state.json`, `spend-caps.json`,
  `night-shift.json`, `remembering.json`, `quiet-summary.json` (its "last summary sent" mark; `quiet-hours.json`, the shared schedule, does go in the backup), `welcome-back.json` (the Welcome back card and its last-use stamp), the update files), the `usage-estimates.json` cache, a stray `vault.key*`, `*.pre-rename`, and the
  restore's own `restore/`, `restore-result.json` and `before-restore-*`. Names compare in any case: on a case-insensitive
  disk (a Mac) a backup's `Auth.json` would otherwise land on this server's `auth.json`. Links and special files are skipped (and a file
  swapped for a link after the walk is refused at open, `O_NOFOLLOW`). `vault.json` goes in sealed; the vault key never
  is in the data folder, so the zip never holds it.
- `claude/<path>`: from `~/.claude` (`CLAUDE_CONFIG_DIR` first) only `agents/`, `skills/` (not `synced/` or `.trash/`),
  `agent-memory/`, `projects/` (not `-tmp-*`), `file-history/` and `CLAUDE.md`, as `sync.mjs`'s `CLAUDE_DIRS`. Never
  `.credentials.json` or `settings.json`. Links here are followed (agents and skills are often links into a dotfiles
  repo); each real folder is walked once, so a loop ends.
- `zumibot-backup.json` first: `{format: 1, createdAt, version, home}`.

**Download.** `GET /api/backup/download` streams the zip as it walks (`writeBackup.ts`), with no length: the browser
saves it through a plain link (`download` names it in local time), so it never sits in the page; the desktop shell's
default download handler shows its save dialog. `X-Accel-Buffering: no` keeps nginx from spooling it. A failure after the
headers cuts the connection, so a broken zip never looks whole. Files are read as they are: stores write whole files by
rename, so each file is one complete version, though two files may be a moment apart.

**Zip format.** `zipWriter.ts` is a small streaming ZIP64 writer (every entry ZIP64, sizes in a data descriptor, deflate),
one file at a time with the output's backpressure, so a backup of any size never sits in memory, and a file that vanished
since the walk is skipped before its header is written. `packs/zipFormat.ts` is the in-memory one for small packs (no
ZIP64). Reading uses `yauzl` (`strictFileNames`, `validateEntrySizes`). `unzip -t` reads the output (a test checks it).

**Restore, before the restart.** `RestoreService`:

1. `backup:startRestore` makes `<data>/restore/<id>/upload.zip` and removes any other upload.
2. `POST /api/backup/upload?id=&offset=` appends one piece of at most 8 MiB (`RESTORE_CHUNK_BYTES`, under nginx's 26 MB
   body cap). An offset other than the server's size answers 409 with that size, so a piece sent twice or a lost answer
   goes on from there; 404 for an unknown upload, 507 with too little disk (256 MiB kept free), 413 past a piece. Pieces
   are appended one at a time.
3. `backup:inspect` checks and unpacks into `restore/<id>/stage/{data,claude}` before anything of this server is touched
   (`unpackBackup.ts`): the manifest must come first (a later `format` is "made by a newer ZumiBot"), the whole unpacked
   size must fit with the margin, and each entry goes through `stagePathOf`: no folder entries, no links (a Unix entry
   whose type is not a regular file), `safeRelPath`, and only `data/` outside `keptHere()` and `claude/` inside
   `claudeIncluded()`; anything else is skipped. A name twice is "damaged" (`wx`). The zip is removed either way; the
   summary (dates, version, counts, `sameHome`) is kept as `summary.json` and shown.
4. `backup:restore` asks first while replies run (`{busy}`, then `force`, as an update), writes `restore/pending.json`
   and relaunches 300 ms later: `cli.ts` stops the server and exits with `LOCAL_RESTART_EXIT` (75) in every mode, which the
   desktop shell, systemd (`Restart=on-failure`), Docker (`unless-stopped`) and launchd start again. A server nothing
   restarts applies it whenever it is next started.

Errors reach the tab as `BACKUP_TEXT` sentences only; any other failure is logged by code and shown as `serverFailed`,
never a path.

**Restore, at the next start (`applyRestore.ts`).** `startServer` calls `applyPendingRestore` right after taking the data
lock, before the desktop migration and any store. With `pending.json`, it first writes `restore/applying.json`, the
journal: the restore's id, the aside folder's name (`before-restore-<YYYYMMDD-HHMMSS>`, with `-<n>` added if that name is
taken, so a quick second start never reuses one) and the backup's top-level data names. Every step is safe to run again,
so a start that finds the journal (a crash, a kill, the desktop shell's start timeout) finishes the same restore:

- Data: every top-level entry not `keptHere()` moves into the aside folder (inside the data folder: the same disk, so
  renames, also on a Docker volume), then the staged entries move in. A name in the journal's list that is no longer in the
  stage is one this restore already moved in, so a second run leaves it. A name already in the aside folder is never
  overwritten: the move fails instead.
- On a failure there, the undo moves the restored entries back to the stage and this server's own back from the aside
  folder, and removes that folder only once it is empty (`rmdir`, never recursive). The result is `applyFailed`, or
  `undoFailed` with the folder named when something could not be moved back. This server's sign-in, audit log, push keys,
  channel tokens and other kept files are never moved, so a signed-in tab stays signed in.
- `~/.claude`: merged. Each backup file replaces the one at the same path, which first goes to the aside folder's
  `claude/<path>` (once: a second run keeps the first copy, this machine's own). A link to a file (agents and skills are
  often links into a dotfiles repo) is written through, so the link stays and its target gets the backup's text, the old
  text kept aside the same way. A folder where the backup has a file, a file that cannot be moved and a folder that cannot
  be read are counted, and the result says `claudeFailed` while still `ok`. Copy and delete across disks (`EXDEV`). Files
  only this machine has stay.
- `restore-result.json` (0600) holds `{id, at, ok, aside?, error?}`; then `restore/` (journal and pending included) is
  removed.

Without `pending.json` or a journal, `restore/` is removed: an upload a restart cut short is never resumed. The
`before-restore-*` folders are never removed by ZumiBot. A second `backup:inspect` of an upload still being unpacked is
refused, so two never share a stage.

**The page.** Download is a link. Restore: Choose backup… → upload with progress and Cancel → "Checking the backup…" →
the summary, a warning when the backup's home folder differs (chats keep absolute folders, and session logs live under
`~/.claude/projects/<folder as a name>`, so a chat resumes only where its folder exists) and what restore replaces →
Restore and restart (a confirm when replies run) → an overlay that polls `GET /api/backup/status` every 2 s and reloads
once the status names this restore (or no longer has one pending). After 90 s it says a server with no supervisor must be
started by hand. The page shows the last result from the same route.

**Not covered.** The vault key (copy it with `npm run sync`'s key step, or by hand), chats' folders and repos outside
`~/.claude`, and no path rewriting for another home folder.

**Tests.** `backend/tests/core/backup/backup.test.ts` (scope, round trip, `unzip -t`, links, refusals, traversal and kept
names in any case, pieces and offsets, busy and relaunch, apply with merge and aside, a crash resumed without a second swap,
a failed swap undone without deleting the aside folder, a linked agent written through, cleanup), `backend/tests/http/backup.test.ts`
(session, headers, pieces, status), `frontend/tests/backup.test.ts`, and `npm run e2e:backup` (two servers, through the
page).

`proofs/` is left out: clips stay on the machine that recorded them ([Proof Reel](proof-reel.md)).
