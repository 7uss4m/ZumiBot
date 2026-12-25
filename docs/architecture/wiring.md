# Server wiring

**`startServer` (`backend/src/app.ts`).** Checks VPS auth, creates the data dir, takes the data lock, sweeps stale IPC
folders and migrates from the desktop app, then builds every service by calling one `wire<Area>(ctx, needs)` per area in
`backend/src/wiring/`, in a fixed order. After that it runs the start-up steps (moving the old built-in agent, recovering
routine runs, limit waits and `/later` messages, sweeping chat temp folders, recovering interrupted chats, clearing staged
attachments), serves the control socket or pipe (`control.ts`: installer, sync and desktop ask it how many replies run),
listens on `127.0.0.1` only, and starts usage, workflow recovery, the queue, Night Shift, channels and the schedulers.
No DI container, registry or decorators: plain functions and typed objects.

**A wiring file.** `wire<Area>(ctx, needs)` builds that area's services and returns them. `ctx` (`wiring/context.ts`,
`WiringContext`) holds config, `dataDir`, `home` ($HOME first), `claudeDir`, `keyDir`, `out` (operator lines, stdout),
`broadcast`/`sendTo` (through the hub), `now`, `sessionValid`, `cleanupFailed`, `undo` and `bridgeHttp` (the loopback listener every bridge's IPC registers its HTTP route on, started before the first area: [Servers, plugins, skills and hooks](extensions.md)); each function takes a `Pick`
of it. `needs` is a typed object of what the area takes from earlier ones (`Pick<>` where cheap). Some files hold two
functions when one area is built at two points of the order (`vault.ts`, `routines.ts`, `workflows.ts`, `engines.ts`,
`chatQueue.ts`). A new area: one file and one call in `startServer`, at the point its needs exist.

**Cleanups.** `wiring/undo.ts`: each started resource pushes a labelled cleanup on `ctx.undo` at its point in the
order; `unwind` runs them in reverse (lock last), both on `close()` and when start-up fails halfway, and takes each off
as it runs, so nothing runs twice. `close()` and a failed start share one stop sequence (`stopRuns`, run once).
Browsers and desktops close once per app (`closeBrowsers`/`closeDesktops` from their wiring, called by both `stopRuns`
and their cleanup); a close that cannot be confirmed keeps the data lock (`ctx.cleanupFailed`). The order is guarded by
`backend/tests/cleanupOrder.test.ts`, through `startServer`'s test hook `io.onCleanup(label)`.

**Late references.** A service an earlier one calls back into, but built after it, is passed as a getter
(`runner: () => runner`, read at call time) or a `late()` slot (`wiring/late.ts`: `set`, `get` throws while empty, `peek`
for callers that skip an early call). Slots filled by a later area: `eventDispatcher` and `stepRuleSave` in `app.ts`;
`notifyTargets`, `todoPush` and `channelPush` behind `wireNotify`'s setters; the file and mail watches behind
`wireWorkflowEvents`'s `setWatchers`/`startWatching`; Zumi Bot's automation service behind `setAutomations`. The hub is
assigned last, so `ctx.broadcast` throws before it exists, as it always has.

**Terminals.** `wireTerminals` (`wiring/terminals.ts`) runs after `wireWorktrees` and before `wireProcesses` (a deleted chat's removal listener ends its shells too). It returns the service, the switch and the connection-aware `terminal:*` handlers, which `app.ts` merges with the notify ones for the hub; the hub's `onDisconnect` calls `terminals.dropConnection`. The stop sequence calls `terminals.endAll('shutdown')` right after `hub.drain()`; its cleanup (label `terminals`) clears the sweep timer.

**Invites.** `wireInvites` (`wiring/invites.ts`) runs after `wireDesktops` and before `wireNotify`: `push` hands every chat push, raw, to `guestHub.publishChat` (never through `ctx.broadcast`). It loads `invites.json` (an unreadable file is logged and runs as no invites), builds the guest hub with its handlers, the service and an hourly sweep (cleanup label `invites`), and returns the owner's wrapped service (each change broadcasts `invites:changed`), `turnCost` (called by `TurnCosts`' emit through a `late` slot; it keeps the last running total per chat and agent to pass the step), `chatCapped` (the task queue's `guestCapped`: a queued guest message is dropped while its invite is over its cap), `chatRemoved` and `agentGone` (called from the chat-delete hook, which revokes the chat's invites first, in its own try, before the notify and share steps and from `renameAgent`/the removal pass in `wireAgents`). `app.ts` passes the guest routes to `createAppServer` and drains and closes the guest hub beside the main one.

**Website embeds** ([Website embed](website-embed.md)). `wireEmbeds` (`wiring/embeds.ts`) runs right after `ChatService` (it sends a visitor's message and stops its turn) and before `wireSpendCaps` and `wireAgents`. It loads `embeds.json` (`EmbedStore`), builds the one `EmbedService` (and so the one `EmbedChats` and `EmbedGate`) per process, the owner's `EmbedAdmin` (the `embeds:*` handlers), the owner's `HumanMode` (jump-in and hand back; its `lane` is the service's `takeOver`/`giveBack`, its stop and reply storing are `ChatService.stop` and `addUserItems`, its `push` is `wireNotify`'s), and the public handler (`http/embed.ts`), and returns them with `embedRun` and `agentHooks`. `HandlerDeps.human` (`chats:handBack`) and `embedQueue` (`EmbedService.dropQueued`, called by `chats:stop`, `chats:archive` and `chats:remove` so no queued visitor message starts a turn on a stopped, archived or deleted chat) come from it, and `guardEmbedChats(handlers, isEmbed, human)` routes a website chat's `chats:send` to `HumanMode.ownerSend`. ChatService reaches `embedRun` through a `late('embeds')` slot, since it is built first. The handler goes to `createAppServer` in both modes (Local answers 404 itself, so no embed path reaches the sign-in gate's page); its `clientIp` is sign-in's, wrapped by `watchProxy`, which remembers whether the last public request came with a visitor address, for the `noProxyIp` warning. The service listens to chat pushes through `wireNotify`'s `onPush` set, only while a visitor's stream is open. `SpendCapsDeps.embeds` is `service.onSpend`. `agentHooks` goes to `wireAgents`: `rename` runs right after the approvals move (caught, like the vault and connector stores), `removed` turns the embeds of a deleted agent off with `agentMissing` (never deletes them), and `agents()` lists the agents still depended on so the start-up check finds one deleted while the server was off. Cleanup label `embeds` (after `automationIpc`, before `update`) closes the service. `embedRun` builds the visitor's run spec each turn (`resolveEmbedRun`, the real folder, the file guard from `resolveFileHook`); a build with no file guard throws, so the turn is refused, never run unguarded. The save checks (agent is a Claude agent, VPS, folder exists and is not `/`, home, the data folder or a parent or child of it) are `EmbedAdmin.save`'s, and `status()` warns `tailnet` for a `*.ts.net` origin host, `internalTls` for a loopback host (Caddy's own CA signs it; no other signal exists, since the install does not tell the server which profile it runs), and `noProxyIp`.

**Hub board** ([Hub board](hub.md)). `wireHubEarly` (`wiring/hub.ts`) runs before `wireTodos`, which takes its client,
chat links and `boardChanged`; `wirePeers` gets the hub routes through a lazy owner. `wireHubLate` runs after
`createHandlers` (it needs `app:folderStart`, the board work and `ChatService`) and starts the worker; cleanups
`hubWorker` (async) then `hub`. `hubRoutedHandlers` wraps the handlers before the RPC hub is made.

**Remembered threads.** `wireRemembering` (`wiring/remembering.ts`) runs after `wireEditing` and before `createHandlers`. It loads `remembering.json` (`RememberingStore`), builds `DeliveryGate` (using `runner.postHeld`, `quietStore` with `capsTimeZone`, and rolling weekly budget) and `NoteTaker` (with `runNoteTaker`, `isRoutineChat` checking non-watch routines and their recorded run chats, and `isNightShift` checking active and past shifts), and returns `runnerDep` (passed to `wireRoutineRunner` by closure), `admin` (the `remembering:*` RPC handlers), `start()` (ticks the gate once at startup for findings held before a restart, and starts the note-taker when enabled), `stop()` (called only in `stopRuns` at server shutdown — switch-off uses `gate.clear()` so switching back on still works), and `forgetChat` (called from `chatRemoved` on `chats:remove`). `ChatService.onTurnEnd` forwards each turn to `remembering.noteTaker.turnEnded(e)`.

**Chrome extension.** `wireWebPick` (`wiring/webPick.ts`) runs right before `createHandlers` and returns the store (the `webpick:*` handlers), the `/api/webpick/` handler and the side panel's sign-in; its cleanup (label `webPick`) waits for the last write. `openHub`, called once the main hub exists, makes the panel's own hub over the same guarded handlers (label `panelHub`). `ctx.broadcast` feeds both; `hub.broadcast` alone does not reach the panel.

**What stays in `app.ts`.** `ChatService` (its deps touch about 60 services: it is where they meet), `createHandlers`
and the hub (the RPC surface, as wide), and the lock, start-up steps, listen and `close()`. The `let`s for the task queue,
routine and workflow runners, limit waits, spend caps and Night Shift are assigned from their wiring calls; earlier areas
reach them by getter.

Live preview links: `wiring/previews.ts` follows processes, connects their lifecycle and auth session endings to PreviewService, and supplies HTTP dispatch and connection RPC handlers.

**Why this line?** See [line attribution](why-this-line.md) for the read-only cross-chat index, checkout mapping, origin cards and selected-lines entry points.

The single-chat `onTurnEnd` skips all ordinary reply consumers for `e.proof`, including reads, attempts, Remembering and chat events. It calls `proof.turnEnded(e)` instead ([Proof Reel](proof-reel.md)). `wiring/proof.ts` is built late, so earlier areas reach it through `proofLate`. `proof.stop()` runs before the queue shuts down and `proof.shutdown()` after the runs stop, so every card has its result before the data folder is let go; `proof.start()` runs before `tasks.resume()`.
