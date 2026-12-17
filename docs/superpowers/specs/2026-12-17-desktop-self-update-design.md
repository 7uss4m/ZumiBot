# Desktop app self-update — design

Date: 2026-12-17. Status: draft, waiting for approval.

## Why

Release 0.8.0 added the agent cursor for computer use on "My computer". It is drawn by the Electron shell
(`zumi-bot-desktop/src/main/agentCursor.ts`, the `desktop:agentCursor` IPC, the preload's `agentCursor`). A user on the
0.7.5 `.deb` clicked Install update: Local mode downloaded and ran the 0.8.0 server, but the shell stayed 0.7.5, so the
0.8.0 page found no `shell.agentCursor` and drew nothing. Today the shell changes only through a manual reinstall
(updates.md: "Local mode ... never updates the Electron shell itself"). Any future shell change (main process, preload,
shell pages) will go missing the same way.

Goal: an update replaces the desktop app itself, the `.deb` included, with the same trust as server updates.

## Goals

- The desktop app finds a newer desktop release, downloads the installer for its own install kind, checks it against
  the pinned release key, installs it and relaunches.
- Kinds: Linux `.deb` (via `pkexec`, the system password dialog), Linux AppImage (file swap, no root), Windows NSIS
  (per-user, silent).
- Works for every server the app shows (Local or VPS): the shell is the user's, not the server's.
- In Local mode one "Install update" click does it: a desktop update carries the same version's server, so no separate
  server download is needed when a desktop installer exists.

## Non-goals

- macOS in-place update. The DMGs are ad-hoc signed; the app shows "Download vX" (the site's download page) instead.
  Revisit once Mac builds are properly signed.
- Roll back of the desktop app.
- Updating the `claude` CLI.

## Anti-goals (a failure even if it "works")

- Running anything not signed by `RELEASE_PUBLIC_KEY`, or fetched from anywhere but `UPDATE_SITE`.
- The app seeing or handling the user's password: root comes only from the OS's own `pkexec` dialog.
- A cancelled or failed install leaving the app broken or half-replaced.
- Killing a reply mid-turn without the same busy confirm server updates use.

## Approaches considered

- **A. Own shell updater (picked).** Publish the installers' checksum list signed with the release key; the shell
  checks, downloads, verifies and installs per kind. Keeps the one trust model (signed, from the site, never GitHub).
  Most code, all ours.
- **B. electron-updater.** Less code, supports deb/AppImage/NSIS, but trusts a sha512 in a yml rather than our
  signature, adds a dependency, and does poorly on ad-hoc Mac builds.
- **C. Prompt only.** Server declares a minimum desktop version, the app shows a download link. Cheapest, but does not
  install anything. Kept only as the fallback for kinds that cannot self-update (macOS, no `pkexec`).

## Design

### 1. Signing the installers (CI)

- `electron-build.yml` `publish` job: after building `SHA256SUMS-desktop`, sign it with `RELEASE_SIGNING_KEY` (same
  secret and key check as `release-sign.mjs`; the job gets the secret) and upload `SHA256SUMS-desktop.sig`.
- Signed text: new `desktopSignedText(version, sha256OfSumsFile)` in `shared/src/update.ts`, a distinct prefix so a
  server signature can never pass as a desktop one.
- `release-sign.mjs` grows a `desktop` mode (or a sibling script) reusing its key loading and self-verify.

### 2. Publishing (site)

- `zumi-bot-site/scripts/fetchRelease.mjs` already copies the installers to `releases/<x.y.z>/` after checking
  `SHA256SUMS-desktop`. It also downloads `SHA256SUMS-desktop.sig`, checks it is a signature, and publishes both files
  there.
- `latest.json` gains an optional `desktop: { sums: "/releases/<v>/SHA256SUMS-desktop", signature }`. Absent until
  the installers are attached (they land after the server tarball), so a site build between the two simply has no
  desktop update yet. `parseManifest` accepts and checks it.

### 3. The shell's updater (`zumi-bot-desktop/src/main/desktopUpdate.ts`, new)

- **Kind** (`installKind()`): `process.env.APPIMAGE` set → `appimage`; Linux, packaged, exe under `/opt/ZumiBot` and
  `pkexec` on PATH → `deb`; Windows packaged → `nsis`; anything else (macOS, dev run, deb without `pkexec`) →
  `manual`.
- **Check**: packaged only, on start and hourly (`UPDATE_CHECK_MS`), fetch `UPDATE_SITE + RELEASE_MANIFEST_PATH`. If
  `version` is newer than `app.getVersion()` and `desktop` is present, fetch the sums, verify the signature against
  `RELEASE_PUBLIC_KEY`, pick the installer for this kind and arch (`classifyInstaller` logic moved to shared). Status:
  `{ current, latest?, kind, state: idle|checking|available|downloading|installing|failed, error? }`.
- **Install**:
  1. Busy rule: ask the Local server's busy count (if a Local server runs); the page confirms "replies are running"
     exactly as the server update does.
  2. Download to `<userData>/desktop-updates/<v>/`, check its sha256 against the verified sums. Any mismatch: delete,
     `failed`, fixed message.
  3. Per kind:
     - `deb`: stop the Local server cleanly, then a root script through `pkexec /bin/sh -c` that copies the file (from stdin) where
       only root can write, checks the copy's sha256 and runs `apt-get install -y` on it (apt resolves deps). Exit 126
       / 127 = the user cancelled the dialog: restart the server, state back to `available`, "Update cancelled".
       Other non-zero: restart the server, `failed`, append output to `update-log.txt`. Zero: `app.relaunch(); app.exit(0)`.
     - `appimage`: write next to `$APPIMAGE` as a temp file, `chmod +x`, rename over it, relaunch with the new path.
     - `nsis`: spawn the installer detached with `/S --force-run`, then `app.quit()`.
     - `manual`: no install; the action opens the site's download section in the default browser.
  4. Delete the download dir on success or failure.
- The relaunched shell bundles the same version's server, so `serverPick` runs the bundled one and prunes the old
  `server-updates/v*` folders as it already does.

### 4. Page and IPC

- Preload exposes `desktop.update: { status(), onStatus(cb), install(), check() }`; `ipcMain` handlers accept calls
  only from app main frames (`fromAppMain`), like the cursor.
- About (`Settings.tsx`) gets a "Desktop app" row: version, "Update to vX" button (or "Download vX" for `manual`),
  progress, error. Shown only when the shell exposes `desktop.update`.
- Local mode: when the server's update and a desktop update are the same version, the main "Install update" runs the
  desktop install instead of the server one. Server-only update stays for `manual` kinds and when no installer is
  published yet.
- Logic in a pure `frontend/src/state/desktopUpdate.ts` (which button, which label) so it is unit-tested.

### 5. Fallback notice (approach C, small)

- Server sets `minDesktop` (the version whose shell features this server uses; bumped by hand when a release changes
  the shell contract). Page compares with the shell's version; if older and no self-update kind, show a one-line notice
  "Some features need the desktop app vX" with the download link.

### 6. Docs and tests

- updates.md (Local mode, new "Desktop app" section, drop the "never updates the shell" line), desktop-shell.md, data.md
  (`desktop-updates/`), user docs page on updating.
- Tests: signed-text and manifest parsing (shared), kind detection and installer pick (desktop, pure), sums
  verification with a test key, the page state module, site fetchRelease with and without the `.sig`.

## First rollout

The installed 0.7.5 shell has no updater, so the release that ships this must be installed by hand once
(`sudo apt install ./ZumiBot_X_amd64.deb`). Every release after updates itself.

## Left to the builder

- Exact NSIS flags (`/S`, `--force-run`) checked against electron-builder's NSIS script.
- Whether `apt-get install` of a local file needs `./` or an absolute path on older apt (use absolute).
- arm64 `.deb`/AppImage only if CI builds them (today x64 only).
- Retry and backoff for the hourly check; reuse `UPDATE_STALE_MS`.
