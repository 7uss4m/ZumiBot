# Chrome side panel: real chats

Date: 2026-12-25. Status: waiting for approval. Replaces the panel of the unreleased Chrome extension
([current state](../../architecture/chrome-extension.md)). What the user decided is marked **(user)**; the rest is my call.

## Why

The user tried the first version, it worked, and they did not like how it is built **(user)**. It is a send form: you pick an
element, send it, and go elsewhere for the answer. They pointed at OpenBot, whose side panel holds the whole chat. They chose
"chat panel first": real chats in the side panel, element picking kept, no tab control yet **(user)**.

## Goals

- Click the toolbar button and chat with any agent beside any page, with replies, tool steps, approvals and questions live.
- Picking an element is one button in the message box, and one message can hold several picks.
- Still true: from the web page, only what the user clicked leaves the browser, only on Send, and they can see it first.
- Works with a VPS server and with Local mode.

## Not now

Tab control or reading the open page unasked; a Chrome Web Store listing; dictation, notifications and Mini-Apps in the panel;
several servers in one extension; replies on X.

## What the user sees

    ┌ ZumiBot ───────────────┐      ┌ ‹ Fix pricing page ──↗ ┐
    │ Search chats…        + │      │ You                    │
    │ ● Fix pricing page     │      │  [button "Buy now"]    │
    │   Reviewer · working   │  →   │  make this match ours  │
    │   Newsletter draft     │      │ Coder                  │
    │   Writer · 2h          │      │  Edited Button.tsx …   │
    │   Groceries            │      │ ┌────────────────────┐ │
    │   Assistant · Mon      │      │ │ Message…           │ │
    │                        │      │ │ ⌖ Pick   ＋      ➤ │ │
    └────────────────────────┘      └────────────────────────┘

- **List:** recent chats and rooms, search, and **+** for a new chat (choose an agent). It reopens on the last chat.
- **Chat:** ZumiBot's own chat screen. **↗** opens the chat in the full app. Things the panel does not hold (settings,
  terminals, files, another chat's links) open there too.
- **Pick:** outlines elements on the page. A click adds a chip to the message box. The chip opens "What is sent", with the
  picture and words switches of today. Nothing is uploaded before Send; removing the chip forgets it.
- **Toolbar button:** opens the panel. With the panel open, it starts a pick. `Alt+Shift+Z` does both at once.
- Chrome allows a pick only on a tab where the button or shortcut was used. On another tab, Pick says "Click the ZumiBot
  button in Chrome's toolbar to pick on this tab". Avoiding that would need access to every site, so we accept it.

## Approaches

1. **Show ZumiBot's own page in the panel (chosen).** The extension is a thin shell around an iframe of a new `/panel` page
   served by the user's server. Real cards, streaming and styles; the panel updates with the server, not the extension.
2. **Bundle the chat screen in the extension.** No framing, but every server update can break an installed copy, and
   uploads, images and the socket all need a second way to sign in.
3. **Grow today's small panel.** A second, poorer chat to maintain; approvals, plans and questions would be rebuilt.

Tried in Chromium 151 with a throwaway extension: with the server's host permission, the framed page's cookie reaches page and
fetch requests, but **not the WebSocket**. A one-time ticket fetched first and sent as a WebSocket subprotocol connects, also
with third-party cookies blocked. Not tried in branded Chrome or Edge.

## How it works

**Connecting** stays: Settings › Chrome extension makes a one-time code, pasted once. The extension keeps its bearer token.

**Opening the panel**
1. The extension trades its token for a single-use code, valid 30 seconds (`POST /api/webpick/open`).
2. It frames `/panel/enter`, a tiny page with no data, and hands it the code by `postMessage` to the server's exact origin.
3. That page trades the code for a cookie `cb_panel` (HttpOnly, SameSite=Lax, Secure on https, 12 hours) and goes to `/panel`.
4. `/panel` is the app in a new `panel` page mode, beside today's `popout` mode. It gets a socket ticket (one use, 30 seconds)
   and connects to `/panel/ws`, again with a new ticket on each reconnect.

**Framing.** Only `/panel*` may be framed by the extension: `frame-ancestors chrome-extension://<our id>`. A public `key` in the
manifest fixes that id. All other pages keep today's headers.

**Access.** The panel gets its own hub, as guests do, with an allowlist of methods and events: list, read, create, send, stop,
answer approvals, questions and plans, model and mode, picks, attachments. Terminals, vault, server settings, sign-in, backup,
invites and deleting chats are not on it. `cb_panel` opens only `/panel*`, the app's asset files and the attachment and media
routes a chat needs, never `/ws`. Website visitors' chats stay out. Disconnecting a browser closes its sockets and cookies at
once.

**This widens what a connected browser can do.** Today a stolen extension token can only send messages. After this it can read
the owner's chats and approve an agent's steps. The Connect screen and Settings must say so. The mitigations are the
allowlist, one-click Disconnect, and the token staying closed to web pages.

**Picks.** `pick.js`, `capture.ts` and the privacy filter stay. The shell passes a pick to `/panel` by `postMessage`, both sides
checking the origin. It waits in memory as a chip. Send first stores it through the checks `WebPickSender` has today, then sends
the message. If the message fails, the chip stays.

## What changes in the code

| Keep | Replace | Add |
| --- | --- | --- |
| Picker, capture, privacy filter, pairing, Settings page, zip build | `Panel.tsx` (a shell and Connect screen); `targets` and `send` routes | `/panel` pages and hub, `panel` page mode, chat list, chip preview |

## Errors

- Server unreachable: the shell says so, with Retry; the draft in the page is kept while the panel stays open.
- Browser disconnected in Settings: back to the Connect screen.
- Old server or extension: a plain "Update ZumiBot" or "Download the extension again".

## Tests

- Backend: codes and tickets are single-use and expire; `cb_panel` is refused on `/ws` and every owner route; each method off
  the allowlist is refused, and a new method is off by default; disconnect cuts a live socket; framing headers per path.
- Frontend: pure state for the list, chips and shell messages.
- E2E with the real extension: connect, open a chat, see a streamed reply, approve a step, pick two elements, send, and check
  that nothing was uploaded before Send. Once more with third-party cookies blocked.
- By hand: branded Chrome and Edge.

## Order

1. Panel sign-in, hub and framing. 2. `/panel` with list and chat. 3. Picks as chips. 4. Shell, Settings text, numbered install
steps, docs, e2e. The old panel goes only when step 3 works.
