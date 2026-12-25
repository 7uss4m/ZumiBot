# Live preview links

An agent's background web server gets a private preview in Processes. The user can copy its link, show a QR code, or make an expiring public link. Agents receive no preview URL, label or token. When the user asks to see, open, check or share the app, the agent calls offer_preview; it posts a stored previewOffer card with processId and previewId, and returns only “Offered to the user”. Servers used for the agent’s own work are not announced. Only the user can make a preview public. Entry points: `core/previews/`, `http/preview.ts`, `wiring/previews.ts`, `rpc/handlers/previewsHandlers.ts`, `shared/src/preview.ts`, `PreviewChip.tsx`, `MakePublicDialog.tsx` and `state/preview.ts`.

**Modes.** `config.ts` selects at startup:

| Mode | Selection | Link |
|---|---|---|
| subdomain | VPS with `ZUMIBOT_PREVIEW_DOMAIN` | `https://<label>.<domain>` |
| port | VPS with `ZUMIBOT_PREVIEW_PORTS`, no domain | ZumiBot's hostname and scheme, with a slot port |
| direct | Local mode, regardless of preview settings | Dev server's loopback HTTP address; public links through dedicated tunnels |
| off | VPS with neither setting | Detected port; public links through dedicated tunnels |

Domain wins over ports (logged). The domain must differ from ZumiBot's host. Port ranges contain at most 20 ports in 1024–65535 and cannot contain the origin's port. Prefer a separate preview parent, e.g. `zumibot.example.com` and `preview.example.com`. [Install](install.md#live-preview-links) describes wildcard DNS, Caddy on-demand TLS and nginx DNS-01 certificates. Docker ships a commented wildcard Caddy block activated with a compose override; updates require reapplying that block. Tailscale per-slot forwarding and Docker local-profile port publishing are a follow-up; `Caddyfile.local` is unchanged.

**Certificates.** Caddy asks `GET /__zumi/tls-ask?domain=<host>` on the backend loopback listener before issuing a certificate. The handler requires a loopback peer with no `X-Forwarded-For`; only a label belonging to an existing private preview or unexpired, unrevoked public link gets 200. A down target can retain its label. Unknown labels get 404.

**Discovery.** `portScan.ts` scans only the background process's process group. Linux matches `/proc/<pid>/fd` socket inodes against LISTEN entries in `/proc/net/tcp` and `tcp6`; macOS filters `ps -A -o pid=,pgid=` and runs `lsof` for those pids. Other platforms, including Windows, return no ports. Loopback and wildcard binds qualify, using their family's loopback (`127.0.0.1` or `::1`) as target. `HEAD /` must return an HTTP/1.x status line; each exchange has a one-second timeout. Ports 9229–9230 and HTTP `/json/version` replies containing `"Browser"` or `"V8-Version"` are excluded as inspectors. ZumiBot's own listener and ports held by another process's previews are excluded too.

Scanning starts immediately, then every second for 60 seconds, then every ten seconds. Output ready-line URLs do not trigger discovery or supply targets. Scans never overlap for one process. First-seen order determines the main preview; each process gets at most three. A child that calls `setsid` leaves the group, so its port is not found. This tracks groups, not every descendant regardless of its group.

**Records and lifecycle.** Everything is in memory. `Preview` holds `pv_` plus ten hex characters, process/chat ids, target port and address, `main`, a 26-character lowercase base32 label, optional slot, `live | down`, public links and a one-shot `needsClearSiteData` flag. Labels are identifiers, not secrets (certificate logs expose them). A public link has its own `pl_` id, separate label/slot, SHA-256 token hash, creation/expiry times, optional scrypt password hash, revocation time and clear-data flag. Codes and cookies are indexed by hashes too.

A missing listener marks a preview down; a fresh port in the same group can replace its target while retaining the label and links. Restart invalidates the old scan generation and starts fast scanning again, without extending link expiry. Process end removes previews, codes and cookies; server restart loses all preview state. Free port slots are allocated least-recently-used, never-used first; private previews waiting for a slot get first chance on reallocation. The first proxied HTTP response on a reused slot sends `Clear-Site-Data: "cache", "cookies", "storage"`.

**Private request flow.** Copy link and QR encode `<ZUMIBOT_ORIGIN>/preview/<id>`. This route uses the normal sign-in gate and returns there after login. It mints a 32-byte single-use code bound to the minting ZumiBot session, redirects to the preview's `/__zumi/enter?code=…`, then sets a preview cookie and redirects 303 to `/`. Opening from the UI uses `previews:enter` to mint the same entry URL. Each private cookie request validates its originating session; sign-out and log-out-everywhere end private access. The session cookie itself never has to reach the preview host.

**Public request flow.** `previews:makePublic` requires explicit acknowledgement, a TTL and the main preview. It returns `https://<public-label>.<domain>/__zumi/open/<token>` in subdomain mode; port mode follows the origin's scheme. A token is 32 random bytes encoded base64url. It is returned only once: copy immediately; subsequent lists cannot recover it. A valid token optionally shows a password form; success sets a link-bound cookie and redirects 303 to `/`. Public cookies need no ZumiBot session but cannot outlive the link. Revoke invalidates its cookies without affecting private access. Wrong passwords/bad tokens count toward a per-IP limiter; public creation, revocation and lockout audit records contain preview/chat ids, never secrets. Unknown or unauthorized preview hosts answer 404, “This preview has ended.” An unavailable target answers 502, “The dev server isn't answering. It may be restarting.”

**Routing and rewrites.** HTTP and WebSocket dispatch inspect the actual `Host` before ZumiBot's routes/gate; a preview never falls through into its API. Targets come only from discovery. Authenticated HTTP requests stream to that loopback target; WebSocket upgrades authenticate then relay the socket, supporting HMR.

- Requests rewrite `Host` to `localhost:<target-port>`, replace incoming `Forwarded`/`X-Forwarded-*` with the preview's `X-Forwarded-Host` and `X-Forwarded-Proto`, and strip all `Authorization`, ZumiBot `cb_*`/`__Host-cb_*` and preview cookies. Other app cookies pass through. On upgrades only, an Origin equal to the preview origin becomes `http://localhost:<port>`; ordinary HTTP Origin passes unchanged.
- HTTP responses drop domain-scoped `Set-Cookie` and reserved cookie names (`cb_`, `zumi_`, including their host-prefixed forms), add `X-Robots-Tag: noindex`, and rewrite absolute `http://localhost:<port>` or `http://127.0.0.1:<port>` Locations to the preview origin. Relative and other redirects pass unchanged.
- HTTP request/response hop-by-hop headers, including names nominated in `Connection`, are removed. Upgrades restore `Connection: Upgrade` and `Upgrade` upstream; the raw upstream WebSocket handshake/response is relayed without the HTTP response rewrites.
- Public HTTP and upgrade paths block `/@fs/`, `/@id/__x00__`, `/__open-in-editor`, `/__inspect`, backslashes, traversal segments and malformed/excessively layered percent encoding with 403. Private paths have no such filter. These are specific filters, not a guarantee that an app exposes no sensitive data or actions. ZumiBot's normal security headers are not imposed on the dev app.

**Cookies and isolation.** Subdomain HTTPS uses `__Host-zumi_pv`; HTTP uses `zumi_pv`. Port mode uses `zumi_pv_<slot>` even over HTTPS because cookies ignore ports. Preview cookies are HttpOnly, Path=/, SameSite=Lax, Secure when the configured origin is HTTPS, with a 12-hour browser lifetime (server-side public expiry can be earlier).

ZumiBot's HTTPS cookies are now `__Host-cb_session` and `__Host-cb_guest`; HTTP retains `cb_session`/`cb_guest`, and Local retains `cb_local`. Everyone signs in again once on HTTPS servers. Session reads and guest reads try duplicate values until one validates; sign-in expires the old plain session cookie and HTTPS sign-out clears both session names. See [Auth](auth.md).

Subdomain protection relies on browser `__Host-` rules and ZumiBot's Origin checks for writes and WebSocket upgrades. **Accepted port-mode risk:** cookies ignore ports, so an app on another slot can plant a host cookie ZumiBot receives, including a host-prefixed one. It cannot read the HttpOnly session cookie, but can disrupt cookies/sign-in; duplicate validation reduces that risk. Prefer subdomains.

**Limits.**

| Item | Limit |
|---|---|
| Previews | 3 per process, 20 server-wide |
| Configured port slots | 20; one per private preview or live public link |
| Live public links | 5 per main preview |
| Public TTL | 1h, 4h, or process end; fixed at creation, capped by process deadline |
| New password | At least 16 NFKC-normalized characters (`shared/src/password.ts`) |
| Entry code | 60 seconds, single use |
| Preview cookie | 12 hours, invalid on preview/session end; public also capped by link expiry |
| Password form body | 4096 bytes |

**RPC and UI.** `previews:list {chatId}` returns `{mode, slotsInUse, slotsFree, previews}`. Views omit hashes/codes/tokens and expose link id, creation/expiry, password presence and revocation. `previews:enter`, `makePublic`, `revoke` and `qr` serve the menu; `previews:changed {chatId}` prompts refresh. Guest and embed access is refused. With no free slot, the UI says “No preview slot free (N in use)”.

Upgraded connections are tracked by the service against their authorizing cookie (preview, link and session). Revocation, cookie/link expiry, matching session end, preview removal and shutdown destroy both sockets; injected expiry timers are unref'd and cleared on close. Registration rechecks cookie ownership after async authentication. Client close/error handlers precede authentication, and upstream connects time out after 10 seconds (the timeout is disabled on connect).

Preview hosts reject non-origin-form request targets before authentication (HTTP 400; upgrades refused). Public path filtering decodes, collapses repeated slashes, and rejects both dot and parent-dot segments before checking blocked prefixes.

Agent start and matched wait results allow up to 1500 ms for preview discovery, triggering an immediate scan without overlapping scans. Exited processes and failed waits are returned without this delay; preview discovery errors do not fail the tool.

**Local public tunnels.** Direct and off modes offer Cloudflare quick tunnels when cloudflared is installed; the app never downloads it. Each public link owns a new ephemeral listener bound to 127.0.0.1. Only preview HTTP and WebSocket handlers run there; the app router and Local sign-in bypass are absent. The listener pins the tunnel Host and always uses Secure __Host-zumi_pv cookies. Only this listener trusts CF-Connecting-IP for throttling. The provider uses an allowlisted environment, disables autoupdate and ignores user configuration. At most five tunnels run server-wide. Revoke, expiry, process end and shutdown close the listener and its sockets and terminate the provider, escalating after three seconds. A provider that dies on its own revokes its link. tunnelAvailable is looked up again at most every ten seconds, so installing cloudflared needs no restart. Links remain memory-only. List responses include publicVia and tunnelAvailable. The offer card provides Open and Make public… controls and shows Ended when its preview disappears from previews:list. Agents must never start tunnels themselves.
