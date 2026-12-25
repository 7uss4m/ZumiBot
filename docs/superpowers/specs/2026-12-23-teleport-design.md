# Teleport: move a chat to another server and back

Date: 2026-12-23. Status: approved in conversation (design summary, "Build it"). Items marked (call) are the author's.

## Intent

The user closes the laptop and wants one chat to carry on elsewhere. **Move to <server>** takes the chat, its worktree and its unsaved changes to a paired server, where the agent carries on. **Bring back** does the same the other way. The user runs a PC (Local mode), a Mac and a VPS (both `vps` mode, on https origins).

## Goals

- Move one single chat between two paired servers, only between turns, and back.
- After a move the chat behaves as it did: same transcript, same Claude session, same branch, same staged / unstaged / untracked state, same attachments, side questions, Edit/Resend/Fork points, model, mode and effort.
- Show what the other machine lacks (repo, agent, CLI, tools, vault items, dependencies) before anything moves.
- At any moment at most one server can run a turn in the chat. A failed or cut move never loses work and leaves a usable chat.
- Works from any browser or phone, not only the desktop app; no server restart; no ssh.

## Non-goals (first version)

Moving a running turn; rooms; chats owned by something else (asked, website, channel, invite, Autopilot, a card's parallel attempt, a workflow's); running processes, terminals, browser or desktop state; installing anything on the other machine; copying agents (that is `npm run sync`); moving a chat between two people's servers.

## Anti-goals

- A paired server that the owner did not give the new permission can place or read a chat.
- A secret file is copied without the user ticking it by name.
- A file in a folder the user works in is overwritten when that folder changed since the chat left.
- Two live copies of one chat.

## Constraints

- A Local server answers no `/api/peer/` route and has no public address. The server holding the **outbound** pairing always drives, in both directions. "Never calls back" stays true.
- Request bodies pass proxies with a 26 MB cap, so a package travels in pieces of at most 8 MiB with an offset (as `restore` does).
- Peer rules stay: https only, pinned address, no redirects, bearer only, fixed error bodies, no path or token in a log. `PEER_V` is **not** bumped; Teleport has its own `TELEPORT_V` in its bodies, so an older peer answers 404 and reads as "Update ZumiBot on <label> to move chats there."
- No new dependencies. `BUDGET_PER_MIN` (300) is kept: pieces and long-polls stay under it.

## Approaches

1. **Paired peers (picked).** Reuses pairing, tokens and transport; works from a phone; needs a new permission because a moved chat runs with the agent's own access.
2. **Desktop shell relay.** No pairing needed, but only while the desktop app runs, and all bytes go through the shell. Fails from a phone.
3. **Full sync.** Already carries chats, but moves everything, restarts the server and never carries uncommitted work.

Checked before building: `claude -p --resume <id>` works on a session file copied into another folder's project directory; the context is kept and the new folder is used (Claude Code 2.1.353).

## Permission

`teleport: boolean`, off by default, on both peer records:

- **Inbound** (the owner's side): "May move chats here and back". Lets that server place chats here, read back chats it placed or that were offered to it, and run the checks. Shown and accepted only while `mine` is on; turning `mine` off turns it off. Without it every teleport route answers 403 `{"error":"Not allowed"}` (added to the fixed list).
- **Outbound** (the driver's side): "Chats there may move here". Needed only to auto-collect a chat **born on** the other server and offered to us. Our own chats, which we sent there, may always come back. Also needs `mine`.

An outbound peer must be `mine` to be a target.

## The mark

`ChatMeta.teleport?: TeleportMark`, per machine, never sent and never synced:

```ts
interface TeleportMark {
  state: 'offered' | 'moving' | 'unsure' | 'away' | 'here'
  id: string              // transfer id (uuid)
  peer: { id: string; label: string; url: string | null; dir: 'out' | 'in' } // dir: which of our peer records it is
  at: number
  home?: FolderState      // away/moving: the folder as it was when the chat left
  ignored?: string[]      // offered: the ignored files the user ticked
  problem?: string        // offered: why the last collection did not happen (fixed sentence)
}
interface FolderState { head: string | null; branch: string | null; index: string; tree: string; root: string }
```

- `offered`: still usable here; the other server collects it once it is online and the chat is idle.
- `moving`: locked; a transfer is on its way.
- `unsure`: locked; the last step's answer was lost. Asked again until known.
- `away`: locked; it lives on `peer`.
- `here`: usable; it came from `peer` (the user can move it back; for the note in the UI). A chat that returns home has no mark.

**Lock.** `moving`, `unsure` and `away` refuse every turn. The backstop is `ChatStore.updateLocked`: a patch with `inFlight: true` on a locked chat throws `TELEPORT_TEXT.locked`. In front of it: `writable()` in the chat handlers, and `TaskQueue`'s submit, rerun, switchVersion, compact, sendTask, resumePaused and pump, under the per-chat lock. Side questions, terminals, Run button, `/later`, check, goal, revert/restore of files, and processes started by the user are refused too. Reading, exporting, searching, renaming, archiving, deleting stay. Deleting an `away` chat asks nothing new and leaves the other copy alone.

Taking the lock happens inside `TaskQueue` (`exclusive(chatId, fn)`): under the per-chat lock, refuse if busy, then run `fn`, which writes the mark with `patchInPlace`. So no turn can slip between check and mark.

**The same chat id on both servers.** Links, items, attachments and session stamps keep working, and a return replaces the copy in place.

## What may move (`teleportRefusal(meta)`, pure, shared)

Refused with a fixed sentence: rooms; `asked`, `embed`, `channel`, `invite`, `autopilot`, `attempt`, `workflow`, `workflowTest`, `cardComments`; Zumi Bot; running or compacting; paused; queued tasks, unread steers, waiting `/later`s; a usage-limit wait; a running goal; already locked. Also refused by the service: an unmerged index, or a merge, rebase, cherry-pick, revert or bisect in progress.

## The package

One zip (`ZipWriter`, read with yauzl through a shared safe unpacker), in `<data>/teleport/<id>/` (0700, files 0600, swept at start and after use; in `keptHere()` and sync's `LOCAL_ONLY_EXCLUDES`):

- `teleport.json` first: `{v, id, from: {serverId, label}, chat, folder, version}`.
- `chat/items.json`, `versions.json`, `btw.json`, `dispatch.json`, `whiteboard.json` (those that exist).
- `attachments/…`, `snapshots/…`: the chat's own folders.
- `sessions/<sessionId>.jsonl` and `sessions/<sessionId>/…`: every Claude session named by the chat, its items' stamps or its versions, found in `<claudeDir>/projects/*/`. So Edit, Resend and Fork still cut at old points.
- `git/objects.pack`: what the target lacks. `ignored/<path>`: ticked files only.

`chat` is an allow-list of meta: agentName, title, titlePending, createdAt, updatedAt, reactions, sessionId, sessionEngine, next, compact, context, model, modelByHand, permissionMode, effort, handoff, muted, voice, forkedFrom, suggested, coach, check, replyAt, seenAt, pr. Never allowRules, "Allow for this chat" keys or remembered approvals: the other machine asks again. A field added to `ChatMeta` later does not travel until listed; a test names every key of `ChatMeta` as carried, kept or refused, so adding one forces the choice.

A chat whose engine is not Claude (or `sessionEngine` is set) travels with `sessionId: null` and `next: {seed: true}`: it restarts from the visible history. The dialog says so.

**Paths.** Tool items name absolute paths under the old root. On arrival every string in `tool` items (and a notice's `changes`) equal to the old root or starting with it plus a separator is rewritten to the new root, so Files, Restore and links work. Message text and session files stay as they are (a rewritten session would break signed thinking and the cache). Instead a `moved` notice is appended, and the next turn's prompt opens once with a note: the chat now runs on another machine, the folder was X and is now Y, use Y for every earlier path, and processes started before are not running here. `ChatMeta.movedNote?: {from: string; to: string}` holds it until a turn has started, as `lost` does.

## The folder

Three kinds, decided on the source: `repo` (git), `scratch` (a chat's own fresh folder, not in a repo), `none` (anything else: files stay, the dialog says so; the target uses the same path relative to home if it is a folder, else a fresh one).

**Capture** never touches the user's index, branch, working files or object store. With `GIT_OBJECT_DIRECTORY` set to a temp folder, `GIT_ALTERNATE_OBJECT_DIRECTORIES` to the repo's objects and `GIT_INDEX_FILE` to a copy of the index: `write-tree` gives the index tree; `add -A` then `write-tree` gives the working tree (ZumiBot's `node_modules` links left out). `commit-tree` twice with a fixed identity, dates and `-c commit.gpgSign=false` makes `I` (parent HEAD, or none in an empty repo) and `W` (parent `I`). Hooks never run. `pack-objects --revs --stdout` packs `W` minus the commits the target has. A scratch folder is captured the same way with a temp `GIT_DIR` and no parent.

The capture is taken after the lock and compared with a second capture just before the source is told to commit to the move: if the folder changed meanwhile (the user edited it), the move stops with "Files changed while the chat was moving. Try again."

**Which commits the target has.** The source sends up to 1 000 recent shas of HEAD, the worktree's base and the root commits; the target answers the ones it has as commits. Its repo is found by: an explicit folder the user typed; the chat's own local copy; the same path relative to home; then the tops of folders its chats use. A candidate counts when it shares a root commit or holds one of the sent commits.

**Placing** (one function for both directions):

1. Objects go in with `index-pack --stdin --fix-thin`; then `rev-list --objects --quiet W --not --all` must pass, or the move fails as "history incomplete".
2. **In place**, when this server holds the chat as `away`/`moving` with a `home`, that folder still exists, a fresh capture equals `home` exactly (head, branch, index tree, work tree), no other live chat runs in it, and the incoming head descends from `home.head`: `read-tree -m -u <old W tree> <new W tree>` from an index set to the old tree, then the branch ref moves with `update-ref <new> <old>`, then `read-tree <new index tree>` and `update-index -q --refresh`. The index file is backed up first and put back on failure.
3. **Otherwise a worktree** through `WorktreeService` (`<top>-<slug>`, never `--force`): the incoming branch's own name when it is free or an ancestor of the incoming head and checked out nowhere (and starts with `zumibot/` or was a worktree chat's); else `zumibot/<slug>`. Then working tree and index as above. The user's own checkout and branch are never touched.
4. Scratch: in place under rule 2's equality, else a fresh scratch folder.

Coming home, a branch we made only for the trip maps back to `home.branch`. When rule 2 fails at home the `moved` notice says "Your folder changed while the chat was away, so it came back in its own worktree: <path>. Nothing was overwritten."

Ticked ignored files are written only where nothing is there or the bytes are equal; one that differs is left and named in the notice ("kept this server's own .env"). Parents are real folders inside the root, never through a link.

Submodules and nested repositories: their content does not travel; Git LFS content does not either. The dialog warns.

## Checks (before a move)

`TeleportReport = { blocks: CheckLine[]; warnings: CheckLine[]; folder: string | null; needsFolder?: true; bytes }`. Lines are typed (`{kind, name?}`), worded on the page. Run on the target, from facts the source sends (names only, never values):

- **Blocks:** no matching repo (with a box to type the folder on that server); this chat has its own newer messages there; the chat is running there; another ZumiBot Teleport version; too little disk.
- **Warnings:** agent missing or fails to load; the agent's CLI missing or signed out; programs the chat ran in Bash (first word of each command, at most 40, minus shell builtins) not found on the target's PATH; vault items granted to the agent on the source but not on the target (names); MCP servers and skills of the agent missing there; `node_modules` present on the source and absent there; LFS, submodules, nested repos; history restart for other engines; processes and terminals that will stop (count).
- **Ignored files:** listed from the source with sizes, caches left out (`isCachePath`), regular files up to 5 MiB, at most 200, each with a box, all unticked.

A blocked move cannot be forced. Warnings need no extra click beyond **Move**.

## Moving out (the driver sends)

1. `check` as above. 2. Lock (`moving`, with `home`). 3. Build the package. 4. Send pieces. 5. Second capture. 6. `commit` with the package's sha256: the target checks, places the folder, writes the chat with mark `here`, then answers. 7. The source marks `away`, ends the chat's processes and terminals. The worktree folder stays.

`commit` starts work on the target and is polled. It is idempotent by transfer id: the target's chat holds the id in its mark, so a lost answer is asked again. On any failure before `commit` the source unlocks. After `commit` was sent, the source learns the truth with `DELETE <id>`: the target either cancels it for good (and refuses a later commit for that id) or answers `done`. Unreachable: `unsure`, asked again with backoff and at start.

## Bringing back (the driver collects)

1. The driver asks the owner to `pack` the chat (its id, the commits we have, the ticked files). The owner locks it (`moving`), builds the package and answers when ready. 2. Checks run on the driver from the facts in the answer. 3. Pieces are read, verified, placed. 4. The driver's chat is usable; `ack` makes the owner's copy `away`. Until `ack` arrives the owner stays locked; the driver keeps the pending ack in its mark-side file and repeats it. Cancel before placing unlocks the owner.

So in both directions the receiver is live only after it holds everything, and the sender is unlocked only when the receiver surely is not.

**From the owner's page.** An `in` peer cannot be called, so **Move to <label>** there stores `offered`. The driver long-polls `offers` (25 s) for each outbound `mine` peer while it has a chat away there or its outbound `teleport` is on, collects what it may, and reports a problem back as a fixed key, which the owner's chat shows. **Cancel** removes the offer.

**Take it back by force.** An `away` or `unsure` chat has **Unlock here…** for a server that is gone. It warns that work done there stays there and may leave two versions. A forced chat has no mark; a later collection of the other copy is refused by the "own newer messages" rule.

## Peer API (under `/api/peer/teleport/`, bearer, exact keys, `v: TELEPORT_V`)

`POST check` · `POST facts` (what a chat there needs, before it comes back) · `PUT <id>/part?offset=` (raw, ≤ 8 MiB, 409 with the size) · `POST <id>/commit` · `GET <id>?wait=` · `DELETE <id>` · `POST pack` · `GET <id>/part?offset=` · `POST <id>/claim` (from here the owner no longer unlocks by itself) · `POST <id>/ack` · `GET offers?wait=` · `POST offers/<chatId>/problem`. A peer sees only its own transfers, and may `pack` only a chat whose mark names it: `here` from it, or `offered` to it. One transfer at a time per peer (429). A transfer idle for 15 minutes is dropped, and its chat unlocked unless placing finished. Each placed or packed chat writes an audit record (`PeerTeleport`, peer and chat id only).

## UI

- Chat row menu (**Move to another server…**) and a globe in the chat header, shown when a paired server is `mine`. Dialog: server choice (with state), the check result, ignored files with boxes, **Move**. No paired server: one line and a button to Settings › Peers.
- In a locked chat a bar takes the composer's place, like the asked bar: "This chat is on VPS." **Open there** (when the peer has a url) · **Bring back**; while moving, the step and a progress bar with **Cancel** (until commit); `unsure`: "Checking whether VPS has this chat…"; **Unlock here…** in a menu.
- An offered chat keeps its composer, with a chip "Moves to PC when it is online" · **Cancel**.
- Sidebar rows of `away` chats show the server's label. The chip after the folder chip shows "from PC" on a `here` chat.
- Settings › Peers: the two switches.

## Sync

`npm run sync -- --with-chats` joins chats by id. The mark never crosses. When exactly one side is locked (`away`, `moving`, `unsure`), the **other** side's chat, items and versions win whole on both, and the locked side keeps its own mark, cwd, worktree and movedNote. When a side holds `here`, each side keeps its own cwd and worktree. Two unlocked copies join as today.

## Left to the builder

File split inside `core/teleport/`, exact wording of fixed sentences, polling backoff, progress event shape.
