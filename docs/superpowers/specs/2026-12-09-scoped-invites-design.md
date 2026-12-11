# Scoped invites: let a guest into one chat, room or agent

Date: 2026-12-09
Status: built. The area doc is [Invites](../../architecture/invites.md), which describes the code. Where the build
changed a decision below, the text is marked **Changed in the build** (the list is in the ledger's rulings).

## Problem

ZumiBot has one user. A session cookie opens every RPC method (about 320), every page and every HTTP route. The owner
wants to let another person in to **one thing only**: a chat, a group room, or an agent, and nothing else in the
system. The existing [share links](../../architecture/chat-export.md) don't fit: they are frozen, read-only HTML pages,
and the guest can't talk.

## Goals

- The owner makes an **invite link** for one chat, one room or one agent, with an expiry and a guest name.
- Whoever opens the link can read and write in that scope, live, and nowhere else.
- The owner can see live invites and revoke any of them; a revoke cuts the guest off at once.
- Guest messages are marked as the guest's in the owner's view.
- Keep the owner's machine safe: a guest can never approve a tool call, see the vault, files panel, settings, other
  chats or the agents folder.

## Non-goals

- Accounts, passwords or 2FA for guests. The token is the key, as with share links.
- Roles on the main hub. The main `/ws` stays owner-only, unchanged.
- Guests editing, forking, resending, archiving, exporting, using `/` commands, picks, voice, terminals, Run buttons,
  side questions (`/btw`), to-dos, attachments (v1; see Later).
- Local mode. The server listens on `127.0.0.1`, so an invite only works on a VPS server behind its proxy. The dialog
  says so in Local mode and creates nothing. **Changed in the build:** the guest routes are wired in Local mode too (an
  empty store: `/invite/*` is a 404, `/guest/ws` closes) and `invites:create` refuses; Settings › Invites is listed on a
  VPS server only.
- Several guests sharing one invite with separate identities. One invite = one guest name. Make two invites for two
  people.

## Approach

Build on the share-link pattern, beside it, not inside the main app:

1. An **invite store** like `ShareStore` (token, scope, expiry, revoke).
2. `GET /invite/<token>` before the gate swaps the token for a **guest cookie** and redirects to a **guest page**.
3. The guest page talks over a **separate socket, `/guest/ws`**, to a **second hub** (`createHub` again) whose handler
   map holds a small **allowlist** of guest methods. Every method checks its chat id against the invite's scope.
4. The guest hub gets a **filtered copy** of server events: only those that name a chat in the invite's scope.

Why not role checks on the main hub: one forgotten check among 320 methods leaks the whole system. With a separate
hub, a method that is not on the list does not exist for the guest (fails closed). The main gate is untouched: a guest
cookie is not a session cookie, so every owner route and `/ws` still refuse it.

## Scope kinds

```ts
// shared/src/invite.ts
export type InviteScope =
  | { kind: 'chat'; chatId: string }   // a single chat or a group room (a room is a chat with meta.group)
  | { kind: 'agent'; agent: string }   // the guest starts their own chats with this agent
```

- **chat**: the guest sees that chat's items and can send, stop and answer its question and plan cards. Rooms are the
  same kind: `GroupService` already runs a room as a chat with `meta.group`, and `chats:send` already routes there.
- **agent**: the guest can make new single chats with that agent. Such a chat stores `meta.invite = <inviteId>`; the
  guest's scope is "chats whose `meta.invite` is mine". The owner sees these chats in the sidebar, marked with a guest
  badge. **Changed in the build:** they are not moved into a sidebar group named after the guest (the owner can group
  them by hand); the header's `Shared with Ali` chip is the mark, and a chat whose agent invite ended keeps `Guest chat`. The guest picks no folder: the chat gets a scratch folder, as a sidebar
  group's **+** does today. A Codex or other-engine agent works the same way, since the send path is shared.

The scope check is one pure function, `inScope(invite, chatMeta)`, used by every guest handler and by the event filter,
so both always agree.

## Data

`invites.json` in the data dir (0600), written atomically through a queue, like `shares.json`:

```ts
export interface Invite {
  id: string            // names the invite for Revoke; never the key
  tokenHash: string     // sha256 of the 32-byte random token; the token itself is shown once and never stored
  scope: InviteScope
  guestName: string     // 1–40 chars, shown on the guest's messages
  createdAt: number
  expiresAt: number     // ttl: 1h, 1d, 7d, 30d (same set as share links, no never)
  spendCapUsd: number | null // null = none; see Safety
  spentUsd: number
  allowPlans: boolean   // added in the build: the "Let the guest approve plans" switch
  revokedAt?: number
}
```

- A token is hashed, unlike a share link's: it opens a live, writable session, so a leaked data folder must not leak
  working links. The link is shown once at create time with a **Copy** button; it can't be shown again (make a new one).
- At most 50 live invites (`INVITE_MAX`).
- An unreadable `invites.json` reads as no invites (fails closed), as `shares.json` does.
- Not synced by `sync.mjs` (each server has its own).
- A deleted chat revokes its chat invites (`chatRemoved`). An agent removed or renamed: invites for the old name are
  revoked (rename is a move elsewhere; for guests, a revoke is the safe way). Add to the rename order in `agents:save`.
  **Changed in the build:** a revoke also stops the chats the guest started (agent scope), and `agentExists` is async
  because `AgentStore.list` reads the agents folder.
- Hourly sweep drops expired and revoked invites older than a day.

## HTTP and cookie

- `GET /invite/<token>` is routed **before the gate**, next to `/share/`. A valid, live token: set cookie
  `cb_guest=<token>` (`HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, `Max-Age` up to the invite's expiry), then 302 to
  `/guest`. Anything else: the same plain 404 page as share links ("This link has expired or was revoked."), never the
  sign-in page. Rate-limited per IP with the existing `createLimiter`, so tokens can't be guessed by brute force
  (32 random bytes make that moot, but a flood should still be cut off).
- The cookie holds the token, and the server looks up `sha256(token)`. Opening the link on a second device works: it
  is the same guest.
- `GET /guest` (and its assets under `/guest/assets/`) is served when `cb_guest` names a live invite; otherwise the same
  404. Its CSP is as strict as the main app's. **Changed in the build:** Vite's guest page links `/assets/<hash>.js`, so
  a live guest cookie may also GET `/assets/*` (public bundle code, no data); every guest answer is `no-store` and
  `noindex`, and a bare `/invite` is a 404.
- Owner's own pages are unchanged: `cb_guest` is not `cb_session`, so `createGate` refuses it everywhere else.
- If the browser also holds an owner session, `/guest` still runs as the guest (the page only ever talks to
  `/guest/ws`), so the owner can open their own link to test it.

## The guest socket

`/guest/ws` upgrade: needs our own `Origin` (as `/ws`) and a `cb_guest` cookie for a live invite. The connection is
attached to a **guest hub**, `createHub(guestHandlers, { isValid })`, keyed by invite id:

- `isValid(inviteId)` is false once the invite is revoked or expired, so the ping loop closes the socket with
  `CLOSE_SIGNED_OUT`, and revoke also calls `guestHub.closeSession(inviteId)` at once.
- Handlers are **connection-aware** (`connHandlers`), so each call knows which invite asks.

### Allowlist

| Method | chat scope | agent scope | Notes |
| --- | --- | --- | --- |
| `guest:me` | yes | yes | Guest name, scope kind, chat title or agent name and display, expiry. No ids beyond what the page needs. |
| `guest:chats` | the one chat | the guest's chats | Title, id, running, last activity. |
| `guest:newChat` | no | yes | Makes a chat with the agent, `meta.invite` set. Max 20 per invite. |
| `guest:items` | yes | yes | Loads the chat's items, strips them (below), pages them through the guest feed. |
| `guest:send` | yes | yes | Text only: no attachments, picks, commands, steer or `/todo`. Goes through the same `TaskQueue` path as `chats:send`, with `from: { kind: 'guest', name }`. A leading `/` is sent as text. |
| `guest:stop` | yes | yes | `chatService.stop`. |
| `guest:answerQuestions` | yes | yes | The agent's `AskUserQuestion` to the guest. |
| `guest:answerPlan` | yes | yes | Only when the invite allows it (Safety). |

Not on the list: everything else, including approvals, `chats:edit/resend/fork`, files, folders, settings, agents,
vault, search, usage, processes, terminals. Each guest handler validates args with `rpc/args.ts`, as today.

### What a guest sees

`guest:items` and the event filter both pass items through `forGuest(item)`, a pure function in
`shared/src/invite.ts`:

- Kept: user messages (the guest's own marked by `mine` styling, no literal "You" label), agent replies, question and
  plan cards, a short "Waiting for the owner to approve a step" line in place of
  an approval card, errors as a fixed sentence.
- Removed: **thinking rows and `thought` deltas, always** (changed in the build: the draft said "if the chat shows
  thoughts"; dropping them is the safe subset and a Later item), approval cards' detail (command, path), tool rows' input and output (a guest sees "Used a tool" style
  summaries only, from `toolSummary` names, no arguments), vault cards, file changes, Restore, dispatch entries, side
  questions, to-dos, X-ray, costs, folder and worktree info, process and terminal items.

Tool inputs and outputs can hold file contents, paths and secrets from the host, so they never reach a guest.

### Events

The app's `ctx.broadcast` gets a second sink: `guestHub.broadcastFiltered(e)`. For each guest connection it forwards
only `chats:push` for chats in that invite's scope, and of its `ChatPush` kinds only `delta` (reply text; thought text
only if the chat shows thoughts), `items` (each item through `forGuest`) and `approvals` (reduced to "waiting for the
owner" or not; on the guest wire these are `items`, `waiting` and `chat`). `meta` goes as a guest view (title, running, paused) never the full `ChatMeta` (it holds the folder,
worktree and session ids); `peerAsk` is dropped. All other events (sidebar, vault, `approvals:changed`, notify,
`chats:turnCost`, peers…) never reach a guest socket.

Because `forGuest` can drop items, the guest's list is shorter than the owner's, so the owner's `seq`/`base`/`from`
numbers don't fit. The guest hub keeps its own small items feed (a second `itemsFeed` over the filtered lists), so the
guest page still gets numbered deltas and can reuse `state/itemSync.ts` and `resync.ts`.

## Message author

The user `ChatItem` (`shared/src/types.ts`) already has `from?: string` for the asking agent in an A→B chat. Guests get
their own field, `guest?: { name: string; invite: string }`, so nothing that reads `from` as an agent name mistakes a
guest for one. The
owner's chat view shows "Ali (guest)" with a badge; export, search and recall treat it like a user message labelled
with the name. The prompt the agent receives starts with `[Ali, a guest]` so the agent knows who is talking (the owner
may want the agent to behave differently with guests; that is up to the agent's prompt).

## Safety

The agent runs the `claude` CLI on the owner's server with its tools. A guest who can chat can ask it to run Bash,
read files, or spend money. Five rules:

1. **Approvals go to the owner, never the guest.** Tool approval cards in an invite's chat stay in the owner's view
   (and the owner's notifications, Inbox and Jev as today). The guest sees "Waiting for the owner to approve a step".
   Remembered approvals still apply, as they do for the owner's own messages, and the create dialog says so.
2. **Plan approval**: off by default. With it off, a plan card waits for the owner like an approval. A dialog
   checkbox, "Let the guest approve plans", turns it on.
3. **Spend cap per invite**: the create dialog's cap (default $5, empty = none). **Changed in the build:** it is not
   a `CapScope` in `core/caps/`; `InviteService.turnCost` adds each turn's spend (from `TurnCost` events, by chat id) to
   every live invite that covers the chat. Reaching a cap stops the running turn once and refuses `guest:send` and
   `guest:newChat` with `This invite reached its spend cap`; the owner makes a new invite to go on (revokes the old one
   and makes another). For a chat or room invite the cap counts all spend in that chat, the owner's turns included.
   **Changed after the final review:** a stop is kept per turn (chat, agent, start), so every over-cap turn is stopped on
   its first cost event, and a queued guest message is dropped (the guest sees the cap text as a notice) when its chat is
   over any covering invite's cap. An agent on an engine with no USD cost (ACP, Antigravity, AG-UI) cannot be capped, so
   a capped invite refuses its guest sends there.
4. **No ZumiBot bridges on a guest's turn (final-review ruling).** A turn a guest's message started runs without every
   no-card ZumiBot bridge: recall, asks, Zumi Bot's automations (never writable), vault list, screen and input, background
   processes, and the owner's claude.ai connector reads (refused before any card). The agent does not even see those
   tools. Only the chat's own to-do list stays. A room's member turns count as guest turns once a guest has written in
   the room, until it ends. The agent's own tools keep the owner's approvals: what the owner set to always allow, or
   allowed in its own settings, still runs for a guest's message (an agent invite lends the agent's powers).
5. **A paused chat refuses guests** (`The owner paused this chat`): a guest's message would otherwise end the owner's Pause.

Other rules:
- **Changed in the build:** council rooms refuse guests (`Guests cannot write in a council room`): `CouncilService` has no
  slot for the guest's name.
- Owner-only actions in the chat (Edit, Resend, Fork, mode and effort pickers) keep working for the owner. A mode or
  model change applies to guest turns too.
- A guest cannot change the chat's permission mode, model, effort or folder.
- **Changed in the build:** no audit entries. `AuditRecord` is per tool call; each stored guest message carries
  `guest: {name, invite}`, which is the record. (The draft sent every guest send, stop and answer to `core/audit/`.)
- No secret, token or cookie value in logs, URLs or errors. The token is only ever in the `/invite/<token>` path once,
  then in the cookie.

## Owner UI

- **Invite…** in the chat/room row menu (sidebar and Archived) and in an agent's sidebar menu. **Changed in the build:**
  not in a chat header menu (there is none) or Agent Studio; the header chip's menu revokes in one click.
- Dialog: guest name, **Expires after** (1h, 1d, 7d, 30d), spend cap, "Let the guest approve plans", the remembered
  approvals note, **Create invite**. Then the link with **Copy**, shown once.
- The same dialog lists the scope's live invites: name, expiry, spent / cap, **Revoke**.
- A guest chat or room shows a small "Shared with Ali" chip in its header, with a **Revoke** in its menu.
- Settings › **Invites**: every live invite across the server, with Revoke all.

## Guest page

A second frontend entry, `frontend/guest.html` → `src/guest/main.tsx`, built by Vite next to the main one. It reuses
Markdown, the question and plan cards and the item sync modules; **changed in the build:** the message list and
composer are slim guest versions (`GuestMessages`, `GuestComposer`), since the owner's are too tied to the owner's state. Its own
small `net/guestApi.ts` on `net/rpc.ts`, pointed at `/guest/ws`. No sidebar, no settings, no rail.

- chat scope: the chat, full width, with its title.
- agent scope: a slim list of the guest's chats with **New chat**, and the chat.
- Header: "You are chatting as Ali · expires in 6 days". On `CLOSE_SIGNED_OUT`: a full page "This invite has ended."
- Light and dark, LTR and RTL, phone width, like the main app.

The guest page gets no service worker and no push notifications in v1.

## Where code goes

- `shared/src/invite.ts`: types, `INVITE_MAX`, TTLs, `inScope`, `forGuest`, `isInvite`.
- `backend/src/core/invites/`: `inviteStore.ts`, `inviteService.ts`.
- `backend/src/http/guest.ts`: `/invite/<token>`, `/guest`, its assets, the cookie.
- `backend/src/rpc/guestHub.ts` (the second `createHub` and the filtered broadcast) and
  `rpc/handlers/guestHandlers.ts` (the allowlist).
- `backend/src/rpc/handlers/invitesHandlers.ts`: owner methods `invites:create`, `invites:list`, `invites:revoke`
  (on the main hub).
- `backend/src/wiring/invites.ts`: one `wireInvites(ctx, needs)` call in `app.ts`.
- Frontend: `InviteDialog.tsx`, `InvitesSettings.tsx`, `src/guest/`, `net/guestApi.ts`, a pure `state/invites.ts`.
- Docs: new `docs/architecture/invites.md`, an index line in `CLAUDE.md`, a folder pointer, `data.md` (the new file),
  `auth.md` (the second cookie and socket), and a user-docs page in `zumi-bot-docs`.

## Tests

- `inScope` and `forGuest` (shared, pure): each scope kind; every item kind is kept, summarised or dropped as listed.
- Invite store: create, hash only stored, expiry, revoke, unreadable file fails closed, the cap of 50.
- HTTP: `/invite/<bad>` = 404 (not a sign-in page); a good token sets the cookie and redirects; `cb_guest` alone gets
  302 to `/login` on `/`, 401 on `/api/*`, and a refused `/ws` upgrade; `/guest/ws` needs our `Origin`.
- Guest hub: an owner method name (`chats:list`, `vault:list`, `approvals:addCli`) answers "Unknown method"; a
  chat id outside the scope is refused; agent scope can't reach the owner's chats with the same agent.
- Events: a push for another chat never reaches a guest socket; a vault or sidebar event never does.
- Revoke closes the guest socket at once; expiry does at the next ping.
- Approvals: a tool request in a guest's chat shows as a card to the owner and as the waiting line to the guest.
- Spend cap: reaching it stops the turn and refuses sends (in `InviteService`'s tests).
- E2E: owner creates an invite, a second browser context opens it, sends, gets a reply, the owner revokes, the guest
  page shows "This invite has ended."

## Later (not v1)

- Attachments for guests (needs a guest-scoped staging route and size cap).
- Read-only invites (a "watch only" switch).
- Guest notifications through the service worker.
- Several named guests in one room, each with their own invite (works already if each gets an invite to the same
  room; a later version could show them as room members).

## Open questions

1. Guest chats from an agent invite: keep them after the invite ends (owner can read them), or archive them
   automatically? Decided: keep, archive is the owner's choice.
2. Should the agent's prompt get a fixed guest note ("this person is a guest, don't reveal files outside the task"),
   or leave it to each agent? Decided: the `[Ali, a guest]` prefix only; the owner can make a guest-facing agent with
   limited tools for stronger limits.
