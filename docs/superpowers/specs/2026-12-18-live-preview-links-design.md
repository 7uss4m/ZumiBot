# Live preview links

**Status:** design, awaiting approval. Branch `claude/live-preview-links` (worktree `.claude/worktrees/live-preview-links`).

## Intent

When an agent starts a dev server through [Background processes](../../architecture/processes.md), ZumiBot notices the port, proxies it, and gives the user a link. The user opens the running app from a phone, or sends the link to someone. Think Vercel preview links, for agent work on the user's own VPS.

## Decisions made with the user

- **Who opens a link: both.** By default a link needs the user's ZumiBot login. Making it public (no login) is a separate, deliberate step.
- **Routing: a subdomain per preview** (`<label>.<previewDomain>`). Fallback for installs without a wildcard domain: **a port per preview** (`<host>:<slot>`).
- Built in its own worktree.
- **Certificates: Caddy on-demand TLS** (one certificate per preview label, issued on first open, gated by an `ask` endpoint) instead of a wildcard certificate. Works with stock Caddy and the Docker domain profile's pinned image. nginx gets wildcard DNS-01 instructions instead.
- **Scope of this branch:** VPS source install (Caddy and nginx) and the Docker `domain` profile, in subdomain mode. Port mode is built in the server and tested, but **Tailscale / Docker `local` profile port mode** (`Caddyfile.local`, compose publishes, `tailscale serve` per slot) is a **follow-up**.

## Goals

- Detect a dev server started by a chat's process and show a preview link on that process's row within a few seconds of the server listening.
- Private link: works for anyone signed in to this ZumiBot, on any device. Opening it from the ZumiBot UI or from a copied link needs no extra login.
- Public link: an opt-in, expiring, revocable link with an optional password. Created from a dialog that says plainly what it exposes.
- Any common dev server works untouched, including HMR websockets and absolute asset paths (Vite, Next, CRA, Astro, plain `python -m http.server`).
- The agent learns the preview URL, so it can tell the user in its reply.

## Non-goals

- Production hosting, custom domains per preview, or builds. A preview lives only while its process runs.
- Previews that survive a server restart. Processes become `lost` at restart (processes.md, Lifecycle), so their previews end too.
- Public links in Local mode (Electron), which has no proxy or public origin.
- Tunnels through third parties (ngrok, cloudflared).
- Proxying a port that the chat's own process tree does not own.

## Anti-goals (a failure even if it works)

- **A preview that can act as the user in ZumiBot.** Agent-written code running in the browser must never reach ZumiBot's API with the user's session. This is why previews never share ZumiBot's origin.
- **A public link that serves the VPS's files.** Dev servers have file-reading routes (Vite's `/@fs/` has had CVEs that let anyone read outside the project). A public link must not turn that into a way to read the server's disk.
- **A way to reach any port on the machine.** The proxy target is only ever a port detected as owned by the preview's process tree, never one taken from the request.
- A preview that leaks ZumiBot's cookies or auth headers to the dev server.

## Constraints from the codebase

- Docker `domain` profile runs stock `caddy:2.11-alpine` pinned by digest with HTTP-01 certificates; `docker-bundle.mjs` refuses unknown compose shapes. On-demand TLS needs no image change.
- `processTree.ts` tracks a process group (`pgid`), not a pid tree. Detection lists the group's pids from `/proc` (or `ps -g` on macOS). A child that calls `setsid` leaves the group and its port is not found; documented limitation.
- The gate's post-sign-in redirect (`http/server.ts`) only returns to chat paths or `/?shared=`; it must also accept `/preview/<id>`.
- The server binds `127.0.0.1` only (`app.ts#startServer`). Caddy or nginx is the only public listener (`deploy/Caddyfile`, `nginx-zumibot.conf`; Docker: Caddy shares the server's network namespace, `install.md`).
- The session cookie is host-only (`auth/routes.ts`, no `Domain`), `SameSite=Lax`.
- `*.preview.example.com` and every port on the same host are **same-site** with the ZumiBot origin. Cross-origin requests from a preview still carry the ZumiBot cookie. ZumiBot's `originOk` check on state-changing requests and on the WebSocket upgrade (`http/server.ts`) is what stops them. The design relies on it, and the builder must test that a preview origin is refused.
- Same-site also means **cookie tossing**: a page on `x.preview.example.com` can set a cookie with `Domain=example.com` (or the ZumiBot host's parent) that ZumiBot then receives. Cookies ignore ports, so in port mode the preview can also set host cookies that ZumiBot reads.
- `ProcessInfo` (processes.md) has no port today.
- A process lives at most 720 minutes (`timeoutMinutes` 1–720).
- Server-wide process cap is 20, so at most 20 previews.
- Secrets never go into logs, URLs or error messages (CLAUDE.md). Tokens in URLs are allowed only as the link itself, as in Mini-App share.

## Approaches considered

| | How | Trade-off | Verdict |
|---|---|---|---|
| **A. Subdomain per preview** | Wildcard DNS `*.<previewDomain>` plus wildcard certificate. Caddy sends those hosts to the server, which dispatches by `Host`. | Separate origin; works with any dev server. Needs one-time DNS and a DNS-01 certificate. | **Picked** |
| **B. Port per preview** | Caddy listens on a small TLS port range (e.g. 9100–9109) and forwards to the server. The server maps the port to a preview slot. | Separate origin, no DNS change. Needs firewall ports; odd ports blocked on some networks; capped slots; ugly links. | **Picked as fallback** |
| C. Path on the main origin, `/preview/<id>/` | No setup. | Shares ZumiBot's origin, so the app can call ZumiBot's API as the user. Breaks dev servers that use absolute paths. | Rejected |
| D. Third-party tunnel | ngrok or cloudflared. | Adds an outside service, account and data path. | Rejected |

## Design

### Modes

Chosen at start from config. `config.ts` gets new optional vars, all validated like `ZUMIBOT_ORIGIN` (error names the var, never its value):

- `ZUMIBOT_PREVIEW_DOMAIN`, e.g. `preview.example.com` → **subdomain mode**. Preview host = `<label>.preview.example.com`.
- else `ZUMIBOT_PREVIEW_PORTS`, e.g. `9100-9109` (at most 20) → **port mode**. Preview host = `<ZUMIBOT_ORIGIN host>:<slot>`.
- else, in VPS mode → **off**. The row shows the detected port with a note: "Set up preview links" linking to the user docs.
- Local mode → **direct**. The row links straight to `http://127.0.0.1:<port>`. No proxy and no public option.

Setting both domain and ports uses subdomain mode, and the server logs that it ignores the ports.

### Port detection

A port becomes a preview when **both** are true:

1. A socket in LISTEN state belongs to a pid in the process's tree. Linux: `/proc/net/tcp{,6}` inodes matched against `/proc/<pid>/fd`. macOS: `lsof -nP -iTCP -sTCP:LISTEN -a -p <pids>`. Windows: `netstat -ano` (Local mode only matters there).
2. It is bound to loopback or a wildcard address.

3. It answers HTTP: a `HEAD /` (1 s timeout) gets any HTTP status line back. Known debug ports are skipped even if they answer (Node inspector 9229–9230 and any port whose `/json/version` reports a DevTools/inspector). This stops a preview on an inspector, whose `Host` check the proxy's rewrite would defeat.

The target address is whichever loopback the socket bound: `127.0.0.1`, or `::1` (Node 17+ `localhost` often binds IPv6 only). A wildcard bind uses `127.0.0.1`. The rule in the anti-goals is about the port, never taken from the request; the address comes from the scan too.

Scan when a process starts: every 1 s for the first 60 s, then every 10 s while the process runs. Stop at exit. Ready-line URLs in the output (`http://localhost:5173`) only trigger an early scan. They never name a port on their own (anti-goal: any port).

Never proxy ZumiBot's own port, or a port another chat's preview holds. A process with several ports gets one preview per port, up to 3; the first one detected is the main preview.

### Preview record (memory only)

```ts
interface Preview {
  id: string            // 'pv_' + 10 hex
  processId: string; chatId: string
  port: number          // target port; address = the loopback it bound
  address: '127.0.0.1' | '::1'
  main: boolean         // first HTTP port found; only the main preview can have public links
  label: string         // subdomain mode: 26 chars lowercase base32, DNS-safe. Not a secret (certificate logs publish it).
  slot: number | null   // port mode: the public port
  state: 'live' | 'down' // down: process running but port no longer listening
  publicLinks: PublicLink[]
}
interface PublicLink {
  id: string; label: string | null; slot: number | null // its own host, separate from the private one
  tokenHash: string                                     // sha256 of the 43-char token in the link's path
  createdAt: number; expiresAt: number                  // fixed at creation, capped at the process's `until` then
  passwordHash: string | null                           // scrypt, like auth's
  revokedAt: number | null
}
```

`shared/src/preview.ts` holds the types, limits and pure helpers (host parsing, label checks, TTL math).

- A preview ends when its process ends; its public links end with it.
- A user **Restart** keeps the record, label and public links. The scan finds the new port and updates `port`. A Restart never extends a public link's expiry.
- Private and each public link get **separate hosts**, so revoking a public link drops a host and never touches the user's own access.

### Request flow

The server's request and upgrade handlers check `Host` first. If it names a preview host (configured domain plus a known label, or a configured slot port), the request goes to `http/preview.ts` and never reaches ZumiBot's routes or gate. Any other `Host` under the preview domain or slot range gets the 404 body `This preview has ended.`. Without preview config, `Host` routing is off entirely.

**Private access (default).**
1. ZumiBot UI "Open preview" calls RPC `previews:enter {id}` → a one-time code (32 random bytes, 60 s, single use, held in memory).
2. The browser opens `https://<label>.<domain>/__zumi/enter?code=…`. The server checks the code, sets the cookie `__Host-zumi_pv` (HttpOnly, Secure, SameSite=Lax, Path=/, 12 h), and redirects to `/`. The cookie's server-side entry holds the preview id **and the ZumiBot session id that minted it**; each request checks that session is still valid, so signing out or "log out everywhere" ends preview access on that device at once.
3. **Copy link** gives `<ZUMIBOT_ORIGIN>/preview/<id>`: a ZumiBot-origin route behind the normal auth gate that mints a code and redirects to step 2. Whoever opens it signs in to ZumiBot first, which covers sending it to a teammate who has a login. The gate's post-sign-in redirect learns `/preview/<id>`.

Port mode: the cookie name includes the slot (`zumi_pv_9101`, no `__Host-`, since cookies ignore ports) so slots never read each other's cookie. Over plain http (tests, Local) the `__Host-` prefix is dropped, as `Secure` is not set there.

**Public access.** The dialog makes a public link with its own host (a new label, or a free slot in port mode) **and a token**: the link is `https://<pubLabel>.<domain>/__zumi/open/<token>` (32 random bytes, base64url, as Mini-App share). Opening it checks the token (and password), sets the link's cookie and redirects to `/`. The host without a valid cookie answers the 404 body `This preview has ended.`, so neither the label (public in certificate logs and DNS) nor a scanned port gives access. Only the **main** preview can have public links. TTL is `1h | 4h | process` (`PREVIEW_PUBLIC_TTLS`; `process` = until the process ends), fixed at creation and capped at the process's `until` at that moment. The password is optional. The dialog shows the warning, the target (`127.0.0.1:<port>` and the process command), and a tick box "I understand anyone with this link can use the running app." With a password, the host serves a small password page first. On success it sets a cookie like the private one. A per-IP limiter counts wrong passwords and unknown labels (Mini-App share's limiter pattern).

### The proxy (`http/preview.ts`)

- Target is always `127.0.0.1:<preview.port>`.
- HTTP and WebSocket upgrade are both proxied. Upgrades check the preview cookie like any request.
- **Request headers:**
  - `Host` is rewritten to `localhost:<port>`. This passes Vite's `allowedHosts`, Next's host checks and similar.
  - `X-Forwarded-Host` and `X-Forwarded-Proto` are set to the public values.
  - `Origin` on upgrades is rewritten to `http://localhost:<port>` when it equals the preview host.
  - Stripped: every ZumiBot cookie (session, guest, preview), `Authorization` when it is ZumiBot's, and any incoming `X-Forwarded-*`.
- **Response headers:**
  - Dropped: any `Set-Cookie` with a `Domain` attribute, and any `Set-Cookie` whose name starts with `__Host-zumi` or `zumi_`.
  - Added: `X-Robots-Tag: noindex`.
  - Redirect `Location` headers pointing at `localhost:<port>` are rewritten to the preview host.
- **Public links also block:** `/@fs/`, `/@id/__x00__`, `/__open-in-editor`, `/__inspect`, `/node_modules/.vite/` with any `..`, and paths containing `..` after decoding. Response: 403 `Not available on a public preview.`. The list lives in `shared/src/preview.ts` with tests, and the builder may extend it. Private links are not filtered: only the owner's login reaches them.
- Body cap matches the main server's (26 MiB at Caddy). Dev server down → 502 page "The dev server isn't answering. It may be restarting." with the process's state.

**Port slots.** Each private preview and each public link takes one slot. When none is free, the chip says "No preview slot free (N in use)" and Make public is disabled with the same text. A freed slot is not reused during the same server run until every other slot has been used; on reuse the first response sends `Clear-Site-Data: "cache", "cookies", "storage"` so a new app never inherits the old one's service worker or storage.

### Cookie tossing

A preview page can set cookies that ZumiBot receives (see Constraints). The plan:

1. Rename ZumiBot's session cookie (`cb_session`) to a `__Host-` prefixed name when the origin is https (unchanged name over http, so e2e on `http://127.0.0.1` keeps working). Browsers refuse a `__Host-` cookie set with `Domain`, or set from another host, so a preview cannot shadow it. Existing sessions are logged out once. The release notes say so.
2. The guest cookie (`http/guest.ts`) gets the same rename.
3. **Port mode residual risk (accepted):** cookies ignore ports, so a page on `host:9101` can set a `__Host-` cookie that ZumiBot receives. Worst case: a duplicate-named cookie confuses the session (the user is signed out), not a takeover, since the page cannot read ZumiBot's cookie. The server reads the session cookie that validates if several share a name. Documented in `live-preview.md` and the user docs as one more reason subdomain mode is preferred.
4. `docs` recommend a preview domain that is **not** under the ZumiBot host, e.g. `zumibot.example.com` + `preview-zumibot.example.com`. A sibling of the ZumiBot host's parent is still same-site, so step 1 is the real fix.

### UI

- Process row (`Process*.tsx`): a **Preview** chip with the port.
  - Click → Open (new tab).
  - Menu: Copy link · Show QR (for the phone; reuse the existing QR helper if one exists, else a tiny dependency-free encoder or a pinned lib) · Make public… · the public links list (expiry, Copy, Revoke).
- **Make public** dialog as described above. Logic lives in `state/preview.ts` (pure), per the testing notes.
- Off mode: the chip reads `:5173` with "Set up preview links".
- Direct mode: the chip opens `http://127.0.0.1:<port>`.

### Agent

- `zumibot_processes` `start` and `wait` results gain `preview: {url, port} | null`, with the private copy-link URL. `PROCESS_SYSTEM` gets one fixed sentence: "When a process serves a web app, its preview link is in `wait`'s result; give it to the user." It must stay constant across turns, as the doc requires.
- Agents cannot make links public. Only the user can, through the dialog.

### RPC and events

- `previews:list {chatId}` → `Preview[]` without codes or hashes.
- `previews:enter {id}` → `{url}` (with code).
- `previews:makePublic {id, ttl, password?, ack: true}` → `{url}`.
- `previews:revoke {id, linkId}`.
- Event `previews:changed {chatId}`.
- New area `wiring/previews.ts` (one `wire` call), handlers `rpc/handlers/previewsHandlers.ts`, `net/api.ts`. Guest and embed contexts are refused (`embedGuard.ts`).

### Audit

Making a public link, revoking it, and wrong-password lockouts go to `core/audit` with the preview id, never the token or password.

### Deploy

- **On-demand TLS.** The server answers Caddy's `ask` check at `GET /__zumi/tls-ask?domain=<host>` on the loopback listener: 200 only for a host whose label is a live preview or public link, else 404. The route is reachable only from loopback (Caddy shares the namespace) and before the gate. Labels stay the same across Restarts, so normal use stays far below Let's Encrypt's ~50 new certificates per week per registered domain; the limit is noted in the docs.
- `deploy/Caddyfile`: a commented block: global `on_demand_tls { ask http://127.0.0.1:4317/__zumi/tls-ask }`, and `*.preview.example.com { tls { on_demand } reverse_proxy 127.0.0.1:4317 { header_up X-Forwarded-For {remote_host} } }`. Also a commented `:9100-9109` block for port mode.
- Docker `domain` profile (`docker/Caddyfile`): the same on-demand block, behind an optional `ZUMIBOT_PREVIEW_DOMAIN` in `.env`; no image change. Update `docker-bundle.mjs` only if the compose shape changes (it should not). The `local` profile is untouched (follow-up).
- `nginx-zumibot.conf`: wildcard certificate via certbot DNS plugin (`--dns-<provider> -d '*.preview.example.com'`), since nginx has no on-demand TLS.
- DNS: one wildcard A/AAAA record `*.preview.example.com`. `install.md` explains it.
- `install.sh` prompts (optional) are left to the builder; skipping them is fine.
- No DNS or VPS change happens in this branch's work without asking the user.

## Limits

| | |
|---|---|
| Previews per process | 3 |
| Previews server-wide | 20 (process cap) |
| Port slots | from `ZUMIBOT_PREVIEW_PORTS`, at most 20 |
| Public links per preview | 5 live |
| Enter code | 60 s, single use |
| Preview cookie | 12 h, or until the preview ends |
| Public TTL | 1h, 4h, until the process ends; fixed at creation |
| Public token | 32 random bytes, base64url |

## Tests

- **Shared:** host parsing, label validation, public path block list (encoded and `..` cases), TTL capping.
- **Backend:**
  - Detection against a real child listening on an ephemeral port (IPv4 and `::1`): found; another chat's port, ZumiBot's port, a non-HTTP listener and an inspector port are refused.
  - Public link: label without token → 404; token → cookie; expired, revoked, process ended → 404; Restart keeps expiry.
  - Preview cookie dies when its ZumiBot session is revoked.
  - `tls-ask`: live label 200, unknown 404, non-loopback refused.
  - Proxy: HTTP plus WebSocket echo, header strip and rewrite, `Set-Cookie` filtering, the code flow (reuse, expiry), password limiter, public block list, unknown host 404.
  - `originOk` refuses a preview origin on POST and on `/ws`.
  - The renamed session cookie.
- **Frontend:** `state/preview.ts`.
- **E2E** `e2e:preview`: the built server with `ZUMIBOT_PREVIEW_PORTS` and a small stand-in listener on the slot ports forwarding to the server (standing in for Caddy), a fake agent that starts `python3 -m http.server`, the chip appears, Open works through the code flow, a public link with a password works and is revoked.
- **By hand on the Mac server or a test VPS:** a real Vite app with HMR over a subdomain. Ask the user first.

## Docs

- New `docs/architecture/live-preview.md`, plus its line in CLAUDE.md's "Docs by area".
- `processes.md` (the preview field and scan), `auth.md` (the cookie rename), `install.md` and `deploy-and-sync.md` (proxy setup), `data.md` (nothing stored on disk; say so).
- A user docs page in `zumi-bot-docs`. A CHANGELOG entry.

## Left to the builder

- Scan implementation details per OS, and whether a shared `ss`/`lsof` fallback is simpler.
- QR rendering choice.
- Exact proxy library: Node `http` plus raw socket piping is preferred over a new dependency.
- Follow-up branch: Tailscale / Docker `local` port mode.
- Whether port mode's TLS uses the main certificate (it covers the host, so yes, normally).
- Extra public block-list entries after testing real dev servers.
