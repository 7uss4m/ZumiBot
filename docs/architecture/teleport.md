# Teleport: moving a chat to another server and back

**What it is.** A single chat moves between two paired servers ([Peer asks](peer-asks.md)) with its messages, versions, side questions, whiteboard, attachments, file snapshots, Claude session files, git worktree and uncommitted changes, and the agent carries on there. It comes back the same way. The chat id is the same on both, and only one copy can be used at a time. It moves **between turns only**: a running or waiting chat is refused (`teleportRefusal`).

**Not in it.** Rooms, chats owned by something else (workflows, asks, website, channels, invites, attempts, Autopilot), Zumi Bot, processes and terminals (they end, and the check says so), remembered approvals and allow rules (the other machine asks again), content of submodules, nested repositories and Git LFS.

## Code

| Where | What |
|---|---|
| `shared/src/teleport.ts` | Mark, facts, report, wire checks (exact keys), `teleportRefusal`, `CARRIED_KEYS`, fixed problem texts |
| `core/teleport/courier.ts` | One chat on this machine: facts, judge, lock, pack, place, undo, unlock. Both halves use it |
| `core/teleport/driver.ts` | The calling half: move out, bring back, cancel, recovery, watching for offers |
| `core/teleport/owner.ts` | The answering half: what a peer's calls may do |
| `core/teleport/transfers.ts` | One record and one file per transfer in `<data>/teleport/`, with phases that only move forward |
| `core/teleport/{folder,place}.ts` | Capture a folder without touching it; put one down without overwriting anything |
| `core/teleport/{package,sessions,checks}.ts` | The zip, the session files, the check rules |
| `core/teleport/teleportService.ts` | What the page calls (`teleport:*`), both halves as one |
| `http/peerTeleport.ts`, `wiring/teleport.ts`, `rpc/handlers/teleportHandlers.ts` | Routes, wiring, RPC |
| `frontend/src/state/teleport.ts`, `useTeleport.ts`, `Teleport{Dialog,Bar}.tsx` | All wording and view logic; progress; the dialog, bar, offer line and chip |

## Who calls whom

Pairing has a direction, and a Local server cannot be called at all. So the server holding the **outbound** record (the driver) does the calling both ways: it pushes a chat out, and pulls one back. A server that only has an **inbound** record of the other can only **offer** a chat (`offered`): it stays usable, and the driver's held `GET offers` (25 s) picks it up when it is online.

**Permission.** `teleport` on each peer record, off by default, only with `mine`, and turned off with it.

- Inbound, **May move chats here and back**: that server may use the teleport routes. It lets it put files here that agents then run, so it is as strong as access to the machine's chats.
- Outbound, **Chats there may move here**: offered chats that were born there may be collected. Our own chats may always come home.

## The mark

`ChatMeta.teleport` is per machine: never sent, never synced.

| State | Usable here | Meaning |
|---|---|---|
| `offered` | yes | waits for the other server to collect it |
| `moving` | no | on its way |
| `unsure` | no | the last answer was lost; asked again with backoff and at start |
| `away` | no | lives on `peer`; `home` is the folder as it was |
| `here` | yes | came from `peer`. A chat that is back home has no mark |

`ChatMeta.teleportId` is the last transfer that placed the chat, and `movedNote` tells the next turn's prompt once that the folder changed. Every way to start work on a chat checks `isLocked`; the backstop is `ChatStore.updateLocked`. The lock is taken in `TaskQueue.exclusive`, so no turn slips in between.

A new `ChatMeta` field does not travel until it is in `CARRIED_KEYS`; `shared/tests/teleport.test.ts` fails until the choice is made.

## Never two live copies

The receiver goes live only after it holds and verified everything. The sender is unlocked only when the receiver surely is not live.

- **Out** (`push` here, `take` there): packing (checks, lock, capture, send in 8 MiB pieces, capture again and compare) → `committed` → away. Up to `committed` a failure unlocks. After it, only the other server's answer counts: `done` or `cancelled`. No answer is `unsure`.
- **Back** (`pull` here, `give` there): receiving → claiming → placing → ack. `claim` is where the sender gives up unlocking by itself: until then an idle transfer expires after 15 minutes and its chat unlocks; after it the sender waits for `ack` or for `DELETE`. `release` repeats a `DELETE` until it is heard.
- Both sides go on from their records after a restart (`recover`). Until `transfers.load()` is done the routes answer 503 and the RPCs refuse: a call answered before that could decide a transfer wrongly.
- Every call can be repeated with the same result.

**Unlock here** is for a server that is gone. It may leave two versions, and says so. A later move of the other copy is refused when this one has messages it lacks (`newer`).

## The folder

**Capture** uses a copy of the index and a temp object folder, so the user's index, branch, files and objects are untouched. It packs a commit for the index and one for the working tree, without what the other side already has.

**Placing** is in place only when the chat comes home and the folder is exactly as it left it, no other live chat runs there, and the branch only moved forward. Otherwise it makes a worktree beside the repository, and the notice says why. Nothing is overwritten: an ignored file that differs is left and named.

The repository there is found by the chat's own copy, the same path under home, or a folder a chat there uses, and it must share a root commit. If none does, the user types its folder.

Ignored files (`.env`) are listed by name and size and travel only when ticked. Vault items never travel; the check names those the agent will miss.

## The check

The receiver judges the sender's facts (names only, never values). **Blocks**: no repository, newer messages there, running there, version, disk. **Warnings**: agent, CLI (missing or signed out), programs the chat used that are not on `PATH`, vault items, MCP servers, skills, `node_modules`, LFS, submodules, nested repositories, a new session, files that stay, processes that end. An unknown answer (the loadout took over 15 s) gives no warning. For an offer the other server checks when it collects, and the page says so.

A chat on an engine other than Claude, or whose session file is gone, starts a new session from its visible messages.

## Peer routes

Under `/api/peer/teleport/`, with the peer's token, rate limits and exact keys (`v: TELEPORT_V`): `POST check`, `POST facts`, `POST pack`, `GET offers?wait=`, `POST offers/<chatId>/problem`, and per transfer `PUT` and `GET <id>/part?offset=`, `POST <id>/commit`, `POST <id>/claim`, `POST <id>/ack`, `GET <id>?wait=`, `DELETE <id>`. Without the permission: 403. A peer sees only its own transfers, and may take only a chat that came from it or is offered to it. Problems cross as keys of `TELEPORT_PROBLEMS`, never as text. Each placed or packed chat writes an audit record (`PeerTeleport`: peer and chat id only).

## Page

The header's globe (shown when a paired server is `mine`), the chat's row menu and the "from <server>" chip open the dialog. A locked chat has `TeleportBar` in the composer's place. Progress is the event `teleport:progress`; how a move ends is the chat's mark, so a page that missed events is still right. On the side that can only offer, an away chat cannot be fetched: its bar says to move it from the other server.

## Sync and backup

`npm run sync -- --with-chats` joins chats by id. `mergeChats` returns one index per machine (`chats`, `vpsIndex`) when a chat has a mark: the mark, `teleportId`, `movedNote`, `cwd` and `worktree` stay with their machine. When exactly one side is locked, the other side's messages win whole. A locked chat only one side has is not copied over. `<data>/teleport/` is in `LOCAL_ONLY_EXCLUDES` and in no backup.

## Tests

`tests/core/teleport/teleport.test.ts` runs two real machines over loopback HTTP (`twoServers.ts`) and loses every request and every answer in turn, both ways, with restarts. `npm run e2e:teleport` does the round trip in two browsers.
