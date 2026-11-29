# Fleet view: every server in one desktop window

Status: draft for approval, 2026-11-28.

## Intent

The user runs three ZumiBot servers: Local mode on the PC, a VPS, and a Mac on the tailnet (`https://zumibot-mac.tail73f97a.ts.net`, where routines and workflows run). The desktop app connects to one at a time; Switch server stops the PC's Local server and reopens the picker. What the user switches for, in their words: **answering approvals waiting on the Mac and VPS, and easily toggling between servers.**

Fleet view keeps every server loaded in the one desktop window, puts a server rail on its left edge for one-click (or one-key) switching with per-server badges, and merges every server's waiting items into the **home** server's Inbox (the first server in the list; the PC for this user), where they are answered in place.

## Goals

- Switch between servers instantly: no reload, no lost draft or scroll position, no stopping the Local server.
- See at a glance which server has something waiting, an unread reply, or a reply running.
- Answer a waiting item from any server in the home server's Inbox, without switching to the server it waits on: tool approvals, questions (`AskUserQuestion`), plans (`ExitPlanMode`), browser and desktop handoffs, workflow Approval steps, and to-do card questions.
- Get desktop notifications from every server, not only the one on screen.

## Non-goals

- **Inbox Messages stay per server** (the user's choice). Workflow Notify messages are read on the server that filed them; that server's rail icon shows a mark while it has a new message (see The rail), and its own Inbox shows them as today.
- **Other servers' Inboxes stay their own** (the user's choice, for trust; see Security). Only home's Inbox shows other servers' waiting items; the VPS and Mac pages never receive another server's data. Ctrl/Cmd+1 goes home.
- **Chats are not merged.** The sidebar's chat list, search, agents, routines and workflows stay per server.
- **Browser tabs are unchanged.** Fleet view is the desktop app only; a browser tab of any server works exactly as today.
- No server-to-server trust, pairing or cross-origin access: servers never talk to each other.
- The island stays on one server (below); a fleet-wide island is later work if wanted.
- No change to sign-in, sessions or the server's auth.

## Anti-goals (a failure even if it works)

- One server being slow, down, signed out or on an older version makes the window or another server's view unusable.
- An answer reaches the wrong server, or a card is shown that the receiving page can render wrongly (a card from a different version that looks fine but sends the wrong decision).
- A single-server user sees anything new: with one server in the list the window looks and behaves exactly as today.
- Quitting or closing asks about replies on the VPS or Mac (only the Local server is ever stopped by the app).

## Constraints found in the code

- The shell never bundles the UI; it loads each server's own pages (`desktop-shell.md`). The preload's origin is fixed when a `webContents` is created (`--zumibot-origin`), which is why `windowFor` makes a new window per origin today. One `webContents` per server fits this as is.
- Each server accepts its WebSocket and writes only from its own `Origin` (`auth/guard.ts`), and cookies are `SameSite=Lax` (VPS) or `Strict` (`cb_local`). A page from one server cannot reach another. So data between servers must pass through the shell's main process.
- Cookies are per host in Electron's default session, so the VPS, the Mac and `cb_local` on `127.0.0.1:<port>` coexist in one session; each signed-in VPS-mode server keeps its 30-day cookie.
- Each page already builds its own waiting list (`waitingEntries` in `frontend/src/state/inbox.ts`) and already answers it (`sendInboxAnswer` in `App.tsx`). Each page already registers its own desktop notification device (random id in that origin's `localStorage`).
- `notifier.closeAll()` runs on every server switch today, and `island.setOrigin` follows the connected server.
- Electron 45: `WebContentsView` and `BaseWindow`/`contentView.addChildView` are available.
- Frontend tests cover only pure modules in `src/state/` and `src/net/`; logic goes there, not in components.

## Approaches considered

1. **Server rail, every server kept loaded.** Instant switching, badges, notifications from all; answering means one click to the owning server's Inbox. No server change beyond reporting counts. Smallest.
2. **Rail plus answering in place (picked).** Approach 1, plus each page shows the other servers' waiting items in its own Inbox and answers them through the shell, which hands the answer to the owning server's page. Reuses the existing card components, since every server serves the same frontend. Roughly twice approach 1.
3. **Federated UI.** One UI talks to all servers directly: pairing tokens, cross-origin access, every request routed by server. The only one that also works in a phone browser, but the largest by far, it changes auth (a security risk), and it does nothing more for the desktop than 2.

The user picked 2: answering Mac and VPS approvals is the main reason to switch, and 2 removes that switch. They then narrowed it to **home only**: only the home server's page receives and answers other servers' items, so the internet-facing VPS page never holds the PC's or the Mac's data.

## Design

### Server list (`server.json` v2)

`server.json` in userData grows from one choice to a list: `{v: 2, servers: [{id, kind: 'local', port, label} | {id, kind: 'vps', url, label}], selected: id, lastTheme}`. `id` is random (8 hex), stable across renames; `label` is user text, 1 to 24 characters, defaulting to "This PC" for Local and the URL's first host label otherwise (`zumibot-mac`). At most one Local entry, at most 9 servers, no duplicate origin. A v1 file (`{kind, url|port, lastTheme}`) reads as a one-server list and is written back as v2 on the next save. Same rules as today per entry (`parseServerChoice`: https only, loopback http only unpackaged). Written atomically, 0600, as today. *Call: 9 so each server has a Ctrl+digit.*

The **first server in the list is home**: its Inbox is the only one that shows other servers' waiting items, it carries the island, and it is selected at start if `selected` is missing.

### Window

The main window becomes a `BaseWindow` (or a `BrowserWindow` whose own page is the rail; the builder picks) holding:

- the **rail**, a shell page (`src/pages/rail.html`, plain HTML/JS like the picker, `zumibotPages`-style bridge of its own), `RAIL_WIDTH` 56 px on the left edge; and
- **one `WebContentsView` per server**, filling the rest; only the selected one is visible.

**One server in the list: no rail**, and the single view fills the window, so a single-server user sees today's app.

Every view is created at start (not lazily), so every server's badges and notifications work from launch, and stays loaded. Server views get `backgroundThrottling: false`, so a hidden server's socket reconnects and reports promptly; its waiting items feed home's Inbox. *Call; the builder should check memory with three views and note it in the doc.*

Everything today's main `webContents` gets now happens **per view, bound to that view's origin**: the navigation lock (`lockToOrigin`), window-open denial, permission handler (`isPermissionAllowed`), zoom (one saved factor applied to every view on `did-finish-load`, and the zoom keys act on the selected view and save for all), theme (`setTheme` from the selected view only), attachments, the login redirect and the error page (each loads in its own view; Retry retries that view), the save-before-close request, and the click relay. The rail and the selected view share the window's focus; Ctrl/Cmd+digit and Ctrl/Cmd+Shift+S are caught in `before-input-event` on every view and on the rail.

**Switching**: click a rail icon or press Ctrl+1 to Ctrl+9 (Cmd on a Mac). The view is shown, the previous one hidden; nothing reloads, nothing is stopped, notifications are not closed. `selected` is saved.

**Quiet start** (`--hidden`): the window stays hidden while the home server connects, with today's retry rules applied to the home view; other views connect in the background and show their own error or sign-in state on the rail. Only the home view's sign-in page ends a quiet start.

**Retry** (*call*: at login the Mac on the tailnet is often not reachable yet, and a Mac view stuck on its error page would mean no badges, no notifications and no cards from it): every view on its error page retries on its own, forever, with backoff (10 s, doubling, capped at 5 min), whether hidden or selected, and resets the backoff on success. A retry loads the server's URL in that view only; it never reloads a view that is on an app page. The error page's Retry button retries at once and resets the backoff. A view on its sign-in page never retries: only the user can sign in.

**Close and quit**: unsaved agent edits in **any** view ask first (save-before-close is asked of each dirty view in turn, the one asked shown while it asks); running replies and background processes are counted on the **Local** server only, as today, since only it stops on quit. VPS and Mac replies keep running.

### The rail

A column of icons, one per server, in list order, then **+**. An icon shows the label's first one or two letters (a tooltip shows the full label and origin) and, from that server's last report:

- an **amber count** of waiting items (that server's own Inbox Waiting count, `99+` cap, the same rule as `countText`);
- a **blue dot** for an unread reply;
- an **envelope mark** while that server has a new Inbox message (`anyNewMessage`: a message newer than the server's `seenAt`, neither archived nor deleted), so workflow results on the Mac are noticed without switching to it;
- a **ring** while any reply runs there;
- a state when there is no report: **connecting** (dim), **sign in** (a lock; that server shows its sign-in page), **unreachable** (red slash; it shows the error page), **older server** (no badges; the page never reported, so its counts are unknown, and a tooltip says to update it).

The selected icon is marked. **+** opens the server manager. The rail follows the theme the selected view last set (`lastTheme`, light/dark), and the accent stays neutral.

### Server manager

Today's picker page grows into the list: each server with its label (editable), origin and **Remove**; **Add server** with today's Local / URL choice; drag or up/down to reorder (moving a server to the top makes it home). The top entry is marked **Home**, with one line under the list: "Home shows every server's waiting items. Keep the server you trust most at the top." (*call*). It opens from **+**, from Ctrl/Cmd+Shift+S and `zumibot --switch-server`, and from Settings' **Switch server** button, which reads **Servers…** once the list has two or more servers (with one it keeps today's label, per the single-server anti-goal). It shows in the content area with the rail still there.

There is **no one-step "switch to" that replaces a server** (*call*): moving from one server to another is Add, then Remove, so a running Local server is never stopped by a click meant to look at another server. A single-server user who opens it sees their one server, **Add server** and **Remove**; adding turns the rail on. Removing the Local server runs today's guard (unsaved edits, running replies, background processes: Stop & Remove / Cancel) and stops it; removing a VPS-mode server drops its view and closes its notifications. Removing the last server opens today's first-run picker. Adding a server creates its view at once.

### Status reports (page → shell)

A new optional bridge member, present only on fleet shells:

```ts
fleet?: {
  report(r: FleetReport): void
  onWaiting(cb: (others: FleetWaiting[]) => void): () => void
  answer(serverId: string, key: string, answer: InboxAnswer): Promise<FleetAnswerResult>
  onAnswer(cb: (key: string, answer: InboxAnswer) => Promise<FleetAnswerResult>): () => void
  open(serverId: string, target: FleetOpenTarget): void
  onOpen(cb: (target: FleetOpenTarget) => void): () => void
}
```

Every server view gets the same members; **the shell decides each view's role when a call or event happens**, not the preload, because home changes when the list is reordered while a view's preload arguments are fixed at creation. Every view may `report`, and receives `onAnswer` and `onOpen` for its own items. Only the current home view receives `onWaiting`, and the shell refuses `answer` and `open` from any other view.

`FleetReport = {v: FLEET_V, counts: {waiting, unread: boolean, running: boolean, newMessages: boolean}, waiting: FleetEntry[], chats: FleetChat[], agents: FleetAgent[]}`. The page sends it on change, trailing-debounced 300 ms, and once on load. `waiting` is the page's own `inboxEntries`; `chats` holds only what a card header needs for the chats those entries name (`id`, `title`, `inFlight`, `asked`, room members' names); `agents` only `name`, `color`, `icon`, `provider` of the agents named (never `filePath`, prompts or commands). The types and their validators live in a new `shared/src/fleet.ts` (no imports from the frontend), used by the preload, the shell and the page.

`FLEET_V` is an integer in `shared/src/fleet.ts`, bumped whenever `WaitingEntry`, an item shape a card reads, or `InboxAnswer` changes in a way an older page would render or send wrongly. A test pins a fixture of each entry kind so a shape change fails until `FLEET_V` is bumped.

**Versions are compared page to page, never against the shell** (*call*: the shell, the Local server's downloaded builds, the VPS and the Mac all update on their own schedules, so a shell check would break answering in place after every bump until everything updated). The shell checks only the envelope: `v` is an integer, `counts` has its four fields, the caps, `serverId` known, keys bounded strings, and the JSON is plain data. Entries, chats, agents and answers pass through it as opaque JSON. Home's page compares the sender's `v` with its own `FLEET_V` and renders that server's entries only on a match; the owning page parses an answer (`parseInboxAnswer`) with its own version's rules before acting.

### Merged Waiting (shell → page)

The shell keeps each server's last report in memory only (never on disk, never logged). It sends **the home view's page only** `onWaiting` with every other server's entries: `{serverId, label, v, entries, chats, agents}` per server (`v` the sender's `FLEET_V`), or `{serverId, label, v, entries: [], unusable: 'size'}`; home's page treats a `v` other than its own as `unusable: 'version'`. Home's own entries are relayed nowhere (only its counts are used, for its rail icon). The shell sends again when any report changes, when home's page loads, and when a server is added, removed, renamed or drops out. A server whose view is not on an app page (sign-in, error, crashed, reloading) has its entries removed at once, never shown stale.

When home changes (a reorder, or home removed), the old home's page gets `onWaiting([])`, so it drops every foreign card, and the new home gets the full list. While home's own view is on its sign-in or error page, or home is an older server with no `fleet` member, no page shows foreign items; the rail badges still show where things wait.

The page (`state/fleet.ts`, pure):

- interleaves foreign entries with its own, oldest first, keyed `<serverId>/<key>` so keys never collide;
- gives each foreign card header a **server chip** (the label) before `@agent in <title>`; its own cards get none;
- renders foreign entries with the same `InboxCard` and card components, passing the foreign server's `chats` and `agents` for that card;
- renders a foreign card's Markdown (plans, questions) **without images**, using the existing no-image mode workflow notes use, and **without in-app links**: a relative URL in another server's text would resolve against home's server, and an image would make a request from home's page. Such a link shows as plain text. *Call.* The Markdown renderer already has no raw HTML, so foreign text is treated like agent output is today;
- shows a server that sent `unusable` as **one line** per server: "<n> waiting on Mac · Open on Mac →" (version) or the same for an entry too large to pass (size); *call: never half-render a card it may not understand*;
- on home, the **rail Inbox count** in the app's own sidebar becomes own + foreign (the list's length, so the two still agree); the Agents badge, the Routines and Workflows dots and row badges stay own-only. Every other server's page shows its own Inbox and counts exactly as today.

Caps (*calls, the builder may tune*): 100 entries and 2 MB of JSON per report; one entry over 256 KB (a huge file write) is sent as a stub and shown as the "Open on <server> →" line. The shell checks the caps again before relaying.

### Answering in place

1. The user presses an answer on a foreign card in home's Inbox. The page runs today's hold (`useInboxHolds`, the answered line) and calls `fleet.answer(serverId, key, answer)`.
2. The shell checks the sender is the **home** view, that it is the selected view, its main frame on its own origin, that the view had real user input (mouse or key, from `before-input-event` and `input-event`) in the last 3 s, that `serverId` is known and not the sender's own, that `key` is a bounded string, and that `answer` is plain JSON under 64 KB (envelope only, see Status reports).
3. It forwards `(key, answer)` to the owning view's page through `onAnswer`. **The owning page parses the answer (`parseInboxAnswer`), looks the key up in its own current entries and answers through its own `sendInboxAnswer`; it never acts on entry data that came through the shell.** A key it no longer has resolves `{ok: false, error: 'Already answered or gone'}`; an answer that does not parse or does not fit the entry's kind resolves `{ok: false, error: 'This answer does not fit its card'}`.
4. The result returns to the asking page, which settles the hold as today (a failure shows the card again with the reason). No answer after 15 s settles as a failure ("No answer from <label>").
5. The owner's next report drops the entry, which removes it everywhere.

The home check keeps every other server's page from answering anything but its own cards; the user-input check stops home's page from answering with no click (see Security). *Call.*

### Opening a foreign item

**Open chat →**, **Open run →**, **Open to-do →**, **Show on desktop**, and **Open Desktop/Browser** on a foreign card call `fleet.open(serverId, target)`. The shell accepts it from the home view only, with the same user-input check, then selects that server's view and sends the target to it through `onOpen`, which opens it as the island's `onIslandOpen` does today (`FleetOpenTarget` = chat with optional live view and point, run, or to-do; validated like `parseIslandOpenTarget`).

### Notifications

Each server's page keeps registering its own desktop device and sending `desktop:notify` from its own view. The shell:

- tags each notification by server (`<serverId>:<tag>`), so two servers' tags never replace each other, and closes by chat or tag within that server only;
- prefixes the title with the label when the list has more than one server ("Mac · deployer is waiting");
- on click, selects that server's view, shows the window, and hands the click to that page as today;
- no longer closes all notifications on a switch, only those of a server that is removed.

Presence is unchanged: a hidden view's page is not visible, so it never counts as looking, and every server notifies the desktop while its view is hidden.

### Island and tray

The island stays bound to the **home** server (first in the list): `island.setOrigin` follows the home view's app page, not the selected view, and **Open in ZumiBot** selects the home view. `island.json` is unchanged. Reordering so another server is home moves the island and the merged Inbox to it together. The tray is unchanged.

### Older servers and older shells

- A **server older than the shell** has no `fleet` calls: it never reports, so its rail icon shows no badges and the "older server" tooltip, and home shows nothing from it. Switching to it and everything in it work as today. If home itself is older, no page shows foreign items until it is updated or another server is moved to the top.
- A **shell older than the server** has no `fleet` member: the page sends nothing and shows only its own Inbox, as today.
- A server on a different `FLEET_V` is relayed as `unusable: 'version'` (above).

## Security

- The `fleet` bridge is exposed only on a view whose preload origin is that view's own server origin and only to the main frame, as `zumibotDesktop` is today; every `fleet:*` IPC handler checks the sender is that view's main frame on its origin, and re-validates every argument.
- **Trust change, stated plainly:** today a server's page sees nothing of another server. With fleet view, **the home server's page** holds every other server's waiting items while the desktop app runs (tool inputs, which can carry commands, paths and tokens; chat titles; questions; plans), and can ask the shell to answer them. Every other server's page receives nothing from other servers and can answer only its own cards (the user's choice: home only). A compromised home server could read the other servers' waiting items and, at the moment the user clicks anything in its page, send an answer to one; the shell's user-input check stops answers with no click at all, but it cannot stop a page that relabels its own buttons. For this user home is the PC's Local server, reachable only on loopback, so the internet-facing VPS never holds the PC's or the Mac's data. The server manager says to keep the most trusted server at the top.
- **Data flowing into home's page.** Every other server's report is rendered in home's origin. A compromised VPS or Mac can put any text in its entries; the worst it gets is a card in home's Inbox whose answer goes back to that same server, since an answer is routed by the entry's `serverId` and checked by the owning page. Foreign text is rendered with no raw HTML, no images and no in-app links (Merged Waiting), so it makes no request and cannot run code in home's page; a rendering bug that broke that would hand a server's code the home origin, which is why foreign entries go only through the card components and their Markdown, never `dangerouslySetInnerHTML`.
- Relayed data lives in the shell's memory only: never written to disk, never logged, never put in a URL or notification text.
- An owning page answers only its own current entries, looked up by key.

## Testing

- `shared/tests/fleet.test.ts`: report and answer validators (extra fields, oversize, bad kinds), the `FLEET_V` fixture pin per entry kind.
- Desktop pure helpers (new `fleetServers.ts`, `fleetRelay.ts`, `railState.ts` or similar): v1 → v2 migration, list rules (one Local, 9 max, no duplicate origin, labels), relay routing (to home only, never home's own entries, drop on non-app page, caps, `unusable`, old home cleared and new home filled on a reorder), `answer` and `open` refused from a non-home view, notification tag namespacing, rail state from reports and view states, the user-input window.
- Frontend `state/fleet.ts`: merging and ordering, key namespacing, the server chip, `unusable` lines, the combined count, foreign Markdown options (no images, no in-app links).
- `e2e:desktop` (see `docs/architecture/e2e.md`): two servers, A home (Local plus a second local server started in VPS-mode test setup, or two fake servers): switch with the rail and Ctrl+2 without a reload; a card waiting on B answered from A's Inbox lands on B, the badge and the line clear; B's Inbox shows none of A's cards; moving B to the top moves the merged Inbox to B; a single-server run shows no rail.

## Docs to update

- New `docs/architecture/fleet.md` (an index line in `CLAUDE.md`, a pointer in `zumi-bot-desktop/src/main/CLAUDE.md`), and updates to `desktop-shell.md` (window, island, quiet start, close), `inbox.md` (foreign entries), `notifications.md` (tags, prefix).
- A user page in `zumi-bot-docs` (Desktop app › Several servers) and a `CHANGELOG.md` line.

## Left to the builder

- `BaseWindow` with a rail view or `BrowserWindow` whose page is the rail; how views are attached and resized.
- File and function names, how `index.ts`'s single-window globals (`shell`, `choice`, `editorDirty`, `clickRelay`) become per-view state, and the order of the refactor.
- The rail's look within the rules above (size, letters vs. an icon, badge placement), styled with `picker.css`'s tokens.
- Exact debounce, timeout and size numbers within the stated defaults.
- Whether the manager is a view of its own or loads in the selected view's place.
