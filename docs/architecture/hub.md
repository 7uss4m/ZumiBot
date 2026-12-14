# Primary peer (hub) board

**What it is.** One paired server of the user's own (the hub, usually the always-on VPS or office server) keeps the task board for a server that names it in Settings › Peers › **Primary peer (hub)** (usually a laptop in Local mode). While the hub is set and its Board module is on, every board call on the laptop goes to the hub, so both servers show one board. Cards can be given to the hub's agents (`helper@office` on the laptop) and to the laptop's own (`coder`), and each card's chat runs on the server that owns its agent. Phase 1 of `docs/superpowers/specs/2026-12-14-primary-peer-hub-design.md`; only the Board module is served (`HUB_SERVED`), the others show disabled.

**Not in it.** No chat, project, routine or memory sharing; no sync of `todos.json`; no board on two hubs. Comment `@mentions`, Night Shift, parallel attempts, autopilot, the PR mirror and watches stay on the server they run on (see Known limits).

## Choosing the hub

`peers.setHub(peerId | null, modules)` (`peers:setHub`, `PeersHub.tsx`) takes an outbound peer marked **This server is mine**. The handler checks the hub first (`HubClient.check` → `GET /api/peer/hub`) and refuses unless it reads `ok`: the hub must also hold this server as an inbound peer marked mine (else `notMine`), and run a version with `HUB_V` 1 (else `unsupported`). The choice is `hub: {peerId, modules}` in `peers.json` (next to the pairing it names, not in settings: it means nothing without it). It is dropped on load when it names no outbound peer, and cleared when that peer is removed or set to not mine. `PeersView.hub` (`HubView`) carries the setting, the live state (`off | ok | unreachable | notMine | unsupported | revoked`) and the label the hub holds this server under (`you`). `peers:changed` is pushed on every state change.

## Names

The hub stores names relative to itself: a plain name is a hub agent, `name@<label>` is an agent on the paired server it calls `<label>` (its inbound label). The laptop maps both ways (`hubToLocalName`, `localToHubName`, `hubItemToLocal`, `hubBoardToLocal` in `shared/src/hub.ts`): on the laptop the hub's `helper` reads `helper@office` and the hub's `coder@laptop` reads `coder`. Renaming the inbound peer on the hub moves its agents' names on the board (`TodoService.renamePeerLabel`, from `peers:updateInbound`).

`todos.assignees()` gives the laptop the hub agents it may assign: the hub's givable agents that were exposed to this server in the pairing (`HubOwner.assignees`), with color, icon and the hub's folder suggestion. The hub takes `name@<label>` as an assignee only for agents the laptop offered (`HubOwner.peerAgent`): the laptop's worker reports its givable agents on start (`hook` op `agents`, at most `HUB_CAPS.agentsMax`), kept in memory on the hub until the next report. A folder given with such a card is not checked on the hub.

## The hub routes (`http/peer.ts`)

Added to the peer API, same bearer token, limiter, budget and fixed error strings; open only to an inbound peer marked mine, any other gets 404 (as if absent). `HUB_V` is checked in the query (GET) or the body (POST). Bodies are capped at 1 MiB (`stage` at `ATTACH_MAX_BYTES`).

- `GET hub`: `HubInfo` (served modules, the label it holds the caller under).
- `POST todos/call`: one board method from `HUB_BOARD_METHODS` with at most 4 args, run through the same `todosHandlers` validators as RPC. Results are `{v, result}` or `{v, error}` (the hub's own sentence, passed through `hubErrorText`).
- `POST todos/agent`: an agent's board tool call or turn hook from a laptop chat (`HubAgentBody`, ops `tool | card | note | markSeen | settle | endTurn | agents`). The agent becomes `<agent>@<label>` and the turn `<peerId>:<turn>`; tool ops go through `parseTodoWire`; `get_files` and watches are refused (they stay local). The laptop sends the chat's link (`task`, `comments` todo ids), which `PeerChatLinks` turns into a pseudo `ChatMeta` for the hub's `TodoService` (LRU, 2000).
- `GET todos/tasks`: the cards given to the caller's agents and their outbox. `POST todos/tasks`: a task report (`started | running | ended`). `POST todos/tasks/ack`: outbox ids taken.
- `GET todos/changes?since&wait`: long-poll (≤ `HUB_CAPS.waitS`) on the board's change tick, with the hub's boot id; aborted when the socket closes.
- `GET todos/assignees`; `GET todos/files/<id>`: a card file; `POST todos/stage` (`X-File-Name`): a file the laptop attaches to a card edit.

## The laptop side

`HubClient` (`core/hub/hubClient.ts`) makes every call through `peerRequest` (8 MiB answers) and tracks the state; a 401 marks the outbound peer revoked. Errors are `HubError` with one sentence per state (`hubText`: "Hub (office) is unreachable.").

`hubRoutedHandlers` (`core/hub/hubBoard.ts`) wraps the RPC handlers while the Board is on: `todos:add/check/remove/restore/answer/reply/move/setPriority/comment/editComment/deleteComment/board/list/create/assign/edit` go to `todos/call`, with names mapped and staged files uploaded first. `todos:setNightAttempts` and `attempts:start/keep/cancel` refuse with `runsOnHub`: "That runs on the hub (office): open it there." `RoutedTodos` gives `ChatService` and the `zumibot_todos` bridge the same switch: a turn that starts while the Board is on keeps the hub for all its hooks; `note` fails soft (no note) when the hub is away; `get_files` fetches the hub's card files into local attachments first.

**The worker (`HubWorker`).** A laptop is not always on and answers 404 on peer routes, so it pulls: a loop long-polls `todos/changes` (backoff on failure; a new boot id re-sends the offered agents), then reads `todos/tasks` (serialized, 1 s gap):

- a To do card with no chat here: begin it as a local card's chat starts (agent and folder checked; on failure it comments on the card, moves it to New and does not retry until the card changes), report `started`, fetch its files, send the task message;
- a To do card whose chat is idle and was not sent to this turn: the continue message;
- a card moved to New or Done whose chat runs: stop it;
- outbox entries (answers and replies the user wrote on the card on the hub): sent into their chats, then acked.

Reports go one at a time, in order. A meta push with `inFlight` reports `running`; `onTurnEnd` reports `ended` (the hub runs `taskTurnEnded`: In review, Blocked or New). `onTurnEnd` fires before the turn's last meta pushes, so after it the chat's in-flight pushes are ignored until one reads idle.

## The hub side

`HubOwner` (`core/hub/hubOwner.ts`) serves the routes. A card for `name@<label>` gets no chat on the hub: `TaskCards.start` only sets its status, and `TodoTask.peer` records which peer's chat it is once `started` comes in (only for an assignee ending in that peer's label). Answers and replies on such a card go to `TodoItem.outbox` (at most 50, dropped when the task does); `restart` and night attempts refuse. Card files a laptop chat links (`/api/attachments/chat/todos/<id>`) are proxied from the hub (inline only for png, jpeg, gif and webp, `nosniff`).

## Wiring

`wireHubEarly` (before `wireTodos`: the client, links, `boardChanged`) and `wireHubLate` (after the handlers: owner, worker, assignees, `peerAgent`, the first check), in `src/wiring/hub.ts`. Cleanup: `hubWorker` (async) before `hub`. See [Wiring](wiring.md).

## Known limits

- Comment `@mentions` resolve on the hub only (laptop agents are not asked from a comment).
- The laptop's own `todos.json` is frozen while the Board is on: reminders' card sweep and `#` card references read it, not the hub.
- Night Shift, attempts, autopilot and the PR mirror run on the hub's own cards; the laptop refuses them.
- Watches stay local; `get_files` from a hub card copies the files.
- The hub forgets what the laptop offers on restart until the laptop reports again (its worker does on the next boot id).
- The laptop's inbound label on the hub is what it called itself when pairing (often its host name).

## Tests

`shared/tests/hub.test.ts` (validators, name mapping, outbox); `backend/tests/core/hub/hub.test.ts` (a real hub over loopback with `ZUMIBOT_TEST_PEER_HTTP=1`: state, revoked, routed calls, assignees, peer cards, the worker's begin, continue, stop, outbox and turn reports, a stale meta push); `backend/tests/rpc/peersHub.test.ts` (`peers:setHub`); frontend `boardAgents`, `peersForm`. **`npm run e2e:hub`** (`e2e/hub.e2e.mjs`, builds first; fake claude only): B in VPS mode is the hub, A in Local mode; A pairs and sets B as its hub; a card added on A is stored on B only; a card A gives its own `coder` is pulled and run in A's chat and reaches In review on B; a card for `helper@b` runs in B's chat; night attempts on A are refused; with B stopped A reads "Hub (b) is unreachable." See [E2E](e2e.md).
