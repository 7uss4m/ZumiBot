# Live Mini-Apps (Interactive Artifacts Pinned to Sidebar) — Design

## Intent & Why

ZumiBot agents today reply with text, code blocks, Mermaid diagrams, and media files. **Live Mini-Apps** let any agent emit an interactive HTML/CSS/JS or React/JSX widget right inside a chat reply—dashboards over local CSVs or logs, state-machine visualizers, triage forms, calculators—and let the user pin any widget into a personal **Apps** section on the left Rail.

Pinned Mini-Apps are more than static previews: through a safe `window.zumi` bridge they can persist their own small state, read fresh data from files inside the originating chat's folder, trigger a ZumiBot workflow, or send a prompt back to an agent. Everyday users get custom personal tools built on demand without touching a terminal; developers get reusable local data and trace visualizers tied directly to their workspaces and workflows.

## Goals

- Agents can emit interactive widgets inline in finished chat replies using a fenced code block (defaulting to plain HTML/CSS/JS, with React/JSX supported when requested).
- Inline widgets render safely inside a sandboxed iframe, inherit ZumiBot's current theme (light/dark + accent color), and work on desktop, VPS browser, and phone.
- Any widget can be pinned as a personal Mini-App, accessed from a dedicated **Apps** entry on the left Rail (`/apps`, `/apps/<id>`), and searched via Ctrl+K.
- Mini-Apps can talk to ZumiBot through a constrained `window.zumi` bridge:
  - Per-app persisted key-value state (`zumi.state.get` / `zumi.state.set`).
  - Scoped read-only local file access (`zumi.readFile`) restricted to the originating chat's working folder.
  - Sending a prompt to an agent (`zumi.sendPrompt`) and triggering a workflow (`zumi.runWorkflow`), gated by user clicks and confirmation with optional per-app trust for pinned apps.
- Full-pane Mini-App view lets users manage trust permissions, inspect source, reset state, jump back to the originating chat, or unpin/delete the app.

## Non-Goals

- Arbitrary npm package installs or external CDN fetches (`unpkg`, `esm.sh`, Google Fonts) inside Mini-Apps — everything runs offline and self-hosted under ZumiBot's strict CSP.
- Arbitrary filesystem read/write or shell execution from Mini-Apps — writes and commands still go through agents (`sendPrompt`) or workflows (`runWorkflow`) with ZumiBot's existing permission model.
- Multi-user app sharing or a public Mini-App marketplace (ZumiBot is single-owner per server).
- Running Mini-Apps inside the desktop island popup, archived/read-only (asked) chats, or remote/foreign server inbox cards (inline widgets in those views show source or a static notice instead).

## Anti-Goals

- **Silent side effects:** A Mini-App must never silently fire a prompt, trigger a workflow, or exfiltrate a secret file on load or on a timer.
- **Same-origin execution:** Agent-written JS must never share ZumiBot's origin, DOM, cookies, `localStorage`, or WebSocket.
- **Broken mobile experience:** Mini-Apps and their confirmation dialogs must remain usable on a phone screen (drawer rail access, full-width pane, touch-friendly header controls).
- **Bundle bloat for non-React users:** Plain HTML/CSS/JS widgets (the default) must not load the JSX transpiler or React sandbox runtime.

## Constraints

- **Self-hosted & strict CSP:** Main page keeps `script-src 'self'`, `connect-src 'self'`, `frame-ancestors 'self'`. Zero external network requests from Mini-Apps.
- **ZumiBot control principle:** Risky actions wait for user confirmation and nothing fails silently.
- **One UI everywhere:** Works in Local mode (Electron), VPS browser, and mobile PWA.
- **Accessibility:** All host UI controls (inline card bar, Apps rail/sidebar, confirmation dialogs, trust settings) meet WCAG AA across all themes/accents (`palette.test.ts`), use `data-tip` instead of `title` (`noTitleAttribute.test.ts`), and support keyboard navigation.
- **Testing convention:** Keep frontend logic in pure `src/state/` modules so Vitest (`node` environment) covers parsing, bridge protocol, trust rules, and routing without DOM dependencies.

## Approaches Considered

### Approach 1: Lazy client-side JSX compile + offline React runtime + opaque `srcdoc` iframe (Picked)
- Every Mini-App renders in an `<iframe sandbox="allow-scripts">` (`srcdoc`, no `allow-same-origin`, `connect-src 'none'`) communicating with the host solely via `postMessage`.
- Plain `html` Mini-Apps run directly in `srcdoc` with zero extra JS.
- `jsx`/`tsx` Mini-Apps lazy-load a pure-JS transpiler (`sucrase`, ~120 KB — same lazy-chunk pattern as `mermaid` and `@xyflow/react`) in the frontend, compile JSX→JS in memory, and load a Vite-built static offline React runtime bundle (`dist/miniapp-react.js`, built alongside `dist/sw.js`).
- **Tradeoffs:** Instant rendering of inline JSX widgets in chat with no backend transpile RPC or compiled-code cache on disk; zero server CPU cost; zero bundle cost for default HTML widgets. Adds one small lazy frontend dependency.

### Approach 2: Server-side JSX compile + opaque `srcdoc` iframe
- Backend transpiles `jsx`/`tsx` blocks over RPC (or on pin) and returns compiled JS; iframe still loads the static offline React runtime.
- **Tradeoffs:** Avoids a lazy frontend transpiler chunk, but adds a backend round-trip before every inline JSX widget can render in chat and requires server-side compile/cache handling.

### Ruled Out: Inline / same-origin iframe mounting
- Would let agent-written JS access ZumiBot's cookies, WebSocket, and RPCs directly, bypassing confirmation dialogs and ZumiBot's security model.

**Why Approach 1 was picked:** Keeps the backend focused on persistence and security enforcement while giving inline chat widgets instant rendering and matching ZumiBot's existing lazy-chunk pattern (`mermaid`, `@xyflow/react`).

---

## Design

### 1. Authoring Format & System Prompt

**Fenced block syntax (my call — check if you want a different tag):**
Agents emit a fenced block with language `miniapp` plus an optional format and title in the info string:

````markdown
```miniapp html title="Sales CSV Explorer"
...
```
````

- Supported formats: `html` (default if omitted), `jsx`, `tsx`.
- `title="..."` is optional; if omitted, the UI extracts `<title>` from HTML or falls back to `"Mini-App"`.
- A pure parser (`shared/src/miniApps.ts`) parses the info string and validates size limits (max 200 KiB source).
- While a reply is still streaming, a `miniapp` block renders as a plain code block (matching `mermaid` behavior); once the reply finishes, `Markdown.tsx` renders `<MiniAppCard>`.
- In foreign/Inbox cards, exports, or read-only contexts, `miniapp` blocks stay plain code blocks.

**System prompt (`core/miniapps/miniAppPrompt.ts`):**
- One short fixed paragraph (`MINIAPP_SYSTEM`), injected beside `RUN_SYSTEM` in `ChatService` (and fresh side bases) so it reaches Claude, Codex, and ACP without busting prompt caches per turn.
- Instructs agents:
  - When the user asks for an interactive dashboard, visualizer, form, or tool, emit a ```` ```miniapp html title="..." ```` block.
  - **Default to plain self-contained HTML/CSS/JS.** Only emit `jsx` or `tsx` (default-exporting a React component) if the user explicitly asks for React or the widget genuinely benefits from it.
  - Do not reference external CDNs or external scripts/styles; use CSS variables (`--bg`, `--bg-raised`, `--fg`, `--fg-muted`, `--border`, `--accent`, `--accent-fg`, `--danger`, `--ok`) so the widget matches ZumiBot's theme.
  - Briefly documents the `window.zumi` API (`state.get/set`, `readFile`, `sendPrompt`, `runWorkflow`).

### 2. Sandboxed Runtime & Offline React Support

- **Iframe isolation:** `<iframe sandbox="allow-scripts">` with `srcdoc`. No `allow-same-origin`, no `allow-top-navigation`, no `allow-popups`, no `allow-forms` navigation escape.
- **Iframe CSP (`<meta http-equiv="Content-Security-Policy">` inside `srcdoc`):**
  - Both HTML and React/JSX use the same closed CSP: `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none';`.
  - **Offline React runtime delivery (my call):** Because an opaque-origin iframe cannot send ZumiBot's session cookie on `<script src>`, the authenticated host frontend fetches `/miniapp-react.js` (built by a dedicated Vite config like `vite.sw.config.ts`) once on demand, caches the text in memory, and inlines it into the React `srcdoc` payload. This keeps `PUBLIC_FILES` untouched and works behind any VPS auth or reverse proxy.
- **JSX compilation:** When `format` is `jsx` or `tsx`, the host lazy-imports `sucrase` (`transforms: ['jsx', 'typescript']`, `jsxRuntime: 'classic'` or `'automatic'` matching the runtime shim), compiles the component to JS, and wraps it in a tiny mount harness that renders the default export into `#root` inside an error boundary (displaying compile or runtime errors cleanly inside the card).
- **Theme sync:** On mount and whenever ZumiBot's theme or accent changes, the host resolves the active theme CSS tokens to concrete hex/color strings (same probe technique `Diagram.tsx` uses for Mermaid) and posts a `{ type: 'zumi:theme', tokens, dark }` message into the iframe, which updates `:root` CSS variables live.
- **Sizing:**
  - Inline in chat: default height 360 px (resizable via `ResizeObserver` inside the iframe posting `zumi:resize`, clamped between 160 px and 640 px, with a manual expand button to open full-screen/modal or pin).
  - In the **Apps** main pane: fills 100% of the pane height.

### 3. The `window.zumi` Bridge & Trust Model

Every iframe receives a small injected `window.zumi` client script that speaks a typed request/response `postMessage` protocol (`{ channel: 'zumibot-miniapp', id, method, params }` ↔ `{ channel: 'zumibot-miniapp', id, ok, result | error }`). Each iframe instance gets a per-mount random nonce so messages from other iframes cannot spoof it.

| Method | Behavior & Security |
|---|---|
| `zumi.state.get(key?)` / `zumi.state.set(key, value)` | For **pinned** Mini-Apps: persisted on the server in `<data>/miniapps-state/<id>.json` (JSON object, max 256 KiB per app). For **inline unpinned** widgets: held in page memory for the session. |
| `zumi.readFile(path)` | Calls `miniapps:readFile` on the backend. Allowed only if the Mini-App has a source folder (`cwd` captured from the originating chat at render/pin time). Backend resolves `realpath` of both `cwd` and `path` (same containment rule as `core/media/mediaFiles.ts#resolveMedia`): must be a regular file strictly inside `cwd`, max 5 MiB (UTF-8 text; binary files rejected with a clear error). **Secret denylist (my call):** blocks `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `id_ed25519*`, `.npmrc`, `.netrc`, `credentials*`, and `.git/` internals. Only active once the user has opened the pinned app or interacted with an inline widget (inline widgets in chat show a lightweight "Click to activate" overlay only if they request `readFile` before user interaction, or defer `readFile` until clicked). |
| `zumi.sendPrompt({ prompt, chatId? })` | Must be triggered by a user gesture inside the iframe (tracked via a short gesture window on pointer/key events inside the bridge, rejected if called on load or timer). Defaults to the originating chat (or lets the user pick/confirm the target chat if the originating chat was archived/deleted). Opens a **confirmation dialog** showing the app name, target chat/agent, and the exact prompt text (scrollable, with hidden characters escaped via `visibleText`). On confirm, submits through `TaskQueue.submit(..., 'user')` and resolves immediately with `{ chatId, messageId }` (fire-and-forget, my call — consistent with `runWorkflow`, since agent turns can pause for approval cards or take minutes). |
| `zumi.runWorkflow({ workflow, input? })` | Same user-gesture requirement. Resolves `workflow` by ID or exact name on the server. Opens a **confirmation dialog** showing the app name, target workflow name, and exact input text. On confirm, triggers the workflow (`WorkflowRunner.run`) and returns `{ runId, workflowId }` so the widget can show a status/link. |

**Per-app trust (pinned Mini-Apps only; scoping rules are my call):**
- Confirmation dialogs for `sendPrompt` and `runWorkflow` on a **pinned** Mini-App include a checkbox: *"Always allow `<App>` to send prompts to this chat"* / *"Always allow `<App>` to run `<Workflow>`"*.
- Trust is scoped rather than blanket: `trust: { sendPromptChatIds?: string[]; runWorkflowIds?: string[] }` stored on the pinned Mini-App record (`miniapps.json`), never on inline unpinned chat widgets. A prompt to a different chat or a different workflow still asks for confirmation.
- Pre-trust bypasses only the confirmation dialog — the user-gesture requirement still applies so a trusted app can never fire prompts or workflows silently on load or on a timer.
- Replacing a pinned app's code via **Update "\<existing name\>"** automatically resets `trust` to empty so updated code cannot silently inherit old permissions.
- Users can view and revoke individual trust entries at any time from the Mini-App's header menu (`Permissions`).
- **Audit logging:** Every executed `sendPrompt` and `runWorkflow` bridge action writes an audit record through `AuditService.record` (naming the Mini-App, action, target, and whether it was confirmed or pre-trusted).

### 4. Inline Chat Experience & Pinning

- Every rendered `<MiniAppCard>` in a finished agent message has a compact top bar:
  - Title + small format tag (`HTML` or `React`).
  - **Pin** button (pins to **Apps** and saves the widget's code, format, title, source `chatId`, `messageId`, and `cwd`; if a pinned Mini-App already came from this chat, offers **Pin as new** or **Update "<existing name>"** so iterating with an agent on a tool is seamless).
  - **Expand** (full-window modal overlay, like `DiagramViewer`).
  - **Source** toggle (shows syntax-highlighted code) and **Reload** (remounts iframe).
- Unpinned inline widgets never auto-execute `sendPrompt` or `runWorkflow`, and cannot gain persistent trust until pinned.

### 5. Dedicated "Apps" Rail Mode & Management UI

- **Rail (`Rail.tsx`, `state/railMode.ts`):**
  - `RailMode` expands to `'agents' | 'routines' | 'workflows' | 'apps'`.
  - New **Apps** icon on the left Rail (placed after Workflows / To-dos, with a clean app-grid/window glyph) and in the phone drawer's rail. (Phone bottom tab bar stays 5 tabs so targets stay roomy; Apps is one tap in the drawer rail and in Ctrl+K.)
  - Routes (`state/route.ts`, `shared/src/appPaths.ts`): `/apps` (empty state or last-opened app) and `/apps/<id>`.
  - **Command Palette (`CommandPalette.tsx`):** Lists **Apps** under views and every pinned Mini-App by title so Ctrl+K jumps straight to any personal tool.
- **Apps Sidebar (`AppsSidebar.tsx`):**
  - Lists pinned Mini-Apps (search filter, sorted by most recently used or pinned), showing title, source folder basename (if any), and an active state.
  - Row `⋯` menu: Rename, Permissions (trust toggles), Reset saved state, Open source chat, Delete.
- **Apps Main Pane (`MiniAppView.tsx`):**
  - Compact header: App title (inline-editable or via menu), folder chip (showing the scoped folder for `readFile`, if any), **Open source chat** button, **Ask agent to update** button (opens source chat with a prefilled prompt referencing the Mini-App so the user can ask for tweaks), **Reload**, **Source**, and **⋯** (Permissions, Reset state, Delete).
  - Body: Full-height sandboxed iframe running the Mini-App.
  - Empty state on `/apps` when nothing is pinned: plain one-paragraph explanation + starter suggestion ("Ask any agent to build an interactive dashboard, form, or calculator, then click Pin").

### 6. Backend Storage, RPCs & Wiring

- **Data files (`docs/architecture/data.md`):**
  - `<data>/miniapps.json`: array of `PinnedMiniApp` records (`id`, `title`, `format`, `code`, `chatId`, `messageId`, `cwd`, `trust`, `createdAt`, `updatedAt`, `lastOpenedAt`).
  - `<data>/miniapps-state/<id>.json`: per-app persisted KV state (cleaned up on app delete).
- **Backend area (`core/miniapps/` + `wiring/miniapps.ts`):**
  - `MiniAppStore`: atomic JSON persistence for `miniapps.json` and `miniapps-state/`, caps (e.g. max 100 pinned apps, 200 KiB code, 256 KiB state).
  - `MiniAppFiles`: scoped `readFile` using `realpath` containment + secret-file denylist + 5 MiB limit + UTF-8 check.
  - `MiniAppBridge`: executes validated `sendPrompt` (via `TaskQueue.submit`), `runWorkflow` (via `WorkflowRunner.run`), and records audit events.
- **RPCs (`shared/src/types.ts`, `rpc/handlers/miniAppsHandlers.ts`, `frontend/src/net/api.ts`):**
  - `miniapps:list`, `miniapps:pin`, `miniapps:update` (code/title/trust), `miniapps:remove`, `miniapps:getState`, `miniapps:setState`, `miniapps:readFile`, `miniapps:sendPrompt`, `miniapps:runWorkflow`.
  - Server broadcast event: `miniapps:changed` so all open tabs stay in sync.
- **Backup:** Include `miniapps.json` and `miniapps-state/` in ZumiBot's backup archive if applicable (left to builder to wire into `core/backup/`).

### 7. What's Left to the Builder

- Exact icon SVG geometry, CSS styling details, and responsive breakpoints (following `styles/index.css`, `studio.css`, and `palette.test.ts`).
- Exact Vite build config for `dist/miniapp-react.js` (mirroring `vite.sw.config.ts`) and `sucrase` version pinning.
- Exact wiring into `core/backup/` and `zumi-bot-docs/` user documentation + `docs/architecture/mini-apps.md`.
- Unit tests across `shared`, `backend`, and `frontend` (`state/` pure modules) and an E2E test covering inline render, pin, `readFile`, and confirmed `sendPrompt` / `runWorkflow`.
