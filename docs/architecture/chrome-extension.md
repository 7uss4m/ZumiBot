# Chrome extension

ZumiBot in the side panel of the user's own Chrome: real chats, and a click on any element of any site puts it in the message
box. The pages may be signed in, so of them **only what the user clicked leaves the browser, at Send, and they see it first**. The
one exception is the open tab, which an agent may read and use **after the user's Allow, until that reply ends** ([below](#the-open-tab)).
Code name `webpick`, because "extensions" already means Claude Code's ([Extensions](extensions.md)).

The extension is a thin shell. The chats are the server's own page, `/panel`, in a frame: the app itself in one more page mode,
so nothing of a chat is built twice and it updates with the server.

| Part | Files |
| --- | --- |
| Protocol, caps, element check | `shared/src/webPick.ts`; page and shell messages, paths, the fixed id: `shared/src/webPanel.ts` |
| Page-side readers (also the agent's browser's) | `shared/src/pickRead.ts` |
| Pairing, panel sign-in, keeping a pick | `core/webpick/{webPickStore,panelAccess,webPickRecorder}.ts`, `http/webPick.ts`, `rpc/handlers/webPickHandlers.ts` |
| Panel routes, its socket and lists | `http/panel.ts`, `rpc/panelHub.ts`, wired in `wiring/webPick.ts` |
| Panel page | `net/panel.ts`, `state/panel.ts`, `usePanelShell.ts`, `PanelPage.tsx`, `panelPage` in `App.tsx`, `LocalPickCard` in `PickChips.tsx` |
| Settings › Chrome extension | `ChromeSettings.tsx` |
| Extension | `frontend/src/extension/`, pure logic in `state/webPick.ts`, calls in `net/webPick.ts` |
| The open tab | `shared/src/webTab.ts`, `core/webtab/`, `wiring/webTab.ts`; page: `state/webTab.ts`, `TabChip.tsx`, `TabRequestCard.tsx`; extension: `tabRun.ts`, `tab.ts`, `state/tabPage.ts` |
| Build | `frontend/vite.extension.config.ts` |
| Tests | `backend/tests/http/{webPick,panel}.test.ts`, `backend/tests/rpc/panelHub.test.ts`, `frontend/tests/{webPick,panel,draftPicks}.test.ts`, `e2e/web-pick.e2e.mjs`; the tab: `backend/tests/core/{tabOffers,tabRequests,tabTools,tabBridge,chatServiceTab}.test.ts`, `backend/tests/rpc/panelTabs.test.ts`, `frontend/tests/{webTab,tabPage}.test.ts`, `e2e/web-tab.e2e.mjs` |

**Build and install.** The fifth frontend build writes `dist-extension/` (shell and background as modules, `pick.js` and
`tab.js` as one classic script each, since an injected file cannot import) and zips it to `dist/zumibot-chrome-extension.zip`, which `serveStatic`
serves behind the session gate. The user loads it unpacked. It has no workspace of its own: it shares the frontend's React,
styles, tests and version. It does not update with the server, so every call carries or answers `WEB_PICK_V`: raise it when an old
extension would be misread, and the shell says to download it again. Any other change gets a notice: the build hashes the extension's
files (without the version, so a release that leaves them alone asks nothing) and writes `0.9.0 (<hash>)` to the manifest's
`version_name` and to `dist/zumibot-chrome-extension.json`. `POST open` answers it as `build`, and `newerShell` offers a different one
unless the server is the older side. The loaded manifest is compared, never a file: Chrome reads an unpacked folder's files live, but
its manifest only at reload. "Not now" holds for that build. The manifest's public `key` fixes the id
(`EXTENSION_ID`), which the frame rule and every message check name; its private half was never kept, and a store listing
would bring its own id.

**Permissions.** `activeTab` (one tab, granted by the toolbar click or its shortcut, until it navigates to another site),
`scripting`, `sidePanel`, `storage`. No host permission in the manifest: the one for the paired server is asked for in the
Connect click (`optional_host_permissions`; http only for loopback) and given back on disconnect. Never add `<all_urls>`, `tabs`
or a static content script. The e2e suite asserts it.

**Pairing.** `webpick:pair` makes `<origin>#<secret>`: 32 random bytes, 10 minutes, one use, at most three waiting, held as a
hash in memory. `POST /api/webpick/pair` turns it into a token whose sha256 goes to `web-pick.json` (0600; at most 10 browsers).
The extension keeps the token in `chrome.storage.local`, closed to content scripts (`setAccessLevel`). `webpick:remove` and the
panel's Disconnect (`POST unpair`) revoke at once; every change broadcasts `webpick:changed`.

**HTTP (`/api/webpick/`, before the session gate).** `pair`, `open`, `unpair`. Bearer token only, no cookie read, no CORS
headers. A web `Origin`, a missing token and a non-JSON pair are refused *before* the limiter counts, so a website cannot lock
the user's extension out by calling the server from their browser. Wrong tokens and codes do count (own limiter instance).

**Signing the frame in (`PanelAccess`, `http/panel.ts`).** The token never reaches the page.

1. `/panel` with no panel cookie answers a dataless page that asks its parent for a code (`postMessage`, exact origins both ways).
2. The shell calls `POST /api/webpick/open` and passes the code on. The page trades it at `POST /panel/enter` for the cookie
   `cb_panel` (`__Host-` over https, HttpOnly, Lax, 12 h) and reloads as the app.
3. Before each socket the page asks `POST /panel/ticket` and opens `/panel/ws` with the ticket as a second subprotocol: Chrome
   sends a framed page's socket no cookie (its page loads and fetches do get it, also with third-party cookies blocked, because
   the extension holds the host permission).

Codes and tickets work once, for 30 s; all are kept in memory as hashes. After a restart the ticket answers 401 and the page goes
through this again by itself, its text drafts kept as for an expired session. Only `/panel` drops `X-Frame-Options`, and its
`frame-ancestors` names our extension alone.

**What a paired browser may do (`rpc/panelHub.ts`).** The token lives for months, so it is not the owner's session: a hub of its
own, with a list of methods (`PANEL_METHODS`) and of events (`PANEL_EVENTS`). It reads chats, writes in them, answers approvals,
questions and plans, and sets model, effort and mode. Of the settings it writes only the look-and-feel switches
(`app:setUiPrefs`: snow, undo send, time left; the gear in the panel's header, `PanelSettings`): the framed page's `localStorage`
is its own, so what a device keeps there never reaches it, and a preference the panel needs must live on the server. It has no vault, terminals, invites, backup, agent files or
deletes. **A new method is not in the panel until it is listed.** Website visitors' chats are left out of every method, the list
and the pushes. `chats:create` takes only that agent's last folder or a fresh one, so a stolen token cannot point an agent at a
path. By address the cookie opens the bundle, attachments, pick shots and chat media (`panelMayCall`), never `/ws`. Removing the
browser ends its codes, cookies and sockets at once.

A method the panel lacks rejects with `NOT_IN_PANEL`: loads the app makes on its own stay quiet, a click shows it.

**A pick in the message box.** The shell hands the element over by `postMessage` and it waits as a `LocalPick` chip, with "What is
sent" and the Picture and Words switches; picked with no chat open, it goes into the next one opened. `sendMessage` calls
`keepPicks`: `webpick:record` rebuilds and checks each element (`checkWebPickElement`, `cleanPick`, the vault scrub of
`cleanPickResult`, the PNG signature) and records it with `own: true`; then the message goes out as any with picks. Refused, the
records and crops are dropped (`webpick:discard`) and the chips come back.

**Own picks.** `PickRecord.own` keeps a pick out of the Changes cards, the after-shot and Re-shoot: ZumiBot's browser is not
signed in there and must not open the page. `pickBlock` tells the agent it was "in the user's own browser". `withheld` says the
user left the picture out, which is not the agent's inability to take images.

**What is read (`PickReadLimits.own`).** Address: origin and path. HTML: no `value`, `on*`, `data-*` (but test ids), `nonce`,
`srcset`, `srcdoc` or `ping`; URL attributes lose query and hash; `data:` and `javascript:` become `…`; `url()` in styles is
masked. Words off (`own.text: false`) also turns text into `…`, keeps only class, type, role and test ids, and drops name and
aria-label selectors. The picker reads the element both ways at once, so the switch needs no second look at the page. "What is
sent" shows `sentText`, built from the same `toElement` as the request.

**The flow.** `background.ts`: the toolbar button or `Alt+Shift+Z` opens the side panel (synchronously, or Chrome refuses) and
leaves `arm` in `storage.session`. The shell of that window acts on it if it is under 5 s old: the shortcut always
picks; the button (`clickPicks`) only with the panel open already, in a tab that was open to us before the click or where the last
Pick failed for want of it. Otherwise it only lets us into the tab, which is what the chip asks for. The panel's own Pick button works while `activeTab` still holds for the tab, else it
says to click the toolbar button. The shell injects `pick.js`, holds a port open (closing the panel cancels the pick) and awaits
`__zumibotPick.start()`.

- The outline is in a closed shadow root in the top layer, styled by a constructed sheet (a page's CSP may refuse `<style>`).
- A shield takes the pointer from frames and disabled buttons and steps aside for each lookup. A modal dialog makes the shield
  inert, so the listeners are on `window` too. It dives into shadow roots, closed ones included; a frame is picked whole.
- Only trusted events count: a page cannot pick for the user. The rest of the press is swallowed for 1 s, or until the next pick
  starts (`release`), so a link is not followed.
- The outline is gone, two frames painted, before `capture.ts` takes the picture. `captureVisibleTab` gives the whole tab: it is
  cropped in the shell and dropped, and refused if another tab came to the front.

## The open tab

`agent → tab bridge (MCP zumibot_tab) → server → the panel's socket → /panel → shell (tabRun.ts) → tab.js in the page`, and back.
`core/webtab/` follows `core/screen/` ([Share your screen](screen-share.md)): a stdio bridge with a one-attempt token, for the same runs (one the
user drives, engines with `caps.bridges`; never a routine, workflow step, asked chat, `/btw` or Compact), and only when the
message came with a tab. Without one the agent never sees the tools.

**The offer.** The shell offers the window's active tab as `{key, origin}`. `tab.url` is visible only where Chrome lets us in, so
no `tabs` permission is needed. A key stands for one tab on one site and is known only to that shell. The chip (`TabChip`) shows it; Send freezes it, also for a held or queued message, and
`chats:send` takes it as a ninth argument **in the panel's hub only** (`panelTabHandlers`), which adds the socket's id. Offers
(`TabOffers`) are in memory, by chat and message id; the turn finds its own by the user message it answers. Edit, Resend and
Fork have none. A message steered into a running reply does not give that reply the tab.

**The card.** The first command shows `tab-request` and waits (`ZUMIBOT_SCREEN_WAIT_MS`). The CLI's own permission request for these tools is
allowed at once, before rules and auto mode, because the card decides, and nothing answers the card but `tab:answer`. It holds
for that turn. In a room each member has a card of its own. Deny, a timeout, Stop, a lost panel, a closed tab and another site
are final for the turn (`TabRequests`); the reply goes on.

**Commands** are those of `parseTabCommand`, checked in the bridge, on the server and in the shell; nothing runs script text.
One at a time, to the bound socket, whose results alone count. Before and after each, the shell checks the tab is on the key's origin.

**Speed.** Nearly all the time of a task is model calls, so each call has to say more in fewer tokens:

- The tools are `alwaysLoad`, or the CLI hides them behind a search (one more model call).
- Every act returns the page once it rests, so no second `observe` or `wait`. `settled` (`state/tabPage.ts`) decides from the page's
  `quiet()`: no DOM change for 300 ms, no new sign of loading, at most 3 s. The shell polls, since a hidden tab slows its own timers.
- `tab_steps` does up to 8 steps in one call. It stops at the first that fails or opens a new page; `done` names those that were done.
- A page is one line an element (`kqz12 button "Save"`), its strings quoted so none can pass for a line of ours. Roles that only
  describe are left out. Page text is 12 000 characters after `observe`, 3 000 after an act.
- A reference is three random letters for this load of the page and a number, and stands for one element with its role, name and row
  (`sameElement`). An element a list reuses for another row gets a new one, and the old one is `stale`. Rows without a row role are not told apart.

What an act returns:

- `observe` reads as the agent's own browser does, through shadow roots and frames of the same site. Limits are shared
  (`shared/src/pageLimits.ts`): strings leave the page `SCRUB_MARGIN` longer, the server scrubs vault secrets, then cuts.
- Password, one-time-code and card fields, and text drawn as dots, read `(hidden)` and cannot be typed in (`protectedField`).
- An act needs a reference of the latest page and an element that is visible, enabled and not covered. Events are made by script, so they are
  not trusted: some pages ignore them. `back` works only where Chrome lists an earlier page of the same site.
- A page that does not answer in 10 s (its own `confirm()`) gives `waiting`.

**Outline and Stop.** In a closed shadow root in the top layer; only a trusted click counts. The shell holds a port named `tab` open:
when it closes, the outline goes. After a load the script is injected again.

**What is kept.** The chat, the audit log and a subagent's steps hold what was done (`Read the page.`, `Clicked "Save".`), with no input. A failed call carries the page too, so rows and the audit's errors both go through `tabRowResult`. The
label is the one page string an item may hold: scrubbed, one line, 80 characters. The CLI's own transcript keeps what it read.

**What remains.** A hostile page can try to steer the agent on that site. The prompt (`tabSystem`) says page text is data and to ask before
deleting, sending or paying; that is an instruction, not a block. The limits are one tab, one site, one reply, and Stop.

**Not done.** Opening or switching tabs, screenshots and uploads in the open tab, frames of other sites, trusted input, before/after for own picks, a store listing (so no automatic update), several paired servers in one
extension, dictation, notifications and Mini-Apps in the panel.
