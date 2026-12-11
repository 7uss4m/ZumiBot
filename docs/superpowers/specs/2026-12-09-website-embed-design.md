# Website embed: an agent on your website

Status: design, approved approach A. Nothing built.

## Intent

Pick an agent, get a `<script>` tag, paste it on a website. Visitors chat with the agent in a bubble. It answers from one
read-only folder, under a spend cap. Uses: a support bot, a docs assistant. It is also a new way people meet ZumiBot.

The owner sees every visitor chat live in the sidebar and can jump in as a human, then hand the chat back to the agent.

## Goals

- Settings › Website: create an embed (agent, folder, allowed sites, caps, greeting), copy its script tag, turn it off.
- A visitor chat is a normal stored chat, tagged as an embed chat, listed under a **Website** sidebar section.
- The owner reads it live and can reply as "Support team"; while a human is in, the agent does not answer.
- The agent can only `Read`, `Grep` and `Glob` inside the embed's folder. Nothing else, ever, and no approval cards.
- Spend and abuse limits: per embed per day, per visitor per day, per IP rate, message length.
- Notifications on a new visitor chat, on a visitor asking for a human, and on a cap being hit.

## Non-goals

- Local (desktop) servers. They have no public address. Settings › Website shows "Needs a VPS or Tailscale-served
  server" there, and every `/api/embed/*` route is a 404 when `mode !== 'vps'` (same rule as peer asks).
- Attachments, images, voice, markdown beyond plain text + links + code, tool rows, thinking, costs, cards, `/` commands
  for visitors.
- Visitor accounts or sign-in. A visitor is an anonymous id. (Passing a signed-in customer id from the host site is a
  possible later phase.)
- Rooms or Codex/ACP/AG-UI agents as embed agents. Claude agents only in v1 (the tool lock relies on Claude CLI flags
  and the file guard hook).
- A separate API key. **Owner's call:** website chats run on the server's current `claude` login. Recorded risk: serving
  the public from a Pro/Max subscription may break Anthropic's consumer terms, and visitors share the owner's usage
  limits. The caps keep the drain bounded. The setup screen states both in one line.

## Anti-goals (would be a failure even if it works)

- Any path where a visitor gets a tool beyond Read/Grep/Glob, reads outside the folder, or sees another chat.
- Any approval card raised by a visitor turn (nobody is there to answer; it would hang the turn and alarm the owner).
- A visitor seeing the owner's name, agent internals, tool output, costs, vault values or the system prompt via a bug
  (the prompt itself can leak through the model; that is accepted and the setup screen says so).
- Embed chats picking up owner-only features (edit, resend, fork, Zumi Bot, Jev, routines, autopilot, recall into
  other chats) because a guard was missed.
- An embed cap that silently stops answering with no word to the visitor or the owner.

## Constraints from the codebase

- The server listens on `127.0.0.1`; VPS mode sits behind a proxy with `ZUMIBOT_ORIGIN`. Every route goes through
  `guard.ts` (session + our `Origin`). Cookieless routes are routed **before** the gate in `http/server.ts#route`, like
  `/hooks/`, `/api/peer/` and `/share/`. Embed routes join that list.
- `applySecurityHeaders` sets headers for every response. Embed routes need their own CORS headers (the allowed origin
  echoed back, never `*`) and `embed.js` must be loadable cross-site.
- `ChatService.send` runs a turn per chat; `claudeRunner` already passes `--disallowedTools`; the isolation file guard
  (`core/isolation/fileGuard.ts`, a fail-closed PreToolUse hook) already holds file tools to a set of roots.
- Rules from CLAUDE.md and governance: never `--dangerously-skip-permissions`, `bypassPermissions` or `dontAsk`. So
  denial of everything else is done by ZumiBot (allowlist + server-side auto-deny of permission requests), not by a
  CLI mode.
- Outbound text to a visitor passes the vault scrub, as channel outbound does (`channels.md`, Outbound).
- Secrets never in logs, URLs or errors. The embed public key is not a secret but is still kept out of logs.
- A new area needs `docs/architecture/website-embed.md`, an index line in CLAUDE.md, a `wiring/embeds.ts` +
  one call in `app.ts`, and any new data file listed in `data.md`. User docs page in `zumi-bot-docs/`.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (picked)** | Visitor chats are ordinary chats with `embed: {embedId, visitorId, …}`; a public route calls `ChatService.send` with forced run options | Sidebar, live reading, jump-in, notifications, Usage, audit log, search come free. Risk: every owner-only feature must refuse embed chats; mitigated by one `isEmbedChat` guard at the RPC layer plus tests |
| B | A "website" channel in `core/channels` | Channel core assumes one paired owner talking; many anonymous visitors plus the owner as "support" inverts it |
| C | Separate service and store | Best isolation, about twice the work; rebuilds jump-in, notifications, spend and audit; drifts from the app |

Owner picked A: it is the only one that gives live reading and jump-in without rebuilding them.

## Design

### Embed definition

Stored in `embeds.json` in the data dir (new file; per machine; listed in `data.md`; included in Backup; **not** synced,
since folders and origins are host-specific).

```ts
interface Embed {
  id: string                 // internal id
  publicKey: string          // 'pk_' + 22 url-safe random chars; in the script tag; rotatable
  name: string               // shown in the sidebar and settings ("acme-docs")
  agent: string              // a Claude agent name; renamed with the agent (agentsSync rename pass)
  folder: string             // absolute, must exist; the only thing the agent can read
  origins: string[]          // exact origins, e.g. "https://acme.com"; 1..20; https only (http://localhost allowed only under a dev hook)
  enabled: boolean
  greeting?: string          // first bubble text, client-side, never sent to the agent
  title?: string             // bubble header, default the agent's display name
  color?: string             // accent, #rrggbb
  dailyCapUsd: number        // required, parseSpendCap rules
  visitorDailyCapUsd: number // required, default 0.50
  visitorDailyMessages: number // default 30
  createdAt: number
}
```

Settings › Website lists embeds and edits them. Changing `agent`, `folder` or `origins` applies to the next turn.
Rotating `publicKey` breaks the old tag at once. Deleting an embed keeps its chats (archived, a running turn stopped) but ends their public access.

### Chats

`ChatMeta.embed?: { embedId: string; visitorId: string; human?: { since: number } }`.

- One chat per `(embedId, visitorId)`. A visitor's chat idle more than 30 days, or archived, starts a new one.
- Chat folder = the embed's folder. Agent = the embed's agent. Mode = the server's default mode is **ignored**; embed
  turns always run with the forced options below.
- Title: `<embed name> · visitor <first 4 of visitorId>`; the auto-title runs as for any chat (it is owner-only text).
- Sidebar: a **Website** section listing embed chats, newest activity first, with an unread dot; embed chats never appear
  in the normal chat list, folders, Mission Control, Fleet or the `#` reference list.

### Forced run options for an embed turn

Built in one place (`core/embeds/embedRun.ts`) and passed to the runner; nothing on the chat can change them:

- `--allowedTools Read Grep Glob` and `--disallowedTools` for every other built-in tool name the CLI knows, plus
  `--strict-mcp-config` with an empty MCP config so no MCP server loads. No plugins, skills, hooks from the agent's
  loadout, no memory files, no `--add-dir`. The builder verifies the exact flags against the installed CLI and adds an
  e2e probe (like the `--resume-session-at` one) that fails if a non-allowed tool becomes callable.
- `--setting-sources ''` keeps the owner's settings, hooks, rules and memory out, which also hides `~/.claude/agents`: the
  agent is passed inline as `--agents '{"<name>":{description, prompt, model?}}'` beside `--agent <name>`, read from the
  file at each turn and carrying nothing of its loadout. The agent name comes from the embed at run time, not the chat.
- The file guard hook with read roots = `[folder]` and no write roots (fail closed).
- Every `permissionRequest` on an embed turn is auto-denied by the server with message "Not available here", never
  shown as a card, and recorded in the audit log as `deniedByEmbed`.
- `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` as for every run. Effort default, model = the agent's.
- An appended system prompt line: you are answering a member of the public on `<origin>`; answer only from the folder;
  never claim to do actions. (Defence in depth only; the limits come from tools and the guard.)
- Max turn time 120 s; then the turn is stopped and the visitor gets "Sorry, that took too long."
- Agent isolation level: if the agent has level 3 (Container), the embed run uses it; otherwise the file guard alone
  holds (no Bash, so the OS sandbox has nothing to hold).

### Public routes (`/api/embed/*`, VPS only, before the gate)

All need `Origin` in the embed's `origins` and the embed enabled; responses carry
`Access-Control-Allow-Origin: <that origin>`, `Vary: Origin`, no credentials. Body JSON, 8 KB max.

| Route | Does |
|---|---|
| `GET /embed.js` | The widget bundle (public file, cacheable, served for any origin; it does nothing until `config` passes) |
| `GET /api/embed/config?k=<pk>` | Title, greeting, color, open/closed state |
| `POST /api/embed/messages` `{k, visitorId, text, clientId}` | Rate and cap checks, then stores the message and starts a turn (or, in human mode, only stores it and notifies). Answers 202 with the message id |
| `GET /api/embed/history?k&visitorId` | The visitor-visible items of their chat (newest 50) |
| `GET /api/embed/stream?k&visitorId` | SSE: visitor-visible items and `typing` / `idle` events for that chat |
| `POST /api/embed/human` `{k, visitorId}` | The visitor's "Talk to a person" button: notifies the owner; text to the visitor: "We've let the team know." |

`visitorId`: 22 random url-safe chars made by the widget, kept in `localStorage` per site. It is the bearer for reading
that chat; it is never logged in full (first 4 chars only).

**Visitor-visible items** (`core/embeds/visitorView.ts`, pure, tested): the visitor's own messages, the agent's final
text of each turn, and "Support team" replies. Nothing else. Each passes the vault scrub on the way out. Agent text is
**not** streamed: a turn's text blocks before its last tool call are narration ("Let me search…") and stay hidden; the
SSE sends `typing` while the turn runs and the final text once the turn ends. *(my call: hides narration, and support
answers are short)*

### Limits

Checked in this order on `POST /messages`; the first that fails answers with a visitor-safe message.

1. Embed enabled, origin allowed, server in vps mode.
2. Text 1..2000 chars.
3. Per IP (`X-Forwarded-For` from the trusted proxy, as sign-in's limiter does): 20 messages/10 min, `createLimiter`.
4. Per visitor: `visitorDailyMessages` and `visitorDailyCapUsd` (day = `AppSettings.timeZone`).
5. Per embed: `dailyCapUsd`, measured with the existing SpendCaps live pricing for turns of that embed's chats.
   Crossing it mid-turn **stops** the turn (not a `pauseCap`: nobody could Resume it, since embed chats refuse
   Pause/Resume), the visitor gets the cap text, and the embed is tripped until the next day, when it lifts by itself.
   A per-visitor crossing mid-turn does the same for that visitor only. *(my call)*
6. The agent's own `dailySpendCap:` does **not** see embed turns (owner's decision): `UsageService.agentSpend` and the
   live estimates leave out chats with `embed`, so public traffic can never trip the agent's day and pause the owner's
   private chats. The embed cap alone bounds website spend. Usage still shows embed spend under "Website".
7. One turn at a time per chat; a message while a turn runs is queued (the normal queue), max 3 waiting.
8. Server-wide: at most 3 embed turns running at once (all embeds together; fixed, not a setting). Further
   visitor messages wait in a FIFO, up to 20; past that the visitor gets "We're busy right now, please try again in a
   minute." This bounds load and the shared subscription, not just dollars. *(my call)*

At a cap the visitor sees "The assistant isn't available right now. Please try again later." and the owner gets one
notification per embed per day. The widget shows the same text and disables the input until the next day for a
visitor cap, or for 10 minutes for a rate limit.

### Owner jump-in

- In an embed chat the composer shows a banner: "Visitors see your replies as Support team."
- The owner's first send sets `embed.human` and stores the text as a user item with `by: 'support'`. No agent turn runs.
  A running agent turn is stopped first.
- While `human` is set, visitor messages are stored and notify the owner; no agent turn runs.
- **Hand back** (banner button) clears `human`. On the next visitor message, the agent's turn gets the human exchange
  since `human.since` prepended as context ("Earlier, the support team said: …"), because those messages are not in the
  CLI session.
- Embed chats are read-only beyond that: Edit, Resend, Fork, Pause/Resume, `/` commands, `/btw`, Compact, Check, Goal,
  Restore, run blocks, worktrees, mode/effort/model pickers are hidden in the UI and refused at the RPC layer with
  one `assertNotEmbed(chatId)` helper. A test lists every chat-writing RPC and asserts each one refuses an embed chat
  unless it is on the explicit allow list (`chats:send` in human mode, archive, read marks, mute, rename, delete).
- Embed chats are excluded from Zumi Bot automations, Jev, recall, autopilot, Night Shift, routines, workflows and
  agent coach inputs (a visitor's words never steer the owner's agents).

### Widget (`embed.js`)

- Its own Vite build in the frontend workspace (`vite.embed.config.ts`), one classic file, no React (plain DOM, small),
  drawn in a closed shadow root so the host page's CSS cannot reach it.
- Bubble bottom-right; panel with header (title), messages, input, "Talk to a person" link, small "Powered by ZumiBot"
  link to zumibot.run (the "new door").
- Text rendering: plain text, links (http/https only, `rel="noopener nofollow"`), inline and fenced code. No HTML from
  the agent ever reaches the DOM unescaped.
- Reconnects SSE with backoff; history fetched on open.
- Light/dark from `prefers-color-scheme`; accent from config.

```html
<script src="https://you.example/embed.js" data-embed="pk_7f2a…" async></script>
```

### Notifications

Through `core/notify/`: new visitor chat (first message), visitor asked for a person, embed or visitor cap hit (once a
day per embed). Respect chat mute.

### Audit and Usage

Embed turns go through the normal turn loop, so tool calls are audited; records carry `embed: {embedId}`. Usage
shows an "Website" breakdown by embed (cost per day).

### Which servers can host it *(my call)*

`mode === 'vps'` is necessary, not enough. Settings › Website reads `ZUMIBOT_ORIGIN` and warns (does not block) when the
host is a `*.ts.net` name ("Visitors can reach this only if Tailscale Funnel is on") or the install uses Caddy
`tls internal` ("Visitors' browsers won't trust this certificate"). The per-IP limiter reads the client IP the same way
sign-in does; if every request arrives from one address (no trusted proxy), the per-embed and server-wide limits still
hold, and the warning says per-visitor IP limits are off.

## Left to the builder (minor calls already made, marked as mine)

- Exact CLI flags for the tool lock and the empty MCP config, proven by an e2e probe. *(my call: probe required)*
- Default limits above (20/10 min per IP, 30 messages and $0.50 per visitor per day, 2000 chars, 120 s). *(my call)*
- Visitor chat expiry of 30 days idle. *(my call)*
- "Powered by ZumiBot" link always on in v1. *(my call)*
- Split into phases: (1) embed store, settings, forced run, public routes, widget; (2) jump-in and read-only guards;
  (3) notifications, Usage breakdown, user docs. Phase 1 can ship behind phase 2's guards only if embed chats are
  hidden from every owner feature from day one. *(my call: guards land in phase 1)*
