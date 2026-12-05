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
`broadcast`/`sendTo` (through the hub), `now`, `sessionValid`, `cleanupFailed` and `undo`; each function takes a `Pick`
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

**What stays in `app.ts`.** `ChatService` (its deps touch about 60 services: it is where they meet), `createHandlers`
and the hub (the RPC surface, as wide), and the lock, start-up steps, listen and `close()`. The `let`s for the task queue,
routine and workflow runners, limit waits, spend caps and Night Shift are assigned from their wiring calls; earlier areas
reach them by getter.
