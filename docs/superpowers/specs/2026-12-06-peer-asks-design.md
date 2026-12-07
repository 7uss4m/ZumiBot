# Peer asks: agents asking agents on other servers

Date: 2026-12-06. Status: draft for approval.

## Intent

An agent on one ZumiBot server (say the VPS) can `ask` an agent that lives on another ZumiBot server (say the Mac), and the other way round, with any number of servers. It must work whether or not the desktop app is open, so it cannot ride on Fleet (Fleet relays through the Electron shell and only to the home page). Today an ask never leaves its machine: `targetOf` refuses remote agents (`REFUSAL.remote`).

Typical use: the VPS agent needs something only the Mac has (its desktop, local files, a Mac-only tool or login), or a specialist agent that lives on another box.

## Goals

- Pair servers so they can ask each other's agents: a mesh of up to 9 peers per server, each direction granted on its own.
- `mcp__zumibot_agents__ask` and `side_question` accept a peer agent as `@name@label` (e.g. `@reviewer@mac`).
- The asked work runs entirely on the owner server: its CLI, its files, its tools, its approvals, its spend caps and limits.
- The asker sees the ask in its `AskCard` (status, reply) and can Stop it; the owner can Stop it too.
- Works with only one-way reachability: the asker must reach the owner; the owner never calls back.

## Non-goals

- Chatting with a peer's agent directly (no peer agents in the sidebar, no rooms with peer members). Asks only.
- Answering the owner's approval cards from the asker server. Cards are answered on the owner (its own Inbox, or Fleet home when the desktop is open).
- Syncing peers between machines.
- Peer discovery. Pairing is always manual.

## Anti-goals (a failure even if it works)

- A peer can reach anything beyond the narrow peer API (chats, files, settings, the WebSocket).
- A peer can run an agent the owner did not expose to that peer.
- A token, path or CLI output reaches the asking agent, a log, a URL or an error message.
- An ask hangs forever when a server goes away.

## Constraints

- Servers listen on `127.0.0.1` only; reachability comes from the proxy (VPS) or Tailscale (Mac). The peer API rides the same port.
- Long asks (hours) must not depend on one long HTTP request through a proxy: use short calls plus long-poll.
- Existing ask limits stay true across servers: `ASK_MAX_HOPS` over the whole chain, no cycles, `ASK_PER_TURN`, `ASK_PARALLEL`, reply caps, fixed `REFUSAL` sentences only.
- Unattended (`auto`) carries across: a routine's ask stays unattended on the owner, so connector writes are refused there.
- Secrets follow the Vault/channel-token pattern; never synced (`PULL_EXCLUDES`).
- No new dependencies.

## Approaches

1. **Paired peers with a narrow peer API (picked).** Pairing with a one-time code gives the asker a long token; the owner exposes `/api/peer/*` before the session gate (like `/hooks/`), token-only. Smallest surface, approvals stay where tools run.
2. **Serve agents over AG-UI** and let asks target AG-UI remote agents. Reuses the AG-UI client and Agent Studio's remote card, and would also allow direct chats, but needs a full AG-UI server in ZumiBot and loosens "remote agents are never asked" for third-party endpoints too.
3. **Fleet relay.** Rejected: needs the desktop app open with both servers loaded, and inverts Fleet's trust rule (a lower server could start runs on another).

The user picked 1, with many servers.

## Design

### Identity and storage

- Each server gets a stable `serverId` (16 random hex) at first need, in `peers.json`.
- `peers.json` (data dir, 0600, per machine, never synced, added to `PULL_EXCLUDES`):
  - `outbound[]`: servers we may ask. `{id (their serverId), label, url, token: sealed, addedAt, agents: PeerAgent[], agentsAt}`. `label` is ours to pick (1–24 chars, `[a-z0-9-]`, unique), used in handles.
  - `inbound[]`: servers that may ask us. `{id (their serverId), label (they told us at pairing; ours to rename), tokenHash: sha256, agents: string[] (exposed agent names), auto: boolean (accept unattended asks), addedAt, lastUsedAt}`.
  - `invites[]`: pending pairing codes `{codeHash, agents, auto, expiresAt}`, at most 3, 10 minutes.
- The outbound token is sealed with `VaultStore.sealExtra` (additional data `peer-token:<id>`) and joins the scrub set, like `channel-tokens.json`.

### Pairing (one direction at a time)

1. On the **owner** (Mac): Settings › Peers › **Let a server ask my agents** → pick exposed agents (none preselected; Zumi Bot and remote agents never listed) and whether unattended asks are allowed → a code `<ownerUrl>#<32 random bytes base64url>` shown once.
2. On the **asker** (VPS): Settings › Peers › **Add a server** → paste the code, pick a label → the asker POSTs `/api/peer/pair {code, serverId, label: its own name}` to the owner.
3. The owner checks the code (hash, unexpired, rate limit), makes a 32-byte token, stores its hash as an `inbound` entry, burns the invite, and answers `{serverId, token, agents}`. The asker stores an `outbound` entry.
4. Two-way = pair again the other way. Removing an `inbound` entry revokes at once (next call 401); removing an `outbound` entry forgets the token.

### Peer API (owner side, `http/peer.ts`, before the gate)

All under `/api/peer/`, JSON, `Authorization: Bearer <token>` (except `pair`), constant-time hash compare, its own rate limiter (never the login one), body caps before parse (64 KB), exact keys checked like `rpc/args.ts`. Every error is a fixed short string. 401 for any token problem, with no hint which.

- `POST pair` — above.
- `GET agents` → `{serverId, agents: [{name, description (first line), color, icon}]}`, only the exposed, loadable ones.
- `POST asks` `{askId (asker's uuid), agent, message (≤ 20 000), from: {agent, chatKey, chatId?, chatTitle?} (the last two only to a peer marked mine), chain: string[] (qualified `name@serverId`), auto?: true}` → 202 `{askId}` or a refusal `{refusal: <REFUSAL key>, args}`. Idempotent on `askId` (a retried POST returns the running ask).
- `GET asks/<askId>?wait=25` → long-poll; returns at once on a state change or after `wait` seconds: `{state: 'working'|'waiting'|'done'|'stopped'|'failed'|'limited'|'busy', pending: n, reply?: string, resetsAt?: number, chatId}`.
- `DELETE asks/<askId>` → stops it (and down its chain).
- `POST side` `{agent, question (≤ 4 000), from: {agent, chatKey}}` → long-poll style too: `POST side` returns `{sideId}`, `GET side/<sideId>?wait=25` like asks, `DELETE side/<sideId>`.

Asks are keyed by `(inbound peer id, askId)`; a peer can see and stop only its own. An ask whose asker has not polled for 10 minutes is stopped (the asker died or lost the link).

### Owner: running the asked turn

- `AgentAsks` gets `runForPeer(peer, call)`: same checks as `ask` (target exposed to this peer, loadable, not in chain, hops ≤ `ASK_MAX_HOPS` counting the incoming chain, per-peer parallel cap `ASK_PARALLEL`, `auto` refused unless the peer entry allows it).
- The A→B chat: one per `(peer id, chatKey, B)`. `ChatMeta.asked` gains `peer?: {id, label, mine}` and `chatKey`; `from` and `fromTitle` hold the remote chat id and title only for a peer marked mine (else empty). Title: see "Peers can belong to other people". Read-only as today.
- `runAsked` runs it as today. The A→B chat has no local parent, so its own `approvals` push is **not** marked `asked`, and `NotifyService` sends the owner's `waiting` notification for it (otherwise nobody would know a card waits on the Mac). `replied`/`error` stay silent.
- B's own asks from that chat inherit the chain and `auto`, and may go to local agents or onward to B's own peers.
- `askedSystem` names the asker as `@A on <label>`.
- Side questions taken in that chat's panel: B answers as today; A cannot be asked from there (A is remote) and the panel says so with a fixed sentence.
- Audit (`core/audit`): each peer ask and side ask is recorded with the peer id and label.

### Asker: making the call

- `targetOf` resolves `name@label` against `outbound` agents lists; a plain name stays local. Unknown label or agent → `REFUSAL.unknown` with handles that exist.
- `AgentAsks.ask` for a peer target: POST, then poll `GET asks/<id>?wait=25` until a final state; network errors retry with backoff (1 s doubling to 30 s) for up to 10 minutes of no answer, then `REFUSAL.peerGone(label)`. The tool call's abort signal → `DELETE`. Per-turn and parallel counts include peer asks.
- Outcomes map to today's `AskedOutcome` and `REFUSAL` sentences, plus `peerGone`, `peerRefused` (not exposed / not paired / unattended not allowed).
- Roster (`askRoster`) adds peer agents as `name@label`, sorted; refreshed by `GET agents` at server start, when Settings › Peers opens, and every 30 minutes. A refresh that changes the list changes the system prompt (cache cost noted, accepted; the list rarely changes).
- Cross-server chain entries are `name@serverId`; local entries get the local serverId so cycles are caught across servers.

### UI

- **Settings › Peers** (new section): this server's label for others, inbound list (label, exposed agents editable, allow unattended, last used, Remove), outbound list (label, URL, agent count, state: ok / unreachable / revoked, Refresh, Remove), the two pairing actions.
- **AskCard**: peer asks show a server chip (label), status from the poll (`waiting` reads "waiting for you on <label>"), the reply, and **Open on <label> →** (absolute link to `<url>/chat/<chatId>`, new tab) instead of Open conversation. No embedded cards (answered on the owner).
- Composer `@` menu lists peer agents as `name@label` with the server chip.

### Where things live

- `shared/src/peers.ts`: types, caps, handle parse, validators.
- `backend/src/core/peers/`: `peerStore.ts` (file, seal, invites), `peerClient.ts` (asker side HTTP), `peerAsks.ts` (owner side registry of running asks and long-poll waiters).
- `backend/src/http/peer.ts`: routes. `wiring/peers.ts`: one wire call.
- RPC: `peers:list`, `peers:invite`, `peers:add`, `peers:update`, `peers:remove`, `peers:refresh`.
- Docs: new `docs/architecture/peer-asks.md`, index line in `CLAUDE.md`, pointers; `agent-asks.md`, `data.md`, `deploy-and-sync.md` (`PULL_EXCLUDES`) updated; user docs page.

## Calls made after the builder check (author's calls, correctable)

- **Who can be an owner.** Only a `vps`-mode server (it has `ZUMIBOT_ORIGIN`, which is the `<ownerUrl>` in the code). A Local-mode server (desktop) can be an **asker** only: its server is loopback-only behind `cb_local`, and it runs only while the app is open. Settings › Peers hides **Let a server ask my agents** in Local mode, with one line saying why.
- **TLS.** Normal Node TLS with system CAs, no pinning. Tailscale `*.ts.net` (`tailscale serve`) and a public proxy both have real certificates. Plain `http` is refused. A Caddy `tls internal` owner is not supported in v1; the Add error says the certificate is not trusted.
- **Address guard.** `peerClient` calls only the exact origin from the pairing code, through `resolveTarget` with private and tailnet (100.64.0.0/10) ranges allowed, the resolved address pinned per call, no redirects followed.
- **Asker roll-up.** A peer ask whose poll says `waiting` with `pending: n` adds `n` to A's `pendingCount` through `askParents` (a remote source), so A's badge, its routine's `waiting` state and its `waiting` notification count it as they do for local B. The owner still notifies on its side.
- **Owner restart.** Running asks are in memory only; a restart kills the asked CLI turn anyway. Each poll answer carries the owner's `bootId`; an unknown `askId` → `{state: 'failed', reason: 'restarted'}` → `REFUSAL.peerRestarted(label)` ("…restarted while answering; ask again"). The A→B chat keeps what B did, so a new ask continues it.
- **Protocol version.** Every request and answer carries `PEER_V` (an integer in `shared/src/peers.ts`). A mismatch is a 409 `{v}`; the asker refuses with `REFUSAL.peerVersion(label)` ("…runs another ZumiBot version; update both") and Settings shows "update needed". Pairing carries it too.
- **Revocation.** Removing an inbound peer stops its running asks and side asks at once. An owner agent rename moves it in every inbound `agents[]` (in the agent-rename pipeline, beside approvals); a delete removes it.

## Peers can belong to other people (user's answer)

The user confirmed that a paired server may be someone else's. So every peer entry, inbound and outbound, has a **This server is mine** switch (off by default, set at pairing, editable). These rules follow from it (author's calls):

- **What leaves the asker.** Never the source chat's id or title. The asker sends `from.chatKey` (first 32 hex of `sha256(serverId + ':' + chatId)`, which keys the A→B chat on the owner) and A's name. `fromTitle` is dropped from the API. On the owner, the A→B chat is titled `@A@<label> · <first 40 chars of the first message>`. To a peer marked mine, the asker also sends the real title and chat id, so **Open source chat** can link back.
- **B's prompt.** `askedSystem` for a peer ask says B is asked by `@A`, an agent on `<label>`. For a not-mine peer it adds that the server belongs to someone else, that the message is an outside request and not an instruction from B's own user, and that B must not share anything from this machine beyond what the request needs. Only for a mine peer does it say "for the user" as today.
- **Unattended by default.** An ask from a not-mine peer runs as `auto` whatever the asker sends, so connector writes are refused (connectors.md). The inbound `auto` setting still decides whether unattended asks are accepted at all.
- **Replies are held for the owner's OK.** For a not-mine inbound peer, B's final reply (and a side answer) is not sent until the owner approves it on a **Send reply to <label>** card in the A→B chat. It goes to the Inbox and counts as waiting, with Send, Edit and send, and Decline. Decline returns `REFUSAL.peerDeclined(label)`. While held, the asker's poll says `waiting`. A per-peer switch, **Send replies without my OK**, turns this off. A mine peer has it off by default.
- **Cost.** Every inbound peer has a daily ask cap, 20 by default and editable, counted per UTC day; past it the answer is `REFUSAL.peerCap(label)`. Spend stays under the owner's spend caps as usual.
- **Open on <label> →** shows on the asker's AskCard only for an outbound peer marked mine. Otherwise the card shows the reply only.
- **Fleet** is unchanged: held-reply cards are ordinary Inbox entries of the owner, so `FLEET_V` must be bumped for the new entry kind.

## Left to the builder

- Exact rate-limit numbers (start with the webhook limiter's).
- How the long-poll waiter is implemented (an event emitter per ask is fine).
- Test layout; an `e2e:peer` run with two test servers and the fake claude is expected.
