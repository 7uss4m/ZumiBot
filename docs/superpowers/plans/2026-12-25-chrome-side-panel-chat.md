# Chrome side panel chat: implementation plan

**Goal:** real ZumiBot chats in Chrome's side panel, with element picking in the message box.
**Spec:** `docs/superpowers/specs/2026-12-25-chrome-side-panel-chat-design.md`. **Built:** inline, in this session, no commits.

**Constraints:** nothing from a page is uploaded before Send; no secret in a URL or log; allowlists fail closed; `cb_panel` never
opens `/ws`; only `/panel` may be framed, and only by our extension id; no new dependency.

**Most likely to bite (each has a test):** server restart while the panel is open; browser removed while a chat streams; third-party
cookies blocked; a pick made with no chat open; a draft lost by looking at the list.

### 1. Server
- `shared/src/webPanel.ts`: paths, cookie name, extension id, `PanelMessage`/`ShellMessage` and their parsers.
- `core/webpick/panelAccess.ts`: `PanelAccess` `code(browserId)`, `redeem(code)`, `browserOf(session)`, `ticket(session)`,
  `takeTicket(ticket)`, `keep(browserIds)`. Codes and tickets: one use, 30 s. Sessions: 12 h, in memory, stored as hashes.
- `rpc/panelHub.ts`: method and event allowlists, website chats left out, `chats:create` only in an agent's last folder or a fresh one.
- `http/panel.ts`: `/panel`, `/panel/enter.js`, `POST /panel/enter`, `POST /panel/ticket`, `/panel/ws`, `/assets/*`; API paths a chat needs.
- `WebPickSender` becomes `WebPickRecorder.record(chatId, element)`; `targets` and `send` go; `POST /api/webpick/open` comes.
- Tests: `tests/http/panel.test.ts`, `tests/rpc/panelHub.test.ts`, `tests/http/webPick.test.ts`.

### 2. Page
- `net/panel.ts`: is this the panel page, talk to the shell, get a ticket. `net/rpc.ts`: optional `protocols()` before each connect;
  a signed-out close then reconnects. `state/panel.ts`: list rows. `PanelHome.tsx`: list, search, new chat. `App.tsx`: `panelPage`.

### 3. Picks
- `state/draftPicks.ts`: a `LocalPick` chip holds its `DraftPick`; `sendMessage` records it first, then sends. `PickChips.tsx`: preview.

### 4. Extension
- `Panel.tsx`: Connect screen or the framed page, and the picker. Fixed `key` in the manifest. Settings: numbered install steps.

### 5. Check
- `e2e/web-pick.e2e.mjs` rewritten on the framed page; docs; typecheck, lint, format, unit tests, `e2e:webpick`.
