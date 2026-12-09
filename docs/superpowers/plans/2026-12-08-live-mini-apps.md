# Live Mini-Apps Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let agents emit interactive HTML/CSS/JS (default) and React/JSX Mini-Apps inline in chat replies, pin them to a dedicated **Apps** Rail view, and connect them to ZumiBot via a safe `window.zumi` bridge (`state`, scoped `readFile`, confirmed/trusted `sendPrompt` and `runWorkflow`).

**Architecture:** Agents emit fenced ```` ```miniapp ```` blocks rendered inside opaque-origin `<iframe sandbox="allow-scripts">` (`srcdoc`, closed CSP, zero external network). Plain HTML runs directly; React/JSX lazy-loads `sucrase` in the frontend and inlines an authenticated, cached `/miniapp-react.js` bundle built by Vite. Backend (`core/miniapps/`, `wiring/miniapps.ts`, `miniapps:*` RPCs) owns persistence (`miniapps.json`, `miniapps-state/`), scoped file reads with secret-file blocking, prompt/workflow execution, and audit logging.

**Tech Stack:** TypeScript, Node >= 22, React 19, Vite 8, Vitest (node env), `sucrase` (pinned exact version in frontend).

**Spec:** [docs/superpowers/specs/2026-12-08-live-mini-apps-design.md](../specs/2026-12-08-live-mini-apps-design.md)

## Global Constraints

- Exact dependency versions only; no external CDN fetches from Mini-Apps.
- Main page CSP stays strict (`script-src 'self'`, `connect-src 'self'`, `frame-ancestors 'self'`); `PUBLIC_FILES` is not expanded for Mini-App runtime assets.
- All host UI controls use `data-tip` (never `title`; enforced by `noTitleAttribute.test.ts`), pass WCAG AA across all themes/accents (`palette.test.ts`), and register new stylesheets in `styles/index.css` (`stylesheet.test.ts`).
- `CLAUDE.md` stays under 16 KB (`repoDocs.test.ts`); new backend area gets `docs/architecture/mini-apps.md`, an index line in `CLAUDE.md`, and `core/miniapps/CLAUDE.md`.
- Frontend unit tests run in Vitest `node` environment, so all parsing, bridge gating, routing, and list logic lives in pure `frontend/src/state/` modules.

## Review Focus

1. **Symlink escape or secret-file read via `zumi.readFile`:** A symlink inside `cwd` pointing to `.env`, `.git/config`, or outside `cwd` must be rejected by checking `realpath` containment and `isSecretPath` on both requested and resolved paths (pinned in Task 2).
2. **Code update silently inheriting prior trust:** Updating a pinned app's `code` must reset `trust` to `{}` so updated code cannot reuse old approvals (pinned in Task 2).
3. **Unprompted `sendPrompt` / `runWorkflow` on load or timer:** Bridge calls without an active user gesture inside the iframe must be rejected even when the app is pre-trusted (pinned in Task 5).
4. **Streaming / malformed block or JSX syntax error:** Streaming `miniapp` blocks stay plain code blocks; JSX compile errors and React runtime throws render a contained error state without crashing `MessageList` (pinned in Task 4 & Task 6).
5. **`</script>` breakout in `srcdoc`:** Widget source containing literal `</script>` must be safely escaped when embedded in the `srcdoc` harness (pinned in Task 4).

---

### Task 1: Shared Mini-App types, parser, paths, and secret-file rules

**Files:**
- Create: `zumi-bot-server/shared/src/miniApps.ts`
- Modify: `zumi-bot-server/shared/src/appPaths.ts`
- Modify: `zumi-bot-server/shared/src/types.ts`
- Test: `zumi-bot-server/shared/tests/miniApps.test.ts`

**Interfaces:**
- Consumes: `ZumiBotApi`, `ServerEvent` in `shared/src/types.ts`.
- Produces:
  - `MiniAppFormat = 'html' | 'jsx' | 'tsx'`
  - `MiniAppTrust = { sendPromptChatIds?: string[]; runWorkflowIds?: string[] }`
  - `PinnedMiniApp = { id: string; title: string; format: MiniAppFormat; code: string; chatId: string | null; messageId: string | null; cwd: string | null; trust: MiniAppTrust; createdAt: number; updatedAt: number; lastOpenedAt: number | null }`
  - `MiniAppPinInput`, `MiniAppUpdateInput`, `MiniAppReadFileResult`, `MiniAppSendPromptResult`, `MiniAppRunWorkflowResult`
  - Constants: `MINIAPP_CODE_MAX = 200 * 1024`, `MINIAPP_STATE_MAX = 256 * 1024`, `MINIAPP_FILE_MAX = 5 * 1024 * 1024`, `MINIAPP_APPS_MAX = 100`, `MINIAPP_TITLE_MAX = 100`
  - Pure functions: `parseMiniAppInfo(info: string): { format: MiniAppFormat; title: string | null } | null`, `extractHtmlTitle(html: string): string | null`, `isSecretPath(relPath: string): boolean`, `hasTrustedChat(trust: MiniAppTrust, chatId: string): boolean`, `hasTrustedWorkflow(trust: MiniAppTrust, workflowId: string): boolean`, `grantTrustedChat`, `grantTrustedWorkflow`, `revokeTrustedChat`, `revokeTrustedWorkflow`
  - Paths in `shared/src/appPaths.ts`: `APPS = '/apps'`, `appsPath(appId: string | null): string`, `appsFromPath(pathname: string): { appId: string | null } | null`
  - `ZumiBotApi['miniapps']` and `ServerEvent` entry `{ event: 'miniapps:changed' }`

- [ ] **Step 1: Write failing tests in `zumi-bot-server/shared/tests/miniApps.test.ts`**

```ts
import { describe, expect, it } from 'vitest'
import {
  extractHtmlTitle,
  grantTrustedChat,
  grantTrustedWorkflow,
  hasTrustedChat,
  hasTrustedWorkflow,
  isSecretPath,
  parseMiniAppInfo,
  revokeTrustedChat,
  revokeTrustedWorkflow
} from '../src/miniApps'
import { appsFromPath, appsPath } from '../src/appPaths'

describe('parseMiniAppInfo', () => {
  it('parses default html, explicit jsx/tsx, and quoted title', () => {
    expect(parseMiniAppInfo('miniapp')).toEqual({ format: 'html', title: null })
    expect(parseMiniAppInfo('miniapp html title="Sales CSV Explorer"')).toEqual({ format: 'html', title: 'Sales CSV Explorer' })
    expect(parseMiniAppInfo("miniapp tsx title='Trace Viewer'")).toEqual({ format: 'tsx', title: 'Trace Viewer' })
    expect(parseMiniAppInfo('miniapp jsx')).toEqual({ format: 'jsx', title: null })
    expect(parseMiniAppInfo('javascript')).toBeNull()
  })
})

describe('extractHtmlTitle', () => {
  it('reads <title> text and trims it', () => {
    expect(extractHtmlTitle('<html><head><title>  My Calc </title></head></html>')).toBe('My Calc')
    expect(extractHtmlTitle('<div>no title</div>')).toBeNull()
  })
})

describe('isSecretPath', () => {
  it('blocks common secret files and .git internals', () => {
    for (const p of ['.env', 'sub/.env.local', 'cert.pem', 'priv.key', 'id_rsa', 'id_ed25519', '.npmrc', '.netrc', 'credentials.json', '.git/config', 'a/.git/HEAD']) {
      expect(isSecretPath(p), p).toBe(true)
    }
    for (const p of ['data.csv', 'logs/app.log', 'report.json', 'env-notes.md']) {
      expect(isSecretPath(p), p).toBe(false)
    }
  })
})

describe('trust helpers', () => {
  it('grants and revokes per-chat and per-workflow trust without duplicates', () => {
    let t = grantTrustedChat({}, 'c1')
    t = grantTrustedChat(t, 'c1')
    expect(hasTrustedChat(t, 'c1')).toBe(true)
    expect(hasTrustedChat(t, 'c2')).toBe(false)
    expect(hasTrustedChat(revokeTrustedChat(t, 'c1'), 'c1')).toBe(false)

    let w = grantTrustedWorkflow({}, 'w1')
    expect(hasTrustedWorkflow(w, 'w1')).toBe(true)
    expect(hasTrustedWorkflow(revokeTrustedWorkflow(w, 'w1'), 'w1')).toBe(false)
  })
})

describe('apps paths', () => {
  it('round-trips /apps and /apps/<id>', () => {
    expect(appsPath(null)).toBe('/apps')
    expect(appsPath('app-1')).toBe('/apps/app-1')
    expect(appsFromPath('/apps')).toEqual({ appId: null })
    expect(appsFromPath('/apps/app-1')).toEqual({ appId: 'app-1' })
    expect(appsFromPath('/apps/a/b')).toBeNull()
    expect(appsFromPath('/workflows')).toBeNull()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run zumi-bot-server/shared/tests/miniApps.test.ts`
Expected: FAIL (module `../src/miniApps` not found).

- [ ] **Step 3: Implement `shared/src/miniApps.ts`, `shared/src/appPaths.ts`, and `shared/src/types.ts`**

- Implement types, constants, `parseMiniAppInfo`, `extractHtmlTitle`, `isSecretPath`, and trust helpers in `zumi-bot-server/shared/src/miniApps.ts`.
- Add `APPS`, `appsPath`, and `appsFromPath` in `zumi-bot-server/shared/src/appPaths.ts`.
- Add `miniapps` RPC methods (`list`, `pin`, `update`, `remove`, `getState`, `setState`, `readFile`, `sendPrompt`, `runWorkflow`) to `ZumiBotApi` and `{ event: 'miniapps:changed' }` to `ServerEvent` in `zumi-bot-server/shared/src/types.ts`.

- [ ] **Step 4: Run shared tests and typecheck**

Run: `npx vitest run zumi-bot-server/shared/tests/miniApps.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add zumi-bot-server/shared/src/miniApps.ts zumi-bot-server/shared/src/appPaths.ts zumi-bot-server/shared/src/types.ts zumi-bot-server/shared/tests/miniApps.test.ts
git commit -m "feat(shared): add Live Mini-Apps types, parser, paths, and secret rules"
```

---

### Task 2: Backend store, scoped file reader, and system prompt

**Files:**
- Create: `zumi-bot-server/backend/src/core/miniapps/miniAppStore.ts`
- Create: `zumi-bot-server/backend/src/core/miniapps/miniAppFiles.ts`
- Create: `zumi-bot-server/backend/src/core/miniapps/miniAppPrompt.ts`
- Modify: `zumi-bot-server/backend/src/core/chat/chatService.ts` (inject `MINIAPP_SYSTEM` beside `RUN_SYSTEM`)
- Modify: `zumi-bot-server/backend/src/wiring/side.ts` (inject `MINIAPP_SYSTEM` beside `RUN_SYSTEM`)
- Test: `zumi-bot-server/backend/tests/core/miniapps/miniAppStore.test.ts`
- Test: `zumi-bot-server/backend/tests/core/miniapps/miniAppFiles.test.ts`

**Interfaces:**
- Consumes: Task 1 (`@zumibot/shared/miniApps`).
- Produces:
  - `MiniAppStore` (`list()`, `get(id)`, `pin(input)`, `update(id, patch)`, `remove(id)`, `getState(id)`, `setState(id, state)`)
  - `readMiniAppFile(cwd: string, home: string, reqPath: string): Promise<{ ok: true; content: string; size: number; name: string } | { ok: false; error: string }>`
  - `MINIAPP_SYSTEM: string`

- [ ] **Step 1: Write failing tests for `MiniAppStore` and `readMiniAppFile`**

In `backend/tests/core/miniapps/miniAppStore.test.ts`:
- `pin` persists to `<dataDir>/miniapps.json`, enforces `MINIAPP_CODE_MAX` and `MINIAPP_APPS_MAX`.
- `update` with a new `title` or `trust` keeps existing `trust`; `update` with changed `code` **resets `trust` to `{}`** (Review Focus #2).
- `setState` / `getState` persists JSON to `<dataDir>/miniapps-state/<id>.json`, enforces `MINIAPP_STATE_MAX`, and `remove` deletes both the app entry and its state file.

In `backend/tests/core/miniapps/miniAppFiles.test.ts`:
- Reads a regular UTF-8 file inside `cwd` (relative or absolute path inside `cwd`).
- Rejects `../outside.txt`, symlinks pointing outside `cwd`, symlinks pointing to `.env` inside `cwd`, `.git/config`, binary files containing NUL bytes, and files over `MINIAPP_FILE_MAX` (Review Focus #1).

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run zumi-bot-server/backend/tests/core/miniapps/`
Expected: FAIL (modules not found).

- [ ] **Step 3: Implement `miniAppStore.ts`, `miniAppFiles.ts`, `miniAppPrompt.ts`, and wire `MINIAPP_SYSTEM`**

- `MiniAppStore`: serialize writes on an internal promise queue with temp-file + `rename` atomic writes (same pattern as `WorkflowStore`). On `update(id, patch)`, if `patch.code !== undefined && patch.code !== existing.code`, clear `trust` to `{}`.
- `readMiniAppFile`: resolve `~` against `home`, resolve relative path against `cwd`, check `isSecretPath` on requested path, `realpath` both `cwd` and target, ensure `relative(realRoot, realFile)` is non-empty and does not start with `..` or `isAbsolute`, check `isSecretPath(rel)` again on the resolved relative path, `stat` for regular file and `size <= MINIAPP_FILE_MAX`, read bytes and reject if buffer contains `0x00` (NUL).
- `MINIAPP_SYSTEM`: concise fixed paragraph instructing agents to emit ```` ```miniapp html title="..." ```` by default (plain HTML/CSS/JS), supporting `jsx`/`tsx` (default-exporting a React component) when requested, using ZumiBot CSS vars and `window.zumi` (`state.get/set`, `readFile`, `sendPrompt`, `runWorkflow`), and never using external CDNs.
- Inject `!caps.remote ? MINIAPP_SYSTEM : ''` beside `RUN_SYSTEM` in `chatService.ts` and `wiring/side.ts`.

- [ ] **Step 4: Run backend tests**

Run: `npx vitest run zumi-bot-server/backend/tests/core/miniapps/`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add zumi-bot-server/backend/src/core/miniapps/ zumi-bot-server/backend/src/core/chat/chatService.ts zumi-bot-server/backend/src/wiring/side.ts zumi-bot-server/backend/tests/core/miniapps/
git commit -m "feat(backend): add MiniAppStore, scoped file reader, and system prompt"
```

---

### Task 3: Backend bridge service, audit records, RPC handlers, wiring, and backup

**Files:**
- Create: `zumi-bot-server/backend/src/core/miniapps/miniAppBridge.ts`
- Create: `zumi-bot-server/backend/src/rpc/handlers/miniAppsHandlers.ts`
- Create: `zumi-bot-server/backend/src/wiring/miniapps.ts`
- Modify: `zumi-bot-server/backend/src/rpc/handlers/deps.ts`
- Modify: `zumi-bot-server/backend/src/app.ts`
- Modify: `zumi-bot-server/backend/src/core/backup/backupScope.ts`
- Test: `zumi-bot-server/backend/tests/core/miniapps/miniAppBridge.test.ts`
- Test: `zumi-bot-server/backend/tests/rpc/miniAppsHandlers.test.ts`

**Interfaces:**
- Consumes: Task 2 (`MiniAppStore`, `readMiniAppFile`), `ChatStore`, `TaskQueue.submit`, `WorkflowStore`/`WorkflowRunner.run`, `AuditService.record`.
- Produces:
  - `MINIAPP_AUDIT_TOOL = 'MiniApp'`
  - `MiniAppBridge` (`readFile(o: { appId?: string; chatId?: string; path: string })`, `sendPrompt(o: { appId?: string; chatId: string; prompt: string; trusted: boolean })`, `runWorkflow(o: { appId?: string; workflow: string; input?: string; trusted: boolean })`)
  - `wireMiniApps(ctx, needs)`
  - RPC handlers for `miniapps:list|pin|update|remove|getState|setState|readFile|sendPrompt|runWorkflow`.

- [ ] **Step 1: Write failing tests for `MiniAppBridge` and `miniAppsHandlers`**

In `miniAppBridge.test.ts`:
- `readFile` resolves `cwd` from pinned app (`appId`) or originating chat (`chatId`), rejects archived/missing chats with no `cwd`.
- `sendPrompt` submits via `TaskQueue.submit(chatId, prompt, ...)` with `'user'`, returns `{ chatId, messageId }`, and calls `AuditService.record` with `tool: 'MiniApp'`, `decision: { kind: 'runByUser' }`.
- `runWorkflow` resolves workflow by ID or exact case-insensitive name, rejects ambiguous/unknown names or workflows with problems, starts run via `WorkflowRunner.run`, returns `{ runId, workflowId }`, and records an audit entry.

In `miniAppsHandlers.test.ts`:
- Verifies RPC argument validation and `miniapps:changed` broadcast on `pin`, `update`, and `remove`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run zumi-bot-server/backend/tests/core/miniapps/miniAppBridge.test.ts zumi-bot-server/backend/tests/rpc/miniAppsHandlers.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `miniAppBridge.ts`, `miniAppsHandlers.ts`, `wiring/miniapps.ts`, wire in `app.ts`, and add to `backupScope.ts`**

- Follow `wiring/processes.ts` and `rpc/handlers/workflowsHandlers.ts` patterns.
- In `backupScope.ts`, include `miniapps.json` and `miniapps-state/` alongside `workflows.json`.

- [ ] **Step 4: Run backend tests and typecheck**

Run: `npx vitest run zumi-bot-server/backend/tests/core/miniapps/ zumi-bot-server/backend/tests/rpc/miniAppsHandlers.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add zumi-bot-server/backend/src/core/miniapps/miniAppBridge.ts zumi-bot-server/backend/src/rpc/handlers/miniAppsHandlers.ts zumi-bot-server/backend/src/rpc/handlers/deps.ts zumi-bot-server/backend/src/wiring/miniapps.ts zumi-bot-server/backend/src/app.ts zumi-bot-server/backend/src/core/backup/backupScope.ts zumi-bot-server/backend/tests/core/miniapps/miniAppBridge.test.ts zumi-bot-server/backend/tests/rpc/miniAppsHandlers.test.ts
git commit -m "feat(backend): wire Mini-Apps bridge, RPC handlers, audit, and backup"
```

---

### Task 4: Offline React sandbox runtime build + frontend `sucrase` compiler & `srcdoc` builder

**Files:**
- Modify: `zumi-bot-server/frontend/package.json` (add exact-pinned `sucrase` and `vite build -c vite.miniapp.config.ts` to `build`)
- Create: `zumi-bot-server/frontend/vite.miniapp.config.ts`
- Create: `zumi-bot-server/frontend/src/miniapp-runtime/reactRuntime.ts`
- Create: `zumi-bot-server/frontend/src/state/miniAppSandbox.ts`
- Create: `zumi-bot-server/frontend/src/net/miniAppRuntime.ts`
- Test: `zumi-bot-server/frontend/tests/miniAppSandbox.test.ts`

**Interfaces:**
- Consumes: Task 1 (`MiniAppFormat`).
- Produces:
  - `dist/miniapp-react.js` (IIFE exposing `window.__ZUMI_REACT__ = { React, ReactDOM, jsxRuntime }`)
  - `MINIAPP_CHANNEL = 'zumibot-miniapp'`, `GESTURE_WINDOW_MS = 1000`
  - `buildMiniAppSrcDoc(opts: { format: MiniAppFormat; code: string; nonce: string; reactRuntimeSource?: string; tokens: Record<string, string>; dark: boolean }): string`
  - `compileMiniAppJsx(code: string, format: 'jsx' | 'tsx'): Promise<{ ok: true; compiled: string } | { ok: false; error: string }>`
  - `loadReactRuntime(): Promise<string>` (authenticated `fetch('/miniapp-react.js')`, cached in memory)

- [ ] **Step 1: Write failing tests in `zumi-bot-server/frontend/tests/miniAppSandbox.test.ts`**

Test assertions:
- HTML `srcdoc` includes closed CSP (`default-src 'none'`, `connect-src 'none'`, no external URLs), injects theme CSS tokens, injects `window.zumi` bridge with the per-mount `nonce`, and escapes literal `</script>` inside injected payloads (Review Focus #5).
- JSX/TSX `srcdoc` inlines `reactRuntimeSource`, mounts default export into `#root` inside an error boundary, and escapes `</script>` inside compiled user code (Review Focus #4 & #5).

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run zumi-bot-server/frontend/tests/miniAppSandbox.test.ts`
Expected: FAIL.

- [ ] **Step 3: Install exact-pinned `sucrase`, create `vite.miniapp.config.ts`, `reactRuntime.ts`, `miniAppSandbox.ts`, and `miniAppRuntime.ts`**

- Install `sucrase` with `--save-exact` in `zumi-bot-server/frontend`.
- `vite.miniapp.config.ts` mirrors `vite.sw.config.ts` (`emptyOutDir: false`, `formats: ['iife']`, `fileName: () => 'miniapp-react.js'`).
- `miniAppSandbox.ts`: replace `</script` (case-insensitive) with `<\/script` when interpolating into inline `<script>` blocks; bridge script tracks last pointer/key timestamp (`Date.now()`) and attaches `gesture: Date.now() - lastGesture <= GESTURE_WINDOW_MS` to every `postMessage` request; also attaches a `ResizeObserver` posting `{ channel, nonce, type: 'resize', height }`.
- `miniAppRuntime.ts`: lazy `import('sucrase')` with `transforms: format === 'tsx' ? ['jsx', 'typescript'] : ['jsx']` and `production: true`, returning `{ ok: false, error }` cleanly on syntax error (Review Focus #4).

- [ ] **Step 4: Run tests and verify `miniapp-react.js` builds**

Run: `npx vitest run zumi-bot-server/frontend/tests/miniAppSandbox.test.ts && npm run build:server`
Expected: PASS and `zumi-bot-server/frontend/dist/miniapp-react.js` exists.

- [ ] **Step 5: Commit**

```bash
git add package-lock.json zumi-bot-server/frontend/package.json zumi-bot-server/frontend/vite.miniapp.config.ts zumi-bot-server/frontend/src/miniapp-runtime/ zumi-bot-server/frontend/src/state/miniAppSandbox.ts zumi-bot-server/frontend/src/net/miniAppRuntime.ts zumi-bot-server/frontend/tests/miniAppSandbox.test.ts
git commit -m "feat(frontend): add offline React sandbox runtime, JSX compiler, and srcdoc builder"
```

---

### Task 5: Frontend RPC client, Mini-App store hook, bridge gating, and `MiniAppFrame`

**Files:**
- Modify: `zumi-bot-server/frontend/src/net/api.ts`
- Create: `zumi-bot-server/frontend/src/state/miniApps.ts`
- Create: `zumi-bot-server/frontend/src/net/useMiniApps.ts`
- Create: `zumi-bot-server/frontend/src/components/MiniAppConfirmDialog.tsx`
- Create: `zumi-bot-server/frontend/src/components/MiniAppFrame.tsx`
- Test: `zumi-bot-server/frontend/tests/miniApps.test.ts`

**Interfaces:**
- Consumes: Task 1 (`@zumibot/shared/miniApps`), Task 4 (`miniAppSandbox.ts`, `miniAppRuntime.ts`), `api` (`net/api.ts`).
- Produces:
  - `api.miniapps` methods + `miniapps:changed` subscription in `net/api.ts`
  - Pure `state/miniApps.ts`: `evaluateBridgeCall(req, ctx): BridgeDecision` (`'execute' | 'confirm' | 'reject'`), `filterMiniApps(apps, query)`, `sortMiniApps(apps)`, `existingAppsForChat(apps, chatId)`
  - `useMiniApps()` hook
  - `<MiniAppFrame>` and `<MiniAppConfirmDialog>`

- [ ] **Step 1: Write failing tests in `zumi-bot-server/frontend/tests/miniApps.test.ts`**

Test assertions:
- `evaluateBridgeCall` rejects wrong nonce or unknown method.
- `sendPrompt` / `runWorkflow` with `gesture: false` is **rejected even when the pinned app is pre-trusted** (Review Focus #3).
- `sendPrompt` with `gesture: true` returns `'confirm'` for unpinned widgets or untrusted chats, and `'execute'` only for a pinned app where `hasTrustedChat(trust, targetChatId)` is true.
- `runWorkflow` with `gesture: true` returns `'confirm'` unless `hasTrustedWorkflow(trust, workflowId)` is true.
- `readFile` on an inline unpinned widget before user activation returns `'reject'` (prompting activation); on an opened pinned app returns `'execute'`.
- `existingAppsForChat` finds pinned apps linked to a chat so the Pin button can offer "Update existing".

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run zumi-bot-server/frontend/tests/miniApps.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `net/api.ts`, `state/miniApps.ts`, `net/useMiniApps.ts`, `MiniAppConfirmDialog.tsx`, and `MiniAppFrame.tsx`**

- `MiniAppConfirmDialog.tsx`: shows app name, target chat/agent or workflow, exact prompt/input escaped via `visibleText`, and (when pinned) a checkbox to trust this specific chat/workflow.
- `MiniAppFrame.tsx`: renders `<iframe sandbox="allow-scripts" srcDoc={...} />`, probes active CSS theme tokens (same pattern as `Diagram.tsx`) and posts live theme updates, handles `postMessage` via `evaluateBridgeCall`, runs confirmation dialog when needed, persists trust grant via `api.miniapps.update` when checkbox is checked, and shows compile errors cleanly when `compileMiniAppJsx` fails.

- [ ] **Step 4: Run frontend tests**

Run: `npx vitest run zumi-bot-server/frontend/tests/miniApps.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add zumi-bot-server/frontend/src/net/api.ts zumi-bot-server/frontend/src/state/miniApps.ts zumi-bot-server/frontend/src/net/useMiniApps.ts zumi-bot-server/frontend/src/components/MiniAppConfirmDialog.tsx zumi-bot-server/frontend/src/components/MiniAppFrame.tsx zumi-bot-server/frontend/tests/miniApps.test.ts
git commit -m "feat(frontend): add Mini-Apps RPC client, bridge gating, and sandboxed iframe"
```

---

### Task 6: Inline chat `MiniAppCard`, `Markdown.tsx` integration, and styles

**Files:**
- Create: `zumi-bot-server/frontend/src/components/MiniAppCard.tsx`
- Create: `zumi-bot-server/frontend/src/styles/mini-apps.css`
- Modify: `zumi-bot-server/frontend/src/styles/index.css`
- Modify: `zumi-bot-server/frontend/src/components/Markdown.tsx`
- Modify: `zumi-bot-server/frontend/src/components/MessageList.tsx`
- Test: `zumi-bot-server/frontend/tests/miniAppCard.test.ts`

**Interfaces:**
- Consumes: Task 1 (`parseMiniAppInfo`, `extractHtmlTitle`), Task 5 (`MiniAppFrame`, `useMiniApps`, `existingAppsForChat`).
- Produces:
  - `MiniAppScope` context in `Markdown.tsx` (`{ chatId: string; messageId: string; cwd: string | null; streaming: boolean; readOnly: boolean } | null`)
  - `shouldRenderMiniApp(scope, foreign): boolean` (pure helper)
  - `<MiniAppCard>` component + `styles/mini-apps.css`

- [ ] **Step 1: Write failing tests in `zumi-bot-server/frontend/tests/miniAppCard.test.ts`**

Test assertions:
- `shouldRenderMiniApp` returns `false` when `scope` is null, `scope.streaming` is true (Review Focus #4), `scope.readOnly` is true, or `foreign` is true; returns `true` for finished non-foreign, non-read-only chat replies.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run zumi-bot-server/frontend/tests/miniAppCard.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `MiniAppCard.tsx`, `Markdown.tsx` hook, `MessageList.tsx` scope provider, and `styles/mini-apps.css`**

- In `Markdown.tsx#PreBlock`: check `parseMiniAppInfo` on the code block's language/meta string; if matched and `shouldRenderMiniApp(scope, foreign)` holds, render `<MiniAppCard>`, else `<CodeBlock>`.
- `MiniAppCard.tsx`: header with title, `HTML`/`React` badge, **Pin** button (if `existingAppsForChat` is non-empty, opens a small menu with **Pin as new** and **Update "\<name\>"**), **Expand** modal (portalled to `body`, with safe-area padding), **Source** toggle, and **Reload**; body renders `<MiniAppFrame>` clamped to 160–640 px height.
- Add `@import './mini-apps.css';` to `styles/index.css` before `studio.css`. Use `data-tip` (never `title`).

- [ ] **Step 4: Run card, stylesheet, palette, and no-title tests**

Run: `npx vitest run zumi-bot-server/frontend/tests/miniAppCard.test.ts zumi-bot-server/frontend/tests/stylesheet.test.ts zumi-bot-server/frontend/tests/palette.test.ts zumi-bot-server/frontend/tests/noTitleAttribute.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add zumi-bot-server/frontend/src/components/MiniAppCard.tsx zumi-bot-server/frontend/src/components/Markdown.tsx zumi-bot-server/frontend/src/components/MessageList.tsx zumi-bot-server/frontend/src/styles/mini-apps.css zumi-bot-server/frontend/src/styles/index.css zumi-bot-server/frontend/tests/miniAppCard.test.ts
git commit -m "feat(frontend): render interactive Mini-Apps inline in chat replies with Pin"
```

---

### Task 7: Dedicated "Apps" Rail mode, sidebar, full-pane `MiniAppView`, routing, and Command Palette

**Files:**
- Modify: `zumi-bot-server/frontend/src/state/railMode.ts`
- Modify: `zumi-bot-server/frontend/src/state/route.ts`
- Modify: `zumi-bot-server/frontend/src/components/Rail.tsx`
- Create: `zumi-bot-server/frontend/src/components/AppsSidebar.tsx`
- Create: `zumi-bot-server/frontend/src/components/MiniAppView.tsx`
- Modify: `zumi-bot-server/frontend/src/state/commandPalette.ts`
- Modify: `zumi-bot-server/frontend/src/components/CommandPalette.tsx`
- Modify: `zumi-bot-server/frontend/src/App.tsx`
- Test: `zumi-bot-server/frontend/tests/railApps.test.ts`

**Interfaces:**
- Consumes: Task 1 (`appsPath`, `appsFromPath`), Task 5 (`useMiniApps`, `MiniAppFrame`, `filterMiniApps`, `sortMiniApps`).
- Produces:
  - `RailMode = 'agents' | 'routines' | 'workflows' | 'apps'`
  - `RailEntry` including `'apps'`
  - `<AppsSidebar>` and `<MiniAppView>` wired into `App.tsx` at `/apps` and `/apps/<id>`, plus Ctrl+K palette entries for **Apps** and each pinned Mini-App.

- [ ] **Step 1: Write failing tests in `zumi-bot-server/frontend/tests/railApps.test.ts`**

Test assertions:
- `loadRailMode` / `saveRailMode` accepts `'apps'`.
- `appsFromPath` / `appsPath` re-exported from `state/route.ts`.
- Command palette search matches the **Apps** view and pinned Mini-App titles.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run zumi-bot-server/frontend/tests/railApps.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement Rail mode, `AppsSidebar.tsx`, `MiniAppView.tsx`, Command Palette integration, and `App.tsx` wiring**

- `Rail.tsx`: add `apps` glyph and button (`data-testid="mode-tab-apps"`, `aria-label="Apps"`).
- `AppsSidebar.tsx`: search box, pinned Mini-App list (title + folder basename), `⋯` row menu (Rename, Permissions, Reset saved state, Open source chat, Delete with `ConfirmDialog`).
- `MiniAppView.tsx`: header (title, folder chip if `cwd` set, **Open source chat**, **Ask agent to update**, **Reload**, **Source**, `⋯` menu with Permissions modal to revoke individual `sendPromptChatIds` / `runWorkflowIds`, Reset state, Delete), full-height `<MiniAppFrame>`, and clean empty state on `/apps`.
- `App.tsx`: sync `/apps` and `/apps/<id>` with browser history, mount `AppsSidebar` and `MiniAppView` when `mode === 'apps'`, and handle `Pin` navigation / **Ask agent to update** (opens source chat with prefilled draft).

- [ ] **Step 4: Run frontend tests**

Run: `npx vitest run zumi-bot-server/frontend/tests/railApps.test.ts zumi-bot-server/frontend/tests/commandPalette.test.ts zumi-bot-server/frontend/tests/noTitleAttribute.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add zumi-bot-server/frontend/src/state/railMode.ts zumi-bot-server/frontend/src/state/route.ts zumi-bot-server/frontend/src/components/Rail.tsx zumi-bot-server/frontend/src/components/AppsSidebar.tsx zumi-bot-server/frontend/src/components/MiniAppView.tsx zumi-bot-server/frontend/src/state/commandPalette.ts zumi-bot-server/frontend/src/components/CommandPalette.tsx zumi-bot-server/frontend/src/App.tsx zumi-bot-server/frontend/tests/railApps.test.ts
git commit -m "feat(frontend): add Apps rail mode, sidebar, full-pane MiniAppView, and palette search"
```

---

### Task 8: Architecture docs, user docs, and full verification

**Files:**
- Create: `docs/architecture/mini-apps.md`
- Create: `zumi-bot-server/backend/src/core/miniapps/CLAUDE.md`
- Modify: `CLAUDE.md` (add 1 index line under Docs by area; keep under 16 KB)
- Modify: `docs/architecture/data.md` (document `miniapps.json` and `miniapps-state/`)
- Create: `zumi-bot-docs/src/content/docs/guides/mini-apps.md` (and link in docs sidebar if configured)

**Interfaces:**
- Consumes: Tasks 1–7.
- Produces: Updated architecture docs, user docs, and green full suite.

- [ ] **Step 1: Write architecture docs and user docs**

- `docs/architecture/mini-apps.md`: concise reference of the fenced block syntax, sandbox/CSP, offline React runtime, `window.zumi` bridge & trust rules, storage, RPCs, and UI.
- `zumi-bot-server/backend/src/core/miniapps/CLAUDE.md`: pointer to `docs/architecture/mini-apps.md`.
- Add `- [Live Mini-Apps](docs/architecture/mini-apps.md): ...` to `CLAUDE.md` and entries to `docs/architecture/data.md`.
- Add user guide in `zumi-bot-docs/`.

- [ ] **Step 2: Run full test suite, typecheck, lint, and server build**

Run: `npm test && npm run typecheck && npm run lint && npm run build:server`
Expected: All unit tests (including `repoDocs.test.ts`, `palette.test.ts`, `stylesheet.test.ts`, `noTitleAttribute.test.ts`), `tsc --noEmit`, ESLint, and Vite/server builds PASS with zero errors.

- [ ] **Step 3: Commit**

```bash
git add docs/architecture/mini-apps.md docs/architecture/data.md CLAUDE.md zumi-bot-server/backend/src/core/miniapps/CLAUDE.md zumi-bot-docs/
git commit -m "docs: document Live Mini-Apps architecture and user guide"
```
