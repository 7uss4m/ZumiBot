# Primary peer (hub) board

**What it is.** One paired server of the user's own (the hub, usually the always-on VPS or office server) keeps the task board for a server that names it in Settings › Peers › **Primary peer (hub)** (usually a laptop in Local mode). While the hub is set and its Board module is on, every board call on the laptop goes to the hub, so both servers show one board. Cards can be given to the hub's agents (`helper@office` on the laptop) and to the laptop's own (`coder`), and each card's chat runs on the server that owns its agent. Phases 1–4 of `docs/superpowers/specs/2026-12-14-primary-peer-hub-design.md`; every module is served (`HUB_SERVED`). `peers:setHub` switches off any module the hub did not list at its check (`HubClient.served`), so an older hub keeps those here.

**Not in it.** No chat, project, routine or memory sharing; no sync of `todos.json`; no board on two hubs. Comment `@mentions`, parallel attempts, autopilot, the PR mirror and watches stay on the server they run on (see Known limits).

## Choosing the hub

`peers.setHub(peerId | null, modules)` (`PeersHub.tsx`) takes an outbound peer marked **This server is mine**. The handler checks the hub first (`HubClient.check` → `GET /api/peer/hub`) and refuses unless it reads `ok`: the hub must also hold this server as an inbound peer marked mine (else `notMine`), and run a version with `HUB_V` 1 (else `unsupported`). The choice is `hub: {peerId, modules}` in `peers.json`, beside the pairing it names. It is dropped on load when it names no outbound peer, and cleared when that peer is removed or set to not mine. `PeersView.hub` (`HubView`) carries it, the live state (`off | ok | unreachable | notMine | unsupported | revoked`) and `you` (this server's label there). `peers:changed` is pushed on every state change.

## Names

The hub stores names relative to itself: a plain name is a hub agent, `name@<label>` is an agent on the paired server it calls `<label>` (its inbound label). The laptop maps both ways (`shared/src/hub.ts`): on the laptop the hub's `helper` reads `helper@office` and the hub's `coder@laptop` reads `coder`. Renaming the inbound peer on the hub moves its agents' names on the board (`TodoService.renamePeerLabel`, from `peers:updateInbound`).

`todos.assignees()` gives the laptop the hub agents it may assign: the hub's givable agents that were exposed to this server in the pairing (`HubOwner.assignees`), with the hub's folder suggestion. The hub takes `name@<label>` as an assignee only for agents the laptop offered (`HubOwner.peerAgent`): the laptop's worker reports its givable agents on start (`hook` op `agents`, at most `HUB_CAPS.agentsMax`), kept in memory on the hub until the next report. A folder given with such a card is not checked on the hub.

## The hub routes (`http/peer.ts`)

Added to the peer API, same bearer token, limiter, budget and fixed error strings; open only to an inbound peer marked mine, any other gets 404 (as if absent). `HUB_V` is checked in the query (GET) or the body (POST). Bodies are capped at 1 MiB (`stage` at `ATTACH_MAX_BYTES`).

- `GET hub`: `HubInfo` (served modules, the label it holds the caller under).
- `POST todos/call`: one board method from `HUB_BOARD_METHODS` with at most 4 args, run through the same `todosHandlers` validators as RPC. Results are `{v, result}` or `{v, error}` (`hubErrorText`).
- `POST todos/agent`: an agent's board tool call or turn hook from a laptop chat (`HubAgentBody`, ops `tool | card | note | markSeen | settle | endTurn | agents`). The agent becomes `<agent>@<label>` and the turn `<peerId>:<turn>`; tool ops go through `parseTodoWire`; `get_files` and watches are refused (they stay local). The chat's link (`task`, `comments`) becomes a pseudo `ChatMeta` there (`PeerChatLinks`, LRU 2000).
- `GET todos/tasks`: the cards given to the caller's agents and their outbox. `POST todos/tasks`: a task report (`started | running | ended`). `POST todos/tasks/ack`: outbox ids taken.
- `GET todos/changes?since&wait`: long-poll (≤ `HUB_CAPS.waitS`) on the board's change tick, with the hub's boot id; aborted when the socket closes.
- `GET todos/assignees`; `GET todos/files/<id>`: a card file; `POST todos/stage` (`X-File-Name`): a file the laptop attaches to a card edit.
- `routines/{call,jobs,take,report}`, `workflows/{call,jobs,take,report}`, `miniapps/call`, `nightshift/call`: see each module below.

## The laptop side

`HubClient` (`core/hub/hubClient.ts`) makes every call through `peerRequest` (8 MiB answers) and tracks the state; a 401 marks the outbound peer revoked. Errors: `HubError`, one sentence per state (`hubText`). **Retries:** a call is tried 3 more times (1, 2, 4 s) before the hub reads unreachable: a change only when it never left (`unsent`), a read also when the answer was cut, a hook never. While unreachable, calls fail at once and the worker's loop looks; back to `ok` reloads everything (`reload` in `wiring/hub.ts`; a `routines:changed` push marks the list loaded). **Retry** (`HubRetry.tsx`, `peers:retryHub`) asks now.

`hubRoutedHandlers` (`core/hub/hubBoard.ts`) wraps the RPC handlers while the Board is on: the `todos:*` board methods go to `todos/call`, with names mapped and staged files uploaded first. `todos:setNightAttempts` and `attempts:start/keep/cancel` refuse with `runsOnHub`: "That runs on the hub (office): open it there." `RoutedTodos` gives `ChatService` and the `zumibot_todos` bridge the same switch: a turn that starts while the Board is on keeps the hub for all its hooks; `note` fails soft (no note) when the hub is away; `get_files` fetches the hub's card files into local attachments first.

**The worker (`HubWorker`).** A laptop answers 404 on peer routes, so it pulls: a loop long-polls `todos/changes` (backoff; a new boot id re-sends the offered agents), then reads `todos/tasks` (serialized, 1 s gap):

- a To do card with no chat here: begin it as a local card's chat starts (agent and folder checked; on failure it comments, moves it to New, and waits for the card to change), report `started`, fetch its files, send the task message;
- a To do card whose chat is idle and was not sent to this turn: the continue message;
- a card moved to New or Done whose chat runs: stop it;
- outbox entries (answers and replies the user wrote on the card on the hub): sent into their chats, then acked.

Reports go one at a time, in order. A meta push with `inFlight` reports `running`; `onTurnEnd` reports `ended` (the hub runs `taskTurnEnded`: In review, Blocked or New). In-flight pushes after `onTurnEnd` are ignored until one reads idle.

## The hub side

`HubOwner` (`core/hub/hubOwner.ts`) serves the routes. A card for `name@<label>` gets no chat on the hub: `TaskCards.start` only sets its status, and `TodoTask.peer` records which peer's chat it is once `started` comes in (only for an assignee ending in that peer's label). Answers and replies on such a card go to `TodoItem.outbox` (at most 50, dropped when the task does); `restart` and night attempts refuse. Card files a laptop chat links (`/api/attachments/chat/todos/<id>`) are proxied from the hub.

## Routines (Phase 2a)

While the Routines module is on, `hubRoutineHandlers` (`core/hub/hubRoutinesLocal.ts`) sends the `routines:*` methods to `POST routines/call` (`HUB_ROUTINE_METHODS`), with names mapped both ways (`hubRoutineToLocal`, `localRoutineToHub`: agents as on the board, and a chat target's `peer`, the label of the server whose chat it is, flipped so each side reads its own chats with none). `routines:list` (and every `routines:changed` push, `mergedRoutines`) is the hub's list plus this server's own watches (`staysHere`: a watch belongs to its chat, so it is made, scheduled and run where the chat is); the methods on a local watch's id stay here. This server's scheduler skips its other routines while the module is on (`wireRoutineRunner`'s `scheduled`), so nothing fires twice; they come back when it is off.

On the hub, `HubRoutines` (`core/hub/hubRoutines.ts`) checks a paired server's save: `name@label` must be its own offered agent, a plain name an agent exposed to it in the pairing, a chat target its own or the hub's. A routine whose target is a paired server's (`routinePeer`: a `name@label` agent or a chat with `peer`) is timed on the hub (schedule, missed policy, end, webhook condition) but runs there: `RoutineRunner.run` records it `waiting` with `peer` and the webhook `call` (`waitForPeer`), skipping a firing as missed while one still waits. `recover` leaves such runs alone. The paired server's worker (`HubWorker.others`) reads `GET routines/jobs`, takes each with `POST routines/take` (waiting → running, the call handed over once), keeps the routine as a `fromHub` copy (`enabled: false`, never scheduled or listed) and runs it with its own runner under the hub's run id (`run(..., {taken})`, no second missed or condition check). `HubRuns.sync`, on every routines change, reports each run's `HUB_RUN_FIELDS` that changed (`POST routines/report`, `checkHubRunReport`: never `waiting`). The Routines view shows such a run "waiting for laptop" / "on laptop" with no Open chat (`runPeerLabel`). The routine editor offers the hub's shared agents (`name@hub`, a folder typed for that server, its suggestion filled in); rooms take this server's agents only.

## Workflows (Phase 2b)

As the routines: while the Workflows module is on, `hubWorkflowHandlers` (`core/hub/hubWorkflowsLocal.ts`) sends `workflows:*` to `POST workflows/call` (`HUB_WORKFLOW_METHODS`) with every step's agents mapped (`hubWorkflowToLocal`, `localWorkflowToHub`; a room's members too). `workflows:list` and every `workflows:changed` push (`mergedWorkflows`) are the hub's list plus this server's own watch workflows (`workflowStaysHere`); methods on a local watch's id, or a run stored here, stay here. A step test of this server's agent runs here, else on the hub. `/run-workflow` in a chat here runs only this server's own workflows (`HUB_RUN_FROM_CHAT`). The scheduler, event dispatcher and file and mail watches start only watch workflows here while the module is on (`hubWorkflowsOn` in `wireWorkflowTriggers`, `wireWorkflowEvents`).

On the hub, `HubWorkflows` (`core/hub/hubWorkflows.ts`) checks a save as the routines' (offered `name@label`, exposed hub agents). The runner takes a paired server's agent as a step agent: `problems()` adds the offered agents (`peerAgents`, never for a Browser step), skips their folder check and refuses a room with one (`ROOM_REMOTE`). An Agent visit or For each item naming one (`peerOf`) is held open with `peer` and `job` (`PeerStepJob`) instead of a chat here; `recover` leaves it. `GET workflows/jobs` (`WorkflowRunner.peerSlots`) lists the caller's jobs and its taken slots still open; `take` (`takePeerSlot`) drops the job; `report` (`reportPeerSlot`) writes the slot's chat and message, adds a turn's cost (even after the run ended) and ends it (done with the reply, or failed), so the next steps go on as after a local turn. `HubSteps` on the paired server (pulled by the same worker) takes each job, makes the chat (title and model; the earlier chat when it is still here), reports the chat first, sends the prompt, then reports the end (`turnOutcome`). Each turn's cost goes to the hub (`onRunCost`). A taken slot the hub no longer lists was stopped there: its turn stops. After a restart a listed slot is settled from its chat, else failed "Interrupted by a restart". The run view shows another server's slot "on laptop" with no Open chat. The step editor offers the hub's agents only while the module is on (`workflowAgents`), with a typed folder; rooms and Browser steps take this server's agents only.

## Apps (Phase 3)

The hub holds every app, its state and feed; an app's chat stays where it is. `PinnedMiniApp.peer` names the paired server whose chat `chatId` is (flipped by side, `hubAppToLocal`/`localPinToHub`, `createdBy.agent` mapped). While Apps is on, `wireMiniAppTools` hands everything a switching store (`hubAppStore`, `core/hub/hubMiniAppsLocal.ts`) over `POST miniapps/call` (`HUB_MINIAPP_METHODS`), so the Apps RPC and `zumibot_miniapps` tools work unchanged. `hubAppBridge`: files, ask and confirm run where the app's chat is, a prompt on the server with the chat, `runWorkflow` on the hub while it holds workflows. `HubMiniApps` (`core/hub/hubMiniApps.ts`) passes calls to the hub's `miniapps:*` handlers, pins only the caller's or the hub's chat, and keeps a paired server's update to title, format, code, trust, `refreshHow`, `lastOpenedAt`.

On the hub, files, ask and confirm for a laptop-chat app are relayed (`relay`): held in memory, long-polls woken, taken by the laptop's next pull (`calls`, `HubAppCalls`), run on its bridge on the app's own chat, answered (`answer`). Refused at once unless the laptop holds a long-poll or ended one in the last 30 s (`HubOwner.online`, `RELAY_OFFLINE`); late after 20 s (ask: its timeout + 15 s). Bodies up to 2 × `MINIAPP_FILE_MAX`. A laptop rename also renames `from@label` there (`renameAgent`). The laptop's earlier apps are copied once each under their ids (`adopt`, `HubAppCopier`: trust, `refreshHow`, state, feed; done ids in `miniapps-hub-copies.json`); the originals stay, the schedule is set again. A laptop-chat refresh skips the chat check on the hub (`refreshChatProblem` runs on the laptop, `hubAppRefresh`); its routine targets `{chatId, peer}` and needs Routines on too (`REFRESH_NEEDS_ROUTINES`). At each hub change the laptop refetches and pushes `miniapps:dataChanged` for feeds whose `dataTimes` moved (`HubAppEvents`).

## Wiring

`wireHubEarly` (before `wireTodos`: the client, links, `boardChanged`) and `wireHubLate` (after the handlers: owner, worker, assignees, `peerAgent`, the first check), in `src/wiring/hub.ts`. Cleanup: `hubWorker` (async) before `hub`. See [Wiring](wiring.md).

## Missions (Phase 4)

While Missions (and the Board) are on, `hubNightHandlers` (`core/hub/hubNightShiftLocal.ts`) sends `nightShift:*` to `POST nightshift/call` (`HUB_NIGHT_METHODS`, `HubNightShift` on the hub over its own handlers); `nightShift:get` carries `hub` (the panel says so and counts no chats). `inbox:messages` adds the hub's reports (`reports({live: true})`: each card's `outcome` read there) marked `hub`, beside this server's own; a report id unknown here is archived, deleted or restored on the hub. A hub report's rows take `outcome` and open no chat. The hub shift runs the hub's agents only (`nightAgents`, `SKIP_HUB_ONLY`). While the Board is the hub's, this server's own shift neither opens nor starts cards (`NightShiftDeps.paused`).

## Known limits

- Comment `@mentions` resolve on the hub only (laptop agents are not asked from a comment).
- The laptop's own `todos.json` is frozen while the Board is on: reminders' card sweep and `#` card references read it, not the hub.
- Attempts, autopilot and the PR mirror run on the hub's own cards; the laptop refuses them.
- Watches stay local.
- The hub forgets what the laptop offers on restart until its worker reports again.
- Hub routines: a goal-met switch-off of a quiet run that ran on the laptop is not reported (only the run is); a routine the hub's own editor makes for a laptop agent is offered only once the laptop reported its agents.
- Hub workflows: a laptop step's turn ends the hub slot (Pause there fails it "Paused by you"; no usage-limit wait or spend cap holds it); its chat is not archived when the run ends; a Chat step names the hub's chats; Retry of a laptop step makes a new job (it reuses the earlier chat when it is still there).
- Hub apps: a laptop chat's files and agent answer on the hub only while the laptop is connected; the laptop's own `miniapps.json` is frozen while Apps is on (copied once, not kept in step).

## Tests

`shared/tests/hub.test.ts` (validators, every mapping, reports); over loopback with `ZUMIBOT_TEST_PEER_HTTP=1`, a real hub and a laptop: `backend/tests/core/hub/hub.test.ts` (state, routed calls, assignees, peer cards, the worker), `hubRoutines.test.ts`, `hubWorkflows.test.ts`, `hubMiniApps.test.ts`, `hubNightShift.test.ts`; `backend/tests/rpc/peersHub.test.ts` (`peers:setHub`); `hubRetry.test.ts`; frontend `hubError`, `boardAgents`, `peersForm`, `nightShift`, `shiftReport`. **`npm run e2e:hub`** walks all of it between a VPS hub and a Local-mode laptop: see [E2E](e2e.md).
