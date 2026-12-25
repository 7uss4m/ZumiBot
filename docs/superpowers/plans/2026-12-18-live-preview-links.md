# Live Preview Links Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a chat's background process serves HTTP, ZumiBot proxies it on its own origin (a subdomain per preview, or a port slot as fallback). It shows a private link on the process row, with an opt-in, expiring, tokened public link.

**Architecture:**
- New area `core/previews/`:
  - `portScan.ts` finds HTTP ports owned by a process group.
  - `PreviewService` keeps previews in memory, tied to process events.
  - `http/preview.ts` is a Host-dispatched reverse proxy that runs before every other route.
- Access: one-time codes for private access; path tokens plus an optional password for public access. Cookies are bound to the minting ZumiBot session.
- Caddy on-demand TLS, gated by `/__zumi/tls-ask`.

**Tech Stack:** Node 22 `http`/`net` (no proxy dependency), React 19, vitest, backend `qrcode` 1.5.4 (already a dependency).

**Spec:** `docs/superpowers/specs/2026-12-18-live-preview-links-design.md`. Read it first. This plan argues from it and does not repeat its reasoning.

**Worktree:** `.claude/worktrees/live-preview-links`, branch `claude/live-preview-links`. Before running tests, link `node_modules/@zumibot/*` to this worktree's workspaces, or tests run main's code.

## Global Constraints

- **No commits.** The user commits by hand. Each task ends with "stage", never `git commit`.
- Server binds `127.0.0.1` only. The proxy target is only a port found by `portScan` for that preview's process group, and never comes from the request.
- Secrets (codes, tokens, passwords, session tokens) never go into logs, URLs other than the link itself, error messages or audit records.
- Dependencies pinned exactly; no new dependency without asking.
- Copy, verbatim:
  - `This preview has ended.` (404 body)
  - `Not available on a public preview.` (403)
  - `The dev server isn't answering. It may be restarting.` (502)
  - `I understand anyone with this link can use the running app.` (public dialog tick box)
  - `No preview slot free (N in use)`
  - `Set up preview links`
- Limits:

  | Limit | Value |
  |---|---|
  | Previews per process | 3 |
  | Previews server-wide | 20 |
  | Port slots | at most 20 |
  | Live public links per preview | 5 |
  | Enter code | 60 s, single use |
  | Preview cookie | 12 h |
  | Public TTLs | `1h`, `4h`, `process` |
  | Public token | 32 random bytes, base64url, 43 chars |
  | Label | 26 chars, lowercase base32 |
  | Scan | 1 s for the first 60 s, then 10 s |
  | HTTP probe | 1 s timeout |
  | Inspector ports skipped | 9229–9230 |

- Preview state lives in memory only. Nothing new goes in the data dir.
- Comments are short and say *why*. Each area's doc is updated in the same change.

## Review Focus

1. **Dev server bound to `::1` only** (Vite on Node 22 `localhost`). The preview must work, not 502. Pinned in Task 3 (scan) and Task 5 (proxy dials `::1`).
2. **HMR websocket through the proxy.** Upgrades must pass, with `Origin` rewritten, or the page reloads forever. Pinned in Task 5 (WS echo with Origin check).
3. **Process Restart moves the port.** The preview follows the new port and keeps its label and links. Pinned in Task 4.
4. **Signing out on the phone.** The preview tab stops working on the next request. Pinned in Task 4 (cookie session check) and Task 7 (sessionEnded hook).
5. **Percent-encoded traversal on a public link** (`/%40fs/`, `/..%2f`). Blocked after decoding. Pinned in Task 1.

---

### Task 1: Shared types and pure helpers

**Files:**
- Create: `zumi-bot-server/shared/src/preview.ts`
- Test: `zumi-bot-server/shared/tests/preview.test.ts` (match the existing shared test folder)

**Interfaces:**
- Produces:
  - `type PreviewMode = 'subdomain' | 'port' | 'direct' | 'off'`
  - `interface PreviewView { id: string; processId: string; chatId: string; port: number; main: boolean; state: 'live' | 'down'; url: string | null; publicLinks: PublicLinkView[] }`. `url` is the private copy link `<origin>/preview/<id>` (direct mode: `http://127.0.0.1:<port>`; off: `null`).
  - `interface PublicLinkView { id: string; createdAt: number; expiresAt: number; hasPassword: boolean; revoked: boolean }`. Never carries the token or hash.
  - `type PublicTtl = '1h' | '4h' | 'process'`; `PREVIEW_PUBLIC_TTLS: readonly PublicTtl[]`
  - Constants: `PREVIEW_LIMITS = { perProcess: 3, server: 20, slots: 20, publicPerPreview: 5, codeMs: 60_000, cookieMs: 12 * 3600_000, scanFastMs: 1000, scanFastForMs: 60_000, scanSlowMs: 10_000, probeMs: 1000 }`, `INSPECTOR_PORTS = [9229, 9230]`
  - Copy strings: `PREVIEW_ENDED_TEXT`, `PREVIEW_BLOCKED_TEXT`, `PREVIEW_DOWN_TEXT`, `PREVIEW_ACK_TEXT`, `previewSlotsFullText(n: number): string`, `PREVIEW_SETUP_TEXT` (exact copy from Global Constraints)
  - `isPreviewLabel(s: string): boolean`: `/^[a-z2-7]{26}$/`
  - `parsePreviewHost(host: string, cfg: { domain: string | null; slots: readonly number[]; originHost: string }): { kind: 'label'; label: string } | { kind: 'slot'; slot: number } | { kind: 'previewOther' } | null`. `null` means not a preview host at all. `previewOther` means under the preview domain or on a slot port, but malformed.
  - `parseSlotRange(raw: string): number[] | null`: `"9100-9109"` gives 10 ports; more than 20, reversed, or outside 1024–65535 gives `null`.
  - `isPublicBlockedPath(rawPath: string): boolean`: decode repeatedly until stable (max 3 passes; a decode error counts as blocked).
    - Blocked when the decoded path contains a `..` segment or a backslash, or starts with `/@fs/`, `/@id/__x00__`, `/__open-in-editor`, `/__inspect`.
    - Also blocked: `/node_modules/.vite/` combined with any `..`.
  - `publicExpiry(now: number, ttl: PublicTtl, processUntil: number): number`: `min(now + ttl ms, processUntil)`; `process` gives `processUntil`.

- [ ] **Step 1: Write failing tests**

```ts
// cfgD = { domain: 'preview.ex.com', slots: [], originHost: 'zumi.ex.com' }; cfgP = { domain: null, slots: [9100, 9101], originHost: 'zumi.ex.com' }
expect(parsePreviewHost('abcdefghijklmnopqrstuvwxyz.preview.ex.com', cfgD)).toEqual({ kind: 'label', label: 'abcdefghijklmnopqrstuvwxyz' })
expect(parsePreviewHost('ABCDEFGHIJKLMNOPQRSTUVWXYZ.Preview.EX.com', cfgD)).toEqual({ kind: 'label', label: 'abcdefghijklmnopqrstuvwxyz' })
expect(parsePreviewHost('Bad_Label.preview.ex.com', cfgD)).toEqual({ kind: 'previewOther' })
expect(parsePreviewHost('zumi.ex.com', cfgD)).toBeNull()                 // the ZumiBot host itself
expect(parsePreviewHost('zumi.ex.com:9101', cfgP)).toEqual({ kind: 'slot', slot: 9101 })
expect(parsePreviewHost('zumi.ex.com:9199', cfgP)).toEqual({ kind: 'previewOther' })
expect(parsePreviewHost('a.b.preview.ex.com', cfgD)).toEqual({ kind: 'previewOther' })
expect(parseSlotRange('9100-9109')).toHaveLength(10)
expect(parseSlotRange('9100-9200')).toBeNull()
for (const p of ['/@fs/etc/passwd', '/%40fs/etc/passwd', '/a/..%2f..%2fetc', '/%252e%252e/x', '/__open-in-editor?file=x', '/a\\..\\b', '/%E0%A4%A'])
  expect(isPublicBlockedPath(p)).toBe(true)
for (const p of ['/', '/src/main.tsx', '/@vite/client', '/node_modules/.vite/deps/react.js'])
  expect(isPublicBlockedPath(p)).toBe(false)
expect(publicExpiry(0, '4h', 3600_000)).toBe(3600_000)
expect(publicExpiry(0, '1h', 10 * 3600_000)).toBe(3600_000)
expect(publicExpiry(5, 'process', 99)).toBe(99)
```

- [ ] **Step 2:** Run `npx vitest run zumi-bot-server/shared/tests/preview.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement `preview.ts` per Interfaces.
- [ ] **Step 4:** Run the same command. Expected: PASS. Then run `npm run typecheck`.
- [ ] **Step 5:** Stage (`git add`), no commit.

---

### Task 2: Config

**Files:**
- Modify: `zumi-bot-server/backend/src/config.ts`
- Test: the existing config test file in `backend/tests/` (find it with `grep -l parseOrigin backend/tests -r`)

**Interfaces:**
- Consumes: `parseSlotRange` (Task 1)
- Produces: `Config.preview: { mode: PreviewMode; domain: string | null; slots: number[] }`
  - Local mode → `direct`.
  - VPS + `ZUMIBOT_PREVIEW_DOMAIN` → `subdomain`. If `ZUMIBOT_PREVIEW_PORTS` is also set, log `ZUMIBOT_PREVIEW_PORTS ignored: ZUMIBOT_PREVIEW_DOMAIN is set`.
  - VPS + `ZUMIBOT_PREVIEW_PORTS` only → `port`.
  - Neither → `off`.

- [ ] **Step 1: Failing tests:**
  - Domain `preview.ex.com` gives subdomain mode with lowercase domain.
  - Domain with a scheme, path, `*`, or equal to the origin host throws an error naming `ZUMIBOT_PREVIEW_DOMAIN` and not containing the value.
  - Ports `9100-9109` give port mode with 10 slots. A bad range throws naming `ZUMIBOT_PREVIEW_PORTS`. A range containing the origin's own port throws.
  - Local mode gives `direct` even with the env set.
- [ ] **Step 2:** Run the config test. Expected: FAIL.
- [ ] **Step 3:** Implement with the same `fail(var, msg)` helper as `parseOrigin`.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5:** Stage.

---

### Task 3: Port scan

**Files:**
- Create: `zumi-bot-server/backend/src/core/previews/portScan.ts`
- Test: `zumi-bot-server/backend/tests/core/previews/portScan.test.ts`

**Interfaces:**
- Produces:
  - `interface FoundPort { port: number; address: '127.0.0.1' | '::1' }`
  - `groupPids(pgid: number): Promise<number[]>`
    - Linux: scan `/proc/*/stat`, field 5 equals pgid.
    - macOS: `ps -g <pgid> -o pid=`.
    - Windows: `[]`. Windows only runs Local/direct mode; the scan uses the ready-line port there (see `scanPorts`).
  - `listeningPorts(pids: number[]): Promise<FoundPort[]>`
    - Linux: `/proc/net/tcp` and `tcp6` with state `0A`, inode matched to `/proc/<pid>/fd/*` symlinks `socket:[inode]`.
    - macOS: `lsof -nP -iTCP -sTCP:LISTEN -a -p <pids>`.
    - Keep only loopback and wildcard binds. Wildcard maps to `127.0.0.1`, `::` maps to `::1`, IPv4-mapped is treated as v4.
  - `probeHttp(p: FoundPort, timeoutMs: number): Promise<'http' | 'inspector' | 'no'>`
    - Raw `net` connect, then `HEAD / HTTP/1.1\r\nHost: localhost:<port>\r\n\r\n`. Any `HTTP/1.` status line means http.
    - Then `GET /json/version`: a body containing `"Browser"` or `"V8-Version"` means `inspector`.
    - Ports in `INSPECTOR_PORTS` are `inspector` without probing.
  - `scanPorts(pgid: number, exclude: ReadonlySet<number>): Promise<FoundPort[]>`: `groupPids`, then `listeningPorts`, then drop excluded ports, then probe. Returns HTTP ports only, sorted by first seen (caller keeps order), max 3.

- [ ] **Step 1: Failing tests.** Spawn real children with `detached: true` so each has its own pgid:
  - `node -e "require('http').createServer((q,s)=>s.end('ok')).listen(0,'127.0.0.1',()=>console.log(server.address().port))"`: found, `address: '127.0.0.1'`.
  - Same bound to `'::1'` (skip if `::1` is unavailable): found, `address: '::1'`.
  - A raw `net` server that never speaks HTTP: not found.
  - A child of the child (spawned without detaching, so it stays in the group): found.
  - A port in `exclude`: not found.
  - A server in another detached process (a different group): not found.
- [ ] **Step 2:** Run `npx vitest run zumi-bot-server/backend/tests/core/previews/portScan.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement per Interfaces. Test the `/proc/net/tcp` hex parsing in its own small unit test with a fixture line.
- [ ] **Step 4:** Run it. Expected: PASS on Linux.
- [ ] **Step 5:** Stage.

---

### Task 4: PreviewService

**Files:**
- Create: `zumi-bot-server/backend/src/core/previews/previewService.ts`
- Test: `zumi-bot-server/backend/tests/core/previews/previewService.test.ts`

**Interfaces:**
- Consumes: Task 1 types and constants; `scanPorts` (injected); `ProcessInfo` and the process service's `changed` event; `hashPassword` and `verifyPassword` (`auth/password.ts`).
- Produces `class PreviewService`, constructed with deps `{ mode, domain, slots, origin, scan: typeof scanPorts, pgidOf(processId): number | null, untilOf(processId): number | null, ownPort: number, sessionValid(sessionKey: string): Promise<boolean>, push(chatId: string): void, audit(rec: { kind: 'preview-public' | 'preview-revoke' | 'preview-lockout'; chatId: string; previewId: string }): void, now(): number, random(bytes: number): Buffer, setTimer, clearTimer }`. Methods:
  - `processChanged(p: ProcessInfo): void`
    - Running and not tracked → start the scan schedule.
    - Running with a new pid (Restart) → rescan and keep labels and links.
    - Ended → drop its previews, public links, codes and cookie entries, then `push`.
  - `list(chatId: string): PreviewView[]`
  - `byHost(h: ReturnType<typeof parsePreviewHost>): { preview: Preview; link: PublicLink | null } | null`
  - `target(previewId: string): FoundPort | null`
  - `enterCode(previewId: string, chatOk: boolean): string`: 32-byte base64url code, single use, 60 s.
  - `redeemCode(previewId: string, code: string, sessionKey: string): string | null`: returns a cookie value (random 32 bytes), stored with `{previewId, linkId: null, sessionKey, expiresAt}`.
  - `makePublic(previewId: string, ttl: PublicTtl, password: string | null): Promise<{ url: string }>`
    - Throws for a non-main preview, more than 5 live links, or no slot free.
    - URL: `https://<pubLabel>.<domain>/__zumi/open/<token>`. Port mode: `https://<originHost>:<slot>/__zumi/open/<token>`.
    - Stores `sha256(token)` and the password hash, never the token.
  - `openPublic(host: …, token: string, password: string | null): Promise<'ok' | 'password' | 'bad'>`. On `'ok'`, the caller gets a cookie from `cookieForLink`.
  - `cookieForLink(linkId: string): string`
  - `checkCookie(host: …, value: string): Promise<boolean>`
    - Checks expiry, the host match, and that the link is not revoked or expired.
    - For private cookies, also `sessionValid(sessionKey)`.
  - `revoke(previewId: string, linkId: string): void`
  - `sessionEnded(key: string | 'all'): void`: drops matching private cookie entries.
  - `tlsAsk(host: string): boolean`: true only for a live private or public label.
  - `shutdown(): void`: clears timers.
- Slots:
  - Each private preview and each public link takes one.
  - Allocation picks the free slot used least recently, with never-used slots first.
  - A slot that was used before gets a `needsClearSiteData` flag, consumed on its first response.
  - When none is free, the preview still exists with `url: null` and the state shows `previewSlotsFullText`.
- Labels: 26 chars from `random(17)`, base32 lowercase, re-rolled on collision.

- [ ] **Step 1: Failing tests** (fake scan, clock and timers):
  - **Scan schedule:** the running process is scanned every 1 s until 60 s, then every 10 s, and the scan stops when the process exits.
  - **Detection:** the first port found is `main`; a 4th port is ignored; `ownPort` is passed in `exclude`, along with every port another preview holds.
  - **Restart:** the scan returns a new port, so `target()` changes, `label` stays the same, and the public link keeps its `expiresAt`.
  - **Process exit:** `byHost` returns `null`, `checkCookie` returns false, `tlsAsk` returns false, and `push` was called.
  - **Enter code:** redeeming it twice gives the second call `null`; redeeming at 60 001 ms gives `null`.
  - **Session check:** `checkCookie` returns false once `sessionValid` returns false; `sessionEnded('all')` drops private entries.
  - **makePublic:**
    - On a non-main preview: throws.
    - The 6th live link: throws.
    - `ttl: '4h'` with the process ending in 1 h: `expiresAt = now + 1h`.
  - **openPublic:**
    - Wrong token: `'bad'`.
    - Correct token with a password set and none given: `'password'`.
    - Right password: `'ok'`.
    - After `revoke`: `'bad'`.
    - After expiry: `'bad'`.
  - **Port mode:**
    - With 2 slots, a preview plus a public link fill them; the next preview has `url: null`.
    - A freed slot that is reused sets `needsClearSiteData`.
  - **No secrets in `list()`:** the JSON of `list()` contains no token, code or hash.
- [ ] **Step 2:** Run the test. Expected: FAIL.
- [ ] **Step 3:** Implement per Interfaces.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5:** Stage.

---

### Task 5: The proxy route

**Files:**
- Create: `zumi-bot-server/backend/src/http/preview.ts`
- Test: `zumi-bot-server/backend/tests/http/preview.test.ts`

**Interfaces:**
- Consumes: `PreviewService` (Task 4), `parsePreviewHost` and `isPublicBlockedPath` (Task 1), `createLimiter` and `clientIp` (`auth/`).
- Produces:
  - `servePreview(req, res, ctx: PreviewHttp): Promise<void>`
  - `upgradePreview(req, socket, head, ctx: PreviewHttp): Promise<void>`
  - `serveTlsAsk(req, res, previews): void`
  - `PreviewHttp = { previews: PreviewService; host: Exclude<ReturnType<typeof parsePreviewHost>, null>; secure: boolean; limiter: Limiter; sessionKeyOf(req): string }`
- Routes on a preview host:
  - `GET /__zumi/enter?code=` → redeem, set the cookie, 303 to `/`.
  - `GET /__zumi/open/<token>` → `openPublic`.
    - `'password'` → 200 with a minimal password form page (inline, no external assets) that POSTs to `/__zumi/open/<token>`.
    - `'bad'` → 404 `PREVIEW_ENDED_TEXT`, counted by the limiter.
  - Anything without a valid cookie → 404 `PREVIEW_ENDED_TEXT`.
  - Public link with `isPublicBlockedPath` → 403 `PREVIEW_BLOCKED_TEXT`.
  - Otherwise, proxy to `target()`. Dev server unreachable → 502 `PREVIEW_DOWN_TEXT`.
- Cookie name:
  - Subdomain over https: `__Host-zumi_pv`.
  - Port mode: `zumi_pv_<slot>`.
  - Plain http: `zumi_pv`.
  - Flags: `HttpOnly; Path=/; SameSite=Lax; Max-Age=43200`, plus `Secure` when `secure`.
- Request rewrite:
  - `Host: localhost:<port>`.
  - `X-Forwarded-Host` and `X-Forwarded-Proto` set to the public values; incoming `X-Forwarded-*` removed.
  - Cookie header: remove `cb_session`, `__Host-cb_session`, `cb_local`, the guest cookie, and every `zumi_pv*` / `__Host-zumi_pv*` cookie.
  - `Authorization` removed.
  - On upgrades, an `Origin` equal to the preview origin becomes `http://localhost:<port>`.
- Response rewrite:
  - Drop `Set-Cookie` entries with a `Domain=` attribute or named `cb_*`, `__Host-cb_*` or `zumi_pv*`.
  - Add `X-Robots-Tag: noindex`.
  - A `Location` starting with `http://localhost:<port>` or `http://127.0.0.1:<port>` is rewritten to the preview origin.
  - On the first response after slot reuse: `Clear-Site-Data: "cache", "cookies", "storage"`.
- Never call `applySecurityHeaders` here: the dev app's own headers pass through.
- `serveTlsAsk`: 200 if `previews.tlsAsk(query.domain)`, else 404. Refused (403) unless `req.socket.remoteAddress` is loopback.

- [ ] **Step 1: Failing tests.** Use a real upstream `http.Server` on `::1` plus one on `127.0.0.1`, and a stub `PreviewService`:
  - **Cookieless request:** 404 with the exact body.
  - **Enter flow:** gives a cookie with the right name per mode, then 303.
  - **Proxied request headers:**
    - The upstream sees `Host: localhost:<port>`.
    - It sees no `cb_session` and no `zumi_pv` cookie, and no `Authorization`.
    - It sees `X-Forwarded-Host` set to the preview host.
  - **Upstream `Set-Cookie`:**
    - `a=1; Domain=ex.com` and `cb_session=x` are dropped.
    - `b=2` passes.
  - **Location rewrite:** an upstream `Location: http://localhost:<port>/x` is rewritten.
  - **Public block list:** a public request to `/@fs/etc/passwd` gets 403, and the upstream never sees it.
  - **Bad public tokens:** 404, counted; past the limit the IP gets 429.
  - **Upstream down:** 502 with the exact body.
  - **WS upgrade echo on the `::1` upstream:**
    - The upstream asserts `Origin === 'http://localhost:<port>'`.
    - The echo works.
    - An upgrade without a cookie is refused (socket destroyed after a 404).
  - **`tls-ask`:** a live label gives 200; unknown gives 404; a non-loopback socket (stubbed remoteAddress) gives 403.
- [ ] **Step 2:** Run `npx vitest run zumi-bot-server/backend/tests/http/preview.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement with `http.request` and raw `net.connect` piping for upgrades. Strip hop-by-hop headers both ways.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5:** Stage.

---

### Task 6: Server dispatch, gated `/preview/<id>`, origin check

**Files:**
- Modify: `zumi-bot-server/backend/src/http/server.ts` (`AppServerOptions`, `route`, `upgrade`)
- Modify: `zumi-bot-server/backend/src/auth/routes.ts` (post-sign-in return path)
- Test: `zumi-bot-server/backend/tests/http/previewDispatch.test.ts`, plus an addition to `backend/tests/auth/guard.test.ts`

**Interfaces:**
- Consumes: Task 5 functions, `parsePreviewHost`.
- Produces:
  - `AppServerOptions.previews?: { cfg: { domain: string | null; slots: number[]; originHost: string }; service: PreviewService; secure: boolean }`
  - `/preview/<id>`: gated. It mints `enterCode`, then 303s to the preview origin's `/__zumi/enter?code=`.
  - `/__zumi/tls-ask` is served before the gate.
- `route()`:
  - The first statement (before `applySecurityHeaders`) parses `Host`:
    - A label or slot → `servePreview`.
    - `previewOther` → 404 `PREVIEW_ENDED_TEXT`.
    - `null` → continue to the normal routes.
  - Only when `o.previews` is set.
- `upgrade()`: the same dispatch to `upgradePreview` before the `/ws` checks.
- Post-sign-in redirect: add `/preview/<pv_ id>` (`/^\/preview\/pv_[0-9a-f]{10}$/`) to the allowed return paths.

- [ ] **Step 1: Failing tests** against `createAppServer` with a stub service:
  - A label host never reaches the gate (the gate spy is not called).
  - `/preview/pv_0123456789` without a session goes to the sign-in page, keeping the return path. With a session it gives a 303 to `https://<label>.preview.ex.com/__zumi/enter?code=…`.
  - Unknown `x.preview.ex.com` gives 404 with the exact body.
  - The ZumiBot host behaves as before (an existing route still answers).
  - In `guard.test.ts`, `originOk` returns false for a POST and for an upgrade with `Origin: https://<label>.preview.ex.com` and `https://zumi.ex.com:9101`.
- [ ] **Step 2:** Run both tests. Expected: FAIL. (The guard tests may already pass. Keep them as a pin.)
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run them, plus `npx vitest run --project backend tests/http`. Expected: PASS.
- [ ] **Step 5:** Stage.

---

### Task 7: Session cookie rename and session-end hook

**Files:**
- Modify: `zumi-bot-server/backend/src/auth/guard.ts` (`SESSION_COOKIE`, `token()`), `auth/routes.ts` (`COOKIE_NAME`, `cookie()`), `http/guest.ts` (guest cookie)
- Test: `backend/tests/auth/guard.test.ts`, the guest tests

**Interfaces:**
- Produces:
  - `sessionCookieName(secure: boolean): string`. Secure gives `__Host-cb_session`, otherwise `cb_session`. The guest cookie works the same way.
  - `token()` reads every cookie of that name (add `parseCookieAll(header, name): string[]` next to `parseCookies`) and uses the first one that validates.
  - Sign-in sets the new name. When the origin is https it also expires the old `cb_session` (`Max-Age=0`), so there is never a stale duplicate.
- The gate's `sessionEnded` is wired to `PreviewService.sessionEnded` (done in Task 8).

- [ ] **Step 1: Failing tests:**
  - An https config authorizes `__Host-cb_session=<valid>` and rejects `cb_session=<valid>`. This logs everyone out once, as intended; the release note says so.
  - An http config is unchanged (the existing tests keep passing).
  - The header `__Host-cb_session=bogus; __Host-cb_session=<valid>` authorizes.
  - The sign-in response on https sets `__Host-cb_session=…; …Secure…` and `cb_session=; Max-Age=0`.
- [ ] **Step 2:** Run `npx vitest run zumi-bot-server/backend/tests/auth`. Expected: FAIL.
- [ ] **Step 3:** Implement. Grep `cb_session` across the backend, frontend, desktop and e2e, and update each reader. The desktop is Local mode (`cb_local`) and should not change; confirm that.
- [ ] **Step 4:** Run `npx vitest run --project backend`. Expected: PASS.
- [ ] **Step 5:** Stage.

---

### Task 8: Wiring, RPC, agent result, audit

**Files:**
- Create: `zumi-bot-server/backend/src/wiring/previews.ts`, `backend/src/rpc/handlers/previewsHandlers.ts`
- Modify:
  - `backend/src/app.ts` (one `wirePreviews` call after `wireProcesses`; pass `previews` into `createAppServer`; `sessionEnded`)
  - `wiring/processes.ts` (forward each `changed` process to `previews.processChanged`; expose `pgidOf`/`untilOf`)
  - `core/processes/processService.ts` (a read-only `info(id)` returning pid and until, if none exists)
  - `core/processes/processTools.ts`: `start` and `wait` results gain a line `Preview: <url>` when `PreviewService.list` has a live main preview for that process.
  - `core/processes/processPrompt.ts`: append exactly `When a process serves a web app, its preview link is in wait's result; give it to the user.`
  - `rpc/embedGuard.ts`: every `previews:*` method in the no-chat/refused set for guests and embeds.
  - `shared/src/types.ts` (`ZumiBotApi`), `frontend/src/net/api.ts`
- Test:
  - `backend/tests/rpc/previewsHandlers.test.ts`
  - The existing `processPrompt` test (update the fixed string)
  - The `processTools` test (Preview line)

**Interfaces:**
- Consumes: Tasks 2–7.
- Produces (RPC):
  - `previews:list {chatId}` → `{ mode: PreviewMode; slotsInUse: number; slotsFree: boolean; previews: PreviewView[] }` (server-wide held private/public slots; outside port mode: 0, true)
  - `previews:enter {id}` → `{ url: string }`
  - `previews:makePublic {id, ttl, password?: string, ack: true}` → `{ url: string }`. Refused without `ack === true`. Password length 0 means none; otherwise it must pass `passwordProblem`.
  - `previews:revoke {id, linkId}` → `void`
  - `previews:qr {id}` → `{ svg: string }`. A QR of the private copy link, via backend `qrcode` `toString(url, {type:'svg'})`.
  - Event `previews:changed {chatId}`.
- Audit kinds `preview-public`, `preview-revoke`, `preview-lockout`. Records carry ids only.

- [ ] **Step 1: Failing tests:**
  - Handler arg checks (bad ttl, missing ack).
  - A guest or embed context is refused.
  - `makePublic` writes an audit record with no token or password in its JSON.
  - The `wait` result contains `Preview: https://…/preview/pv_…` once the stub service has a preview.
  - The prompt test matches the new sentence.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Add a short pointer in `wiring.md` for the new area.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Stage.

---

### Task 9: Frontend

**Files:**
- Create: `zumi-bot-server/frontend/src/state/preview.ts`, `frontend/src/net/usePreviews.ts`, `frontend/src/components/PreviewChip.tsx`, `frontend/src/components/MakePublicDialog.tsx`
- Modify: `frontend/src/components/ProcessesPanel.tsx` (render `PreviewChip` per process)
- Test: `frontend/tests/state/preview.test.ts`

**Interfaces:**
- Consumes: Task 8 API, Task 1 types and copy.
- Produces:
  - `chipView(p: PreviewView | undefined, mode: PreviewMode, port: number | null): { label: string; action: 'open' | 'setup' | 'none'; note: string | null }`
    - `:5173` label in every mode.
    - `off` → action `setup` with `PREVIEW_SETUP_TEXT`.
    - `url === null` in port mode → note `previewSlotsFullText(n)`.
  - `publicDialogView(input: { ttl: PublicTtl | null; ack: boolean; password: string }): { canSubmit: boolean; error: string | null }`
  - `linkRows(p: PreviewView, now: number): { id: string; expiresText: string; canRevoke: boolean }[]`
- Open: `api.previews.enter(id)`, then `window.open(url, '_blank', 'noopener')`. Open the window synchronously on click and set its location after the promise, so mobile popup blockers allow it.
- Direct mode: a plain link to `http://127.0.0.1:<port>`.
- Menu: Copy link · Show QR (an `<img>` from an `svg` data URL) · Make public… (main preview only) · public links list with Copy (only right after creation, since the server never returns the token again; say so in the row) and Revoke.

- [ ] **Step 1: Failing tests** for the three pure functions, with the exact copy strings.
- [ ] **Step 2:** Run `npx vitest run zumi-bot-server/frontend/tests/state/preview.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement the state module, then the components (keep logic out of them).
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Then `npm run build:server`; expected success.
- [ ] **Step 5:** Stage.

---

### Task 10: Deploy configs

**Files:**
- Modify: `zumi-bot-server/deploy/Caddyfile`, `zumi-bot-server/deploy/nginx-zumibot.conf`, `docker/Caddyfile`, the Docker `.env.example` (add commented `ZUMIBOT_PREVIEW_DOMAIN`), `docs/architecture/install.md`
- Do not touch: `docker/Caddyfile.local` (follow-up).

**Interfaces:**
- Caddy:
  - A global option block `on_demand_tls { ask http://127.0.0.1:4317/__zumi/tls-ask }`.
  - A site `*.{$ZUMIBOT_PREVIEW_DOMAIN}` with `tls { on_demand }`, the same `request_body` and `reverse_proxy 127.0.0.1:4317 { header_up X-Forwarded-For {remote_host} }`.
  - Docker: enabled only when the env var is set (use a Caddy env placeholder plus an import, or a commented block with exact instructions; pick whichever keeps the signed-bundle compose shape unchanged).
- Port mode: a commented `:9100-9109` site block with `tls` using the main certificate's host.
- nginx: a commented `server` block for `*.preview.example.com` with the certbot DNS-plugin command.
- `install.md`:
  - Wildcard DNS record.
  - The Let's Encrypt ~50 certs/week note.
  - The cookie sign-out-once note.
  - Port mode firewall note.

- [ ] **Step 1:** Run `docker run --rm -v $PWD/docker/Caddyfile:/etc/caddy/Caddyfile caddy:2.11-alpine caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile` with and without the env set. Expected: `Valid configuration`. If Docker is unavailable, say so and run `caddy validate` if installed; otherwise mark it unverified in the report.
- [ ] **Step 2:** Run `node zumi-bot-server/deploy/docker-bundle.mjs --help` (or its own test) to confirm the compose shape is accepted. Expected: no "unknown compose shape" refusal.
- [ ] **Step 3:** Stage. **Do not touch DNS, the VPS or the Mac server.**

---

### Task 11: E2E

**Files:**
- Create: `zumi-bot-server/e2e/preview.e2e.mjs`
- Modify: root `package.json` (`"e2e:preview": "npm run build:server && node zumi-bot-server/e2e/preview.e2e.mjs"`), and add it to `npm run e2e` if that script lists suites. Update `docs/architecture/e2e.md`.

**Interfaces:**
- Model it on `processes.e2e.mjs` (built server, headless Chrome, `fake-process-claude.mjs`). Server env: `ZUMIBOT_PREVIEW_PORTS=<two free ports>`, VPS mode over http as the existing harness does.
- A stand-in listener on each slot port pipes TCP to the server's port, as Caddy would.
- Scenario:
  1. The fake agent starts `python3 -m http.server 0 --bind 127.0.0.1` behind its card.
  2. The chip shows `:<port>`.
  3. Open: the new tab shows the directory listing through `http://127.0.0.1:<slot>`.
  4. Make public with password `pw-test-123` and TTL `1h`.
  5. A fresh browser context opens the link and sees the password form; the wrong password fails; the right one shows the listing.
  6. Revoke: the same context gets `This preview has ended.`
  7. Stop the process: the private tab gets the 404 body.

- [ ] **Step 1:** Write the suite.
- [ ] **Step 2:** Run `npm run e2e:preview`. Expected: every step logs ok and exit code 0. Kill any Chrome it leaves (user rule).
- [ ] **Step 3:** Stage.

---

### Task 12: Docs and changelog

**Files:**
- Create: `docs/architecture/live-preview.md`, and a user docs page `zumi-bot-docs/src/content/docs/projects/live-preview.mdx` (check the sidebar config for where process pages live and place it beside them).
- Modify:
  - `CLAUDE.md` "Docs by area": add `- [Live preview links](docs/architecture/live-preview.md): core/previews/, shared/src/preview.ts, http/preview.ts, Preview*.tsx, MakePublicDialog.tsx`. Keep the file under 16 KB; check with `wc -c CLAUDE.md`.
  - `docs/architecture/processes.md` (preview scan and the `wait` line)
  - `auth.md` (cookie rename, duplicates)
  - `data.md` (previews store nothing on disk)
  - `deploy-and-sync.md` (pointer to install.md)
  - `CHANGELOG.md` draft section: the feature, plus "everyone signs in again once on https servers".

- [ ] **Step 1:** Write the docs. `live-preview.md` covers: modes, scan, the record, request flow, proxy rewrites, cookie names, limits, accepted port-mode risk, the `setsid` limitation, and the Tailscale follow-up.
- [ ] **Step 2:** Run `npm run build` in `zumi-bot-docs` (or its documented check). Expected: success.
- [ ] **Step 3:** Run `npm test`, `npm run typecheck` and `npm run lint` at the root. Expected: all pass. Paste the summary lines into the report.
- [ ] **Step 4:** Stage. Report done; the user commits.

---

### After all tasks

- A whole-branch review against the spec (fresh reviewer).
- A manual check on a real Vite app with HMR over a subdomain, on the Mac server or a test VPS. **Ask the user first.**
