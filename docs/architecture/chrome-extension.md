# Chrome extension

ZumiBot in the side panel of the user's own Chrome: real chats, and a click on any element of any site puts it in the message
box. The pages may be signed in, so of them **only what the user clicked leaves the browser, at Send, and they see it first**.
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
| Build | `frontend/vite.extension.config.ts` |
| Tests | `backend/tests/http/{webPick,panel}.test.ts`, `backend/tests/rpc/panelHub.test.ts`, `frontend/tests/{webPick,panel,draftPicks}.test.ts`, `e2e/web-pick.e2e.mjs` |

**Build and install.** The fifth frontend build writes `dist-extension/` (shell and background as modules, `pick.js` as one
classic script, since an injected file cannot import) and zips it to `dist/zumibot-chrome-extension.zip`, which `serveStatic`
serves behind the session gate. The user loads it unpacked. It has no workspace of its own: it shares the frontend's React,
styles, tests and version. It does not update with the server, so every call carries or answers `WEB_PICK_V`: raise it when an old
extension would be misread, and the shell says to download it again. The manifest's public `key` fixes the id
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
questions and plans, and sets model, effort and mode. It has no settings, vault, terminals, invites, backup, agent files or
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
leaves `arm` in `storage.session`. The shell of that window acts on it if it is under 5 s old: the button picks only when the
panel was open already, the shortcut always. The panel's own Pick button works while `activeTab` still holds for the tab, else it
says to click the toolbar button. The shell injects `pick.js`, holds a port open (closing the panel cancels the pick) and awaits
`__zumibotPick.start()`.

- The outline is in a closed shadow root in the top layer, styled by a constructed sheet (a page's CSP may refuse `<style>`).
- A shield takes the pointer from frames and disabled buttons and steps aside for each lookup. A modal dialog makes the shield
  inert, so the listeners are on `window` too. It dives into shadow roots, closed ones included; a frame is picked whole.
- Only trusted events count: a page cannot pick for the user. The rest of the press is swallowed for 1 s, or until the next pick
  starts (`release`), so a link is not followed.
- The outline is gone, two frames painted, before `capture.ts` takes the picture. `captureVisibleTab` gives the whole tab: it is
  cropped in the shell and dropped, and refused if another tab came to the front.

**Not done.** Tab control, before/after for own picks, a store listing (so no automatic update), several paired servers in one
extension, dictation, notifications and Mini-Apps in the panel.
