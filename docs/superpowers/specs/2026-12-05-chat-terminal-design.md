# Terminal per chat and room — design

Date: 2026-12-05. Status: draft for approval (builder check done).

## Intent

The user wants a real terminal inside each chat and room, opened in the folder the agent works in (its worktree when it has one), so they can run commands themselves next to the agent: quick ones (`git`, `npm test`) and full-screen programs (`claude`, `vim`, `htop`). Today they leave ZumiBot for a separate terminal and `cd` into the worktree by hand. The reference is the terminal pane of the Claude desktop app: a pane beside the chat with tabs and a `+`.

## Goals

- Each chat and each room has its own set of terminal tabs. A room is one set, shared by everyone viewing it (a room has one folder).
- A new tab starts the user's login shell in the chat's `cwd` (the worktree path for a worktree chat).
- A real PTY: full-screen programs, colours, resize, Ctrl-C, mouse all work.
- Shells live on the server: leaving the chat, closing the browser tab, reloading or a dropped socket does not end them. Coming back shows the same screen with recent scrollback.
- Works in both modes: VPS (browser behind a proxy) and Local (Electron shell), and inside WSL.

## Non-goals

- Agents can't see, read or type in the user's terminals. No tool, no MCP, nothing in a prompt.
- Shells don't survive a server restart.
- No terminal for workflow-made chats or Zumi Bot's built-in chat. An archived chat's shells end on archive; opening a terminal on an archived chat unarchives it, as a send does (`unarchivedAt` patch through `ChatStore`), so the `>_` button shows there too. *(My call, after the builder check.)*
- No recording, sharing or exporting of terminal sessions.
- Windows native (non-WSL) servers: out of scope for now (see Builder's notes).

## Anti-goals (a failure even if it works)

- Terminal output or input reaching logs, the chat store, a push to other chats, sync or backups. It stays in server memory only.
- A forgotten shell running forever.
- Breaking the single-file server build or the `.deb`/Docker/downloaded-server installs on a machine that can't load the native module. Terminals turn off there; the rest of ZumiBot runs as before.
- The client naming a folder to start a shell in. The server always takes `cwd` from the chat's meta.

## Decided with the user

- Full-screen programs must work → real PTY.
- Shells keep running on the server (option A), with tabs per chat/room.
- Placement, lifetime caps, multi-browser behaviour, the Settings switch and the env rule below were proposed and accepted as written ("looks right").

## Approaches

The user talked in outcomes, so how it is built is my call.

1. **`node-pty` + xterm.js, multiplexed over the existing `/ws` (picked).** `node-pty` 1.1 is built on `node-addon-api` (N-API), so one build loads under plain Node and under Electron's Node (`ELECTRON_RUN_AS_NODE`) without separate ABI builds. It ships next to `server.mjs` the way `playwright-core` already does (external in `vite.config.ts`, copied to `dist/node_modules`, listed in `electron-builder.yml`). The hub already has connection-aware handlers, `sendTo(connId)` and `onDisconnect`, so output can go only to the sockets that are watching that terminal, with no new endpoint, auth path or proxy rule.
2. **A Python (`pty` module) or `script(1)` helper instead of a native module.** No native build, but resize needs a side channel, Python isn't guaranteed on every server (slim Docker image), `script` differs between Linux and macOS, and full-screen programs are flakier. Rejected: full-screen programs are the main ask.
3. **A separate WebSocket per terminal (`/ws/terminal/<id>`).** Clean byte stream, but a second auth path, a second reconnect loop, and new proxy config on the VPS (Caddy/nginx). Rejected: the hub already gives per-connection delivery.

## Design

### Server: `core/terminals/`

- `TerminalService` (in memory, one per server). A record: `id` (`t_` + 10 hex), `chatId`, `title` (from the shell's running program when cheap, else `shell` + index), `cwd`, `startedAt`, `lastInputAt`, `unwatchedSince` (null while any connection watches), `state` (`running` | `ended`), `exitCode`, `endedBy` (`user` | `exit` | `archive` | `remove` | `idle` | `shutdown` | `restart`), the headless screen, the current `cols`/`rows`, and the set of watching connection ids. pid and env are never sent to a client.
- `open(chatId)`: refuses when terminals are off, the module didn't load, the chat is archived, a workflow chat or the built-in agent's chat, or the chat already has 6 running tabs. Awaits `WorktreeService.ensureChat(id)` first (same as a turn's `ensureFolder`, but without `forTurn`, so a remake notice stays pending for the next turn). Spawns `node-pty` with the user's login shell (`$SHELL`, else `/bin/bash`, as a login shell `-l`), `cwd` = `meta.cwd`, `TERM=xterm-256color`, env from `runEnv` (`shellEnv.ts`) with no vault keys and none of the per-turn ZumiBot capability env (same rule as background processes). Initial size from the opening client.
- Screen state: each terminal feeds its output into a server-side `@xterm/headless` instance (pure JS, bundles into `server.mjs`) with the serialize addon, scrollback capped (about 5 000 lines, a constant). On attach the client gets the serialized screen (modes, alternate screen, colours, cursor, recent scrollback), then live output, so `vim`, `htop` or `claude` come back exactly as left rather than replayed from a byte tail that lost the escape that switched screens. Never written to disk or logged. *(My call, after the builder check: full-screen programs are the main ask, so best-effort replay isn't enough.)*
- `input(id, data)`, `resize(id, cols, rows)` (last writer wins), `close(id)` (SIGHUP, then SIGKILL after a short grace; `endedBy: 'user'`), `list(chatId)`, `attach(connId, id)` → `{ info, snapshot }`, `detach(connId, id)`; `onDisconnect(connId)` drops that connection from every watch set.
- Ended records stay listed (state `ended`, last screen kept) until the user closes the tab, so the user can read why it ended; they don't count toward the 6. They are dropped on archive/remove of the chat and 24 h after ending, so old screens don't pile up in memory. *(My call.)*
- Lifetime: ends a chat's shells on `chats:archive(id, true)` (before the worktree `release`, so the folder isn't held open), on `chats:remove`, after 12 h with no typing **and** no browser watching (`idle`: both `lastInputAt` and `unwatchedSince` older than 12 h; output doesn't count, so a forgotten `tail -f` or dev server still ends, while one left open in a visible tab survives — decided with the user), and on server shutdown. An archive must not be blocked by a running shell.
- A worktree `release` must not run while a shell is running in that root — after archive the shells are already ended, so this only needs the ordering above.
- Busy check: running terminals don't make the server `busy`; like processes they only warn (Update/restart warns "N terminals will end").
- Load failure: `node-pty` is imported lazily on first use. If it fails, the service reports `available: false` with the reason and terminals are hidden in the UI; nothing else changes.

### RPC (`terminal:*`, three places each per CLAUDE.md)

Connection-aware handlers in `rpc/handlers/terminalHandlers.ts`, args checked with `rpc/args.ts`:

- `terminal:list(chatId)` → `TerminalInfo[]`
- `terminal:open(chatId, cols, rows)` → `TerminalInfo` (and attaches the caller)
- `terminal:attach(id)` → `{ info, snapshot }` / `terminal:detach(id)`
- `terminal:input(id, data)` (string, size-capped per call), `terminal:resize(id, cols, rows)`, `terminal:close(id)`
- `app:terminalsAvailable()` → `{ available, reason? }` (or folded into existing app info)

Events:

- `terminal:output {id, data}` → `sendTo` only the watching connections. Batched per terminal (a few ms) so a flood (`cat` a big file) doesn't send one frame per chunk; the socket's buffered amount is checked so a slow client drops to "reattach" rather than growing memory without bound.
- `terminal:changed {chatId, info}` → every tab (state, title; drives the sidebar mark and other browsers' tab strips). Never carries output.

Types and pure helpers (title cleanup, caps, arg limits) in `shared/src/terminals.ts`.

### Frontend

- New side panel view `'terminal'`, a chat view (added to `SideView` and `chatViews` in `state/sidePanel.ts`). Opened by a `>_` button in the chat header (next to the git chip) and from the panel's menu. Hidden when terminals are unavailable or off.
- `TerminalPanel.tsx`: tab strip (`[>_ title ●] … [+]`, `✕` per tab, the running/ended state), one `@xterm/xterm` instance per tab with the fit addon (and web-links). Hidden tabs stay mounted only while the panel is open; on reopen they reattach and draw the server's snapshot.
- A first `+` happens automatically when the panel opens on a chat with no tabs.
- Phone: the side panel's existing full-screen sheet. A small key row (Esc, Tab, Ctrl, arrows) is the builder's call if cheap.
- Pure logic (tab state, reattach on reconnect, ordering) in `state/terminals.ts` with tests; components stay thin, per the testing notes.
- Reconnect: on socket reconnect the panel re-attaches every visible tab and replaces the screen with the server's snapshot (xterm `reset` then write), so a gap never shows half a frame.
- Sidebar: a small `>_` mark on chats with a running terminal (from `terminal:changed` + an initial list).

### Settings

A per-machine switch, default on, in Settings with a line: "A full shell as the server's user, the same access agents have. Anyone who can sign in can use it." Turning it off ends every running shell on that server and hides the UI. It is **not** in the synced `settings.json`: turning it off on the VPS must not end the shells on the PC at its next sync. It lives in its own small per-machine file in the data dir, as `isolation.json` does (listed in `data.md`, left out of sync). *(My call, after the builder check.)*

### Docs and tests

- New `docs/architecture/terminals.md`, an index line in `CLAUDE.md`, a pointer `CLAUDE.md` in `core/terminals/`, a line in `data.md` saying nothing is written to the data dir, a user page in `zumi-bot-docs/`.
- Unit tests: `TerminalService` with a fake pty (caps, idle end, archive/remove end, watch sets (idle counts only unwatched time), screen snapshot on attach, refusal cases, no output in logs), args checks, the pure frontend state.
- An e2e or probe that opens a real PTY under plain Node and under Electron's Node (`ELECTRON_RUN_AS_NODE`), runs `printf`, resizes, and checks `tput cols`.

## Builder's notes (left to the builder)

- **First step is a spike:** confirm `node-pty` 1.1 loads under both Node 22 and the desktop's Electron Node, and how its binary is produced per target: the `.deb` (Linux x64), the Mac server, Docker (the build stage may need `python3 make g++`), WSL, and the downloaded server bundle (`serverPick.ts`). If a target can't get a binary, it ships without and reports unavailable. Report back before the UI work if the spike changes the approach.
- Exact caps (headless scrollback lines, idle time, batching interval, input size per call) are tunable constants.
- Tab titles: the cheapest reliable source (xterm's title escape from the shell, or `node-pty`'s `process`).
- Whether `terminal:changed` reuses an existing push or is its own event.
- Windows native servers: `node-pty` supports ConPTY, but out of scope; the service reports unavailable there unless it works with no extra work.
- **Spike results (Task 0, 2026-12-05):**
  - `node-pty` 1.1.0 uses N-API (`node-addon-api`), so one binary loads under Node 22 (ABI 127) and Electron 45's Node 24 (ABI 150). `npm run probe:terminal` opens a PTY at 97x30, resizes to 120x40 and checks `tput cols`: `node: ok`, `electron: ok` (`ELECTRON_RUN_AS_NODE=1`). The probe fails loudly when the `.node` is missing.
  - **Linux has no prebuild.** The tarball holds prebuilds for darwin-arm64/x64 and win32-arm64/x64 only; on Linux `npm install` runs `node-gyp rebuild` and needs `python3 make g++` (a plain dev box has none: the install fails with "not found: make"). Every `npm ci --ignore-scripts` in this repo (release.yml, electron-build.yml, docker-image-check.yml, test.yml, the Dockerfile's build stage) skips that build, so each Linux binary must be built on purpose with `npm rebuild node-pty` (ubuntu-24.04 runners have the tools). The Linux binary is 71 KB, needs glibc >= 2.34 (`forkpty`/`openpty` are versioned 2.34) and libstdc++ (GLIBCXX 3.4.22); Debian 11 and Ubuntu 20.04 hosts, and musl, get no terminal.
  - `ship()` copies `package.json`, `lib/` (no tests or maps), `build/Release/{pty.node,spawn-helper}` and the two macOS prebuild folders. The npm tarball stores the macOS `spawn-helper` as 0644, which makes every Mac spawn fail with "Permission denied", so `ship()` chmods it 0755. It warns at build time when the host platform has no binary.
  - **`.deb` / AppImage (Linux x64):** the electron-builder entry copies `dist/node_modules/node-pty` to `resources/server/node_modules/node-pty`; the Linux job needs `npm rebuild node-pty` before `npm run build`. **macOS app:** the prebuilds ship as is (both arches); not run on a Mac here. **Windows app:** Local mode runs the bundled `server.mjs` in WSL, but the Windows runner builds no Linux binary, so the bundled server there has none and the terminal reports unavailable until a downloaded build (below) is picked.
  - **Mac server** (`install.sh` from the release tarball): there is one `dist`, built on the Linux runner, for every host. Its Linux `.node` is useless on a Mac, but the darwin prebuilds in the same folder load (Intel and Apple silicon), so no extra step as long as `ship()` keeps them.
  - **Downloaded server bundle** (`serverPick.ts`, `v<x.y.z>/zumibot-server/app/server.mjs`): it is the release tarball's `dist`, so it carries the Linux x64 and both macOS binaries and nothing for Linux arm64 or Windows-native.
  - **WSL:** the same Linux x64 binary, so a WSL distro with glibc >= 2.34 works; no compiler is needed there. WSL on arm64 Windows has none.
  - **Docker:** the release image is built from the signed tarball (`--build-context dist=...`), which replaces the `build` stage, so a compiler in `build` would never run for a release, and the tarball's x64 `.node` would leave the arm64 image with none. The Dockerfile has a separate `pty` stage (python3, make, g++, `npm rebuild node-pty`, version read from `backend/package.json`) per image platform, and the final stage copies its `pty.node` over the tarball's. Run with podman here (no docker): see the task report.
  - **`node-pty` is an `optionalDependency`**, so a plain `npm install` on a box with no `make`/`g++` still succeeds (npm drops the package when its node-gyp build fails; the install exits 0). `ship()` then warns and ships none, and the server code must load it with a dynamic `import` that can fail. The four workflows run `npm rebuild node-pty` on their Linux runner, and `release.yml` and the Linux desktop job fail when `dist/node_modules/node-pty/build/Release/pty.node` is missing, so a release never ships a terminal that is silently off.
  - **Known limit:** the Windows desktop's bundled server (it runs in WSL) ships without a Linux pty binary in this change, so terminals report unavailable there until a downloaded build (`serverPick.ts`) is picked.
  - Left for the later tasks: the matching lines in `install.md` and `updates.md`.
