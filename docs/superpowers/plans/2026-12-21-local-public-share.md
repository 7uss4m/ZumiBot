# Local-mode public share (tunnel) — plan

## Problem

An agent starts a dev server, the user says "share it for outside check". Today:

- **Local mode** (`config.ts#loadPreview`) is `direct`: the preview link is `http://127.0.0.1:<port>`, and `previewService.makePublic` throws "Preview links are not set up". Nobody outside the machine can open it.
- **VPS `off` mode**: same refusal.
- **Agents don't know** how sharing works. `processPrompt.ts` only says "give the preview link to the user". The agent goes hunting for ngrok/etc. on its own.

Goal: in Local mode (and VPS `off`), the user can make the same expiring, optionally password-protected public link they get in subdomain/port mode, through an outbound tunnel. Agents are told to point the user at it, never to open tunnels themselves.

## Design

**Provider: Cloudflare quick tunnel** (`cloudflared tunnel --url http://127.0.0.1:<port>`): no account, outbound only, prints a random `https://<words>.trycloudflare.com` URL on stderr. Found like `claude` (`shellEnv.ts` PATH, common install dirs). Missing binary → the Make public dialog says so with an install link; no auto-download.

Keep the provider behind a small interface (`core/previews/tunnel.ts`: `open(targetPort) → {url, close()}`) so Tailscale Funnel can be added later. Not in this change.

**One tunnel per public link, pointed at a dedicated listener, never at ZumiBot's app listener.**

> SECURITY, the core point: Local mode has no sign-in; requests on the app listener from loopback get full access (`cb_local`). A tunnel delivers internet traffic *from loopback*. So tunnel traffic must never reach the app listener, its routes, `/ws`, `/api/*`, the login gate or `/__zumi/tls-ask`.

- On `makePublic` in tunnel mode: start a new `http.Server` on `127.0.0.1:0` (ephemeral) that serves **only** the public-link preview flow for that one link (`servePreview` / `upgradePreview` with the host pinned to this link). Any other request → 404 "This preview has ended."
- Start `cloudflared` pointing at that ephemeral port. Parse the `trycloudflare.com` URL from its output (timeout 30 s → error "Couldn't open a tunnel", kill process).
- Register the tunnel host on the link (like a public label) so `byHost` resolves it; the returned URL is `https://<tunnel-host>/__zumi/open/<token>`. Existing token, password, limiter, cookie, path filters and audit apply unchanged. Cookie name: `__Host-zumi_pv` (tunnel is HTTPS, so `secure` must be true for this listener even though ZumiBot's origin is http).
- `X-Forwarded-For` from cloudflared is the real client: the per-IP limiter must key on `CF-Connecting-IP` for tunnel listeners only (trust it only there).
- Revoke, expiry, process end, preview removal, server shutdown → close the listener, destroy its sockets, kill `cloudflared` (SIGTERM, then SIGKILL after 3 s; unref'd timers). Server restart loses links like today.
- `cloudflared` runs with a scrubbed env (no ZumiBot secrets, no `ZUMIBOT_*`), `--no-autoupdate`, no config file (`--config /dev/null` or equivalent so a user's `~/.cloudflared/config.yml` isn't picked up).

**Modes.** Add preview mode handling: Local stays `direct` for private links; public links use the tunnel. VPS `off` may also use the tunnel (same code). Subdomain/port unchanged.

**Limits.** Same as today: 5 live public links per main preview, TTL 1h / 4h / process end, password ≥ 16 chars. Add: at most 5 tunnels server-wide.

**Agents.** Update `processPrompt.ts`: "To share a web app outside this machine, tell the user to open the preview in Processes and choose Make public. Never start tunnels (ngrok, cloudflared, localtunnel, ssh -R) yourself." Agents still never get a public URL or token.

**UI.** `MakePublicDialog.tsx`: in tunnel mode show "Opens a Cloudflare quick tunnel. Anyone with the link (and password, if set) can reach this dev server until it expires." Show "cloudflared not found" state with install link. `PreviewChip` keeps showing the private loopback link in Local mode; Make public becomes enabled there. `previews:list` exposes `publicVia: 'proxy' | 'tunnel' | null` and `tunnelAvailable: boolean`.

## Tasks

1. `shared/src/preview.ts`: `publicVia`, `tunnelAvailable` on the list view; error codes for missing binary / tunnel timeout.
2. `core/previews/tunnel.ts`: locate binary, spawn, parse URL, close; unit tests with a fake `cloudflared` script in `backend/tests/fixtures/` (prints a URL, or never does, or exits early).
3. `core/previews/tunnelListener.ts`: per-link loopback server wired to `servePreview`/`upgradePreview`, host pinned, secure cookies, `CF-Connecting-IP` for the limiter; 404 for everything else. Tests: app routes (`/api/...`, `/ws`, `/`, `/__zumi/tls-ask`, `/preview/<id>`) all 404 on this listener; token flow + password flow + revoke kill sockets.
4. `previewService.makePublic`/`revoke`/teardown: tunnel path in `direct` and `off` modes; caps; lifecycle tests (revoke, expiry, process end, shutdown all kill the child and close the server).
5. `wiring/previews.ts`: pass locator + spawner; shutdown hook.
6. `processPrompt.ts` text change + test.
7. Frontend `state/preview.ts` + `MakePublicDialog.tsx` + `PreviewChip.tsx`.
8. Docs: `docs/architecture/live-preview.md` (modes table row + tunnel section, keep under 16 KB), `zumi-bot-docs` user page for preview links, `CHANGELOG.md` draft entry.

## Done when

- `npm run typecheck`, `npm run lint`, `npm test` pass.
- Manual: Local mode, agent starts `npx vite`, Make public → trycloudflare URL opens the app from a phone off-Wi-Fi; password prompt works; revoke → link dead and `cloudflared` gone (`pgrep cloudflared` empty).
- Hitting the tunnel URL at `/api/...`, `/ws`, `/` without token never reaches ZumiBot.

## Amendment (2026-12-21): offer, don't announce

User feedback: an agent must not paste `localhost:4200` (useless on a server), and must not push preview links at all when the server is only for its own work (tests, checking its change). Only when the user asks to see, open, check or share the app does the share flow start.

**9. `offer_preview` tool + offer card** (replaces the link-giving half of task 6).

- New tool on the `zumibot_processes` MCP bridge: `offer_preview({processId})`. Valid only for a process of this chat with a live main preview; otherwise returns a short error ("No live preview for that process"). Returns to the agent only "Offered to the user" — never a URL, label or token.
- It adds a chat item `previewOffer` (`shared/src/types.ts` item union, stored like other cards) with `{processId, previewId}`. Rendered as `PreviewOfferCard.tsx`: "Dev server is running." + **Open** (private link: `previews:enter` on VPS, loopback URL in Local mode) + **Make public…** (opens the existing `MakePublicDialog`; disabled with the reason when no proxy and no `cloudflared`). Card shows "Ended" once the process/preview is gone (derive from `previews:list`, no extra state).
- Remove the URL from wait/start results: `processTools.ts#previewLine` becomes `\nPreview: ready (use offer_preview if the user wants to see it)` — no URL. Agents no longer receive private URLs at all.
- `processPrompt.ts` `PROCESS_SYSTEM` last sentence becomes: "A process that serves a web app gets a preview. Do not give the user its address or any localhost URL. Only when the user asks to see, open, check or share the app, call offer_preview; for a server you run for your own work, say nothing about it. Never open tunnels (ngrok, cloudflared, localtunnel, ssh -R) yourself." (Fixed text: note the cache comment.)
- Tests: tool refuses foreign/ended processes; result has no URL; item round-trips through the store and `itemsFeed`; frontend pure state for offer-card status in `state/preview.ts`.
- Docs: `live-preview.md` (agents get no URL; offer card), user docs page, CHANGELOG.
