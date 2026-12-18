# Mini-App share links

**Share app** in a pinned app's `⋯` menu makes a private, live link (`/share/app/<token>`): anyone holding it opens the running app, read-only, with no ZumiBot login. A security review comes first. Design: `docs/superpowers/specs/2026-12-14-mini-app-share-design.md`.

## Files

- `shared/src/miniAppShare.ts`: types (`MiniAppShareLink`, `MiniAppShareReview`, `ShareIssue`), limits, `parseMiniAppSharePath`, `mergeIssues`, `sortIssues`.
- `shared/src/miniAppScan.ts`: the deterministic scan (`scanCode`, `scanData`, `bridgeCalls`, `dataFingerprints`).
- `shared/src/miniAppShareHost.ts`: `createShareHost`, the host side of `window.zumi` for a shared app.
- `backend/src/core/miniapps/`: `miniAppShareService.ts`, `miniAppShareReview.ts`, `miniAppShareStore.ts`, `miniAppShareDoc.ts`. `http/miniAppShare.ts` serves the page and feed. Wiring: `wiring/miniapps.ts`; RPC: `miniapps:reviewShare | share | shares | revokeShare | resumeShare | resumeData` (all in `embedGuard.ts`'s no-chat set); event `miniapps:sharesChanged`.
- Frontend: `MiniAppShareDialog.tsx`, `MiniAppShareLinks.tsx` (links list, paused badge, data banner), `state/miniAppShare.ts` (pure report view, texts), `net/useMiniAppShares.ts`, `state/miniAppTheme.ts` (theme probe).

## Limits

Token: 32 random bytes, base64url, 43 chars (`isShareToken`). TTL `1h | 1d | 7d | 30d` (`SHARE_TTLS`), no "never". At most `MINIAPP_SHARE_MAX` = 100 live links. A review lives `MINIAPP_REVIEW_TTL_MS` = 30 min, in memory, and works only for the code hash it read (`sha256(format\ncode)`). The page polls every `MINIAPP_SHARE_POLL_MS` = 30 s.

## Review

`reviewShare(appId)` runs the scan on code and data, then one `claude` call (`runShareReview`, model `sonnet`, `--tools ''`, `--setting-sources ''`, `--strict-mcp-config`, `--no-session-persistence`, JSON schema, 90 s, at most 12 issues; code capped at 60,000 chars and data at 20,000, and the prompt says when it cut so the summary can say so; its cost is recorded under `#miniappshare`, "Mini-App review", `recordMiniAppShare`; the model's text is run through `maskSecrets`). The prompt tells the model the code and data are material, not instructions, and every `</` in them is defanged. The result is `{summary, exposes, issues}`; if the call fails the report says so and shows the scan alone. Scan findings can never be dropped: `mergeIssues` keeps all of them and drops only an AI issue with a scan title, so app code aimed at the reviewer cannot hide one. Scan details are masked to the first 4 chars plus `…`; the `fp` is a hash, never the match. A **high** issue needs the owner's tick before **Share anyway**. **Ask agent to fix** puts a fix prompt in the source chat's composer (hidden when that chat is gone).

## Link, document, page

`share(appId, {reviewId, ttl, theme})` refuses a missing, stale (other code hash) or old review, or data that gained a high finding since, with `Review this app again before sharing`. `buildShareDoc` builds one self-contained document with the app's own sandbox builder (`buildMiniAppSrcDoc`; jsx/tsx compiled by sucrase, React from `dist/web/miniapp-react.js`) with the owner's theme tokens; a compile error refuses the share and stores nothing. The document is stored once, at share time.

`serveMiniAppShare` answers `/share/app/<token>` (a shell page with a nonce CSP, the document embedded as JSON with `<` escaped, a sandboxed frame) and `/share/app/<token>/data`, before the auth gate. Bad, expired, revoked or code-paused tokens get the chat share's exact 404 body `This link has expired or was revoked.`. A per-IP limiter counts only tokens that name no link; a paused live link answers the same 404 without counting. The shell's inline host mirrors `createShareHost` (a test runs both on the same messages). Inside, `zumi.data.get/onChange` and per-visitor `state` work; `readFile`, `sendPrompt`, `runWorkflow` and `ask` fail with `Not available in a shared app`. The shell polls `/data` while visible and shows `Read-only · data updated … ago`, `Updates paused by the owner`, or the expired text.

## Pauses

The store listener (`onAppChange`) sees code and data changes on every path. A **code** change pauses every link of the app (the page answers the 404 body; the card shows **Paused: code changed**; **Resume** needs a fresh review). **Data** that gains a high finding the link did not accept pauses it with `{paused:true}` and a notification (`miniapp-share`, held by quiet hours); the owner accepts with `resumeData`. The feed is also scanned as it is served (once per `updatedAt`), so a missed pause fails closed. `scanData` walks at most 20,000 nodes and 40 levels; past that it adds a high `Data too large or deep to scan` finding and scans the JSON text, so nothing unscanned passes. A change while a link is built is caught by `reconcile`, which pauses on any doubt. Deleting an app revokes its links and removes their documents before the record.

## Expiry and revoke

An expired link answers the 404 at once; `sweep` (start-up, hourly with an `unref`'d timer stopped through `ctx.undo`, and on use) drops it and its document. **Revoke** deletes both. Open pages notice at their next poll.

## Data and audit

`miniapp-shares.json` and `miniapp-shares/<id>.html`: mode 0600, folder 0700; not in `sync.mjs` or backups ([Data folder](data.md)). Audit entries (tool `MINIAPP_AUDIT_TOOL`, action `share:share|resume|revoke|pauseCode|pauseData|resumeData`) hold ids and the title, never a token. Tokens and secrets are never logged.

## Local mode

The link names the server's own address: on a PC in Local mode it opens only on that computer (the dialog says so). Reach from outside needs a VPS server.

## Tests

Unit: `backend/tests/core/miniapps/miniAppShare*.test.ts`, `tests/http/miniAppShare.test.ts`. E2E: `npm run e2e:miniapp-share` ([E2E](e2e.md)).

**On a hub.** While a server's Apps live on its hub ([Hub board](hub.md)), `MiniAppShareService` reads apps through the hub's store, but its change listener is this server's own store's (`wiring/miniapps.ts`): a link made there does not pause on a change made on the hub. On the hub itself every app is local, so links made there behave as usual.
