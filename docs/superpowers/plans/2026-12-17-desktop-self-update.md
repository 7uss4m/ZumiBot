# Desktop App Self-Update Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Electron shell finds a newer signed desktop release on the site, installs it for its own install kind (`.deb` via `pkexec`, AppImage swap, Windows NSIS), and relaunches.

**Architecture:** CI signs `SHA256SUMS-desktop` with the release key; the site publishes it and its `.sig` and points `latest.json` at them. A pure module in the shell decides kind, verifies and picks the installer; a runtime module checks hourly, downloads, installs and exposes status over IPC. The page shows it in About and routes Local mode's Install update to it when versions match.

**Tech Stack:** TypeScript, Node `crypto` (ed25519), Electron main/preload, React 19, vitest, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-17-desktop-self-update-design.md`

## Global Constraints

- Only `UPDATE_SITE` (`https://zumibot.run`) is fetched; never GitHub.
- Every installer is trusted only through `SHA256SUMS-desktop` verified against `RELEASE_PUBLIC_KEY`, then its own sha256.
- Root only through the OS `pkexec` dialog; the app never sees a password.
- A cancelled or failed install leaves the running app and its Local server as they were (server restarted if stopped).
- Same busy rule as server updates: replies running → page confirms before going on.
- macOS, dev runs and `.deb` without `pkexec` are kind `manual`: no install, a "Download vX" link to `https://zumibot.run/#download`.
- Dependencies pinned exactly; no new dependency is needed.
- Every new shell API is optional on `DesktopBridge` (older shells lack it).
- Never commit unless the user asks (user's global rule): each task ends at a checkpoint, not a commit.
- Docs updated in the same change (CLAUDE.md "Docs by area").

## Review Focus

1. Site published installers but no `.sig` yet (or `latest.json` has no `desktop`): shell shows no desktop update, no error. → Task 3 and Task 4 tests.
2. User closes the `pkexec` dialog (exit 126/127): status back to `available` with "Update cancelled", Local server running again. → Task 5 test.
3. Installer whose bytes do not match the signed sums (tampered or truncated download): deleted, `failed`, nothing run. → Task 5 test.
4. Version on site equal to or older than the app: no update offered (a downgrade never installs). → Task 4 test.
5. Server update and desktop update both offered at the same version in Local mode: one click installs the desktop app only. → Task 7 test.

---

### Task 1: Shared contract (signed text, manifest field, installer pick)

**Files:**
- Modify: `zumi-bot-server/shared/src/update.ts`
- Create: `zumi-bot-server/shared/src/desktopUpdate.ts`
- Test: `zumi-bot-server/shared/tests/update.test.ts`, `zumi-bot-server/shared/tests/desktopUpdate.test.ts`

**Interfaces:**
- Produces (in `update.ts`):
  - `desktopSignedText(version: string, sumsSha256: string): string` → `zumibot-desktop\n<version>\n<sha256>\n`
  - `ReleaseManifest.desktop?: { sums: string; signature: string }` (`sums` a site path)
  - `parseManifest` accepts `desktop` when both are strings, `sums` starts with `/releases/` and signature matches the 86-char base64 rule; a malformed `desktop` drops only `desktop`, keeping the rest.
  - `MIN_DESKTOP: string` (`'0.8.0'`) and `UpdateStatus.minDesktop: string`.
- Produces (in `desktopUpdate.ts`):
  - `type DesktopKind = 'deb' | 'appimage' | 'nsis' | 'manual'`
  - `type DesktopUpdateState = 'idle' | 'checking' | 'available' | 'downloading' | 'installing' | 'failed'`
  - `interface DesktopUpdateStatus { current: string; latest: string | null; kind: DesktopKind; state: DesktopUpdateState; error: string | null; progress: number | null }`
  - `pickInstaller(sums: string, version: string, kind: DesktopKind, arch: 'x64' | 'arm64'): { file: string; sha256: string } | null` — names per electron-builder.yml: deb `ZumiBot_<v>_amd64.deb` / `_arm64.deb`, AppImage `ZumiBot_<v>_x86_64.AppImage` / `_arm64.AppImage`, nsis `ZumiBot-Setup-<v>-x64.exe`; `manual` → null. Same line regex as `zumi-bot-site/src/downloads.ts` `installersIn`.
  - `DESKTOP_DOWNLOAD_URL = 'https://zumibot.run/#download'`

- [ ] **Step 1: Write failing tests**

```ts
it('desktopSignedText differs from releaseSignedText', () => {
  expect(desktopSignedText('1.2.3', 'a'.repeat(64))).toBe(`zumibot-desktop\n1.2.3\n${'a'.repeat(64)}\n`)
  expect(desktopSignedText('1.2.3', 'a'.repeat(64))).not.toBe(releaseSignedText('1.2.3', 'a'.repeat(64)))
})
it('parseManifest keeps a valid desktop and drops a bad one only', () => {
  const base = { version: '1.2.3', publishedAt: 'x', notes: '', tarball: '/t', sha256: 'a'.repeat(64) }
  const sig = 'A'.repeat(86) + '=='
  expect(parseManifest({ ...base, desktop: { sums: '/releases/1.2.3/SHA256SUMS-desktop', signature: sig } })?.desktop?.signature).toBe(sig)
  expect(parseManifest({ ...base, desktop: { sums: 'https://evil/x', signature: sig } })).toEqual(base)
})
it('pickInstaller picks by kind and arch', () => {
  const sums = `${'b'.repeat(64)}  ZumiBot_1.2.3_amd64.deb\n${'c'.repeat(64)}  ZumiBot_1.2.3_x86_64.AppImage\n${'d'.repeat(64)}  ZumiBot-Setup-1.2.3-x64.exe\n`
  expect(pickInstaller(sums, '1.2.3', 'deb', 'x64')).toEqual({ file: 'ZumiBot_1.2.3_amd64.deb', sha256: 'b'.repeat(64) })
  expect(pickInstaller(sums, '1.2.3', 'appimage', 'x64')?.file).toBe('ZumiBot_1.2.3_x86_64.AppImage')
  expect(pickInstaller(sums, '1.2.3', 'nsis', 'x64')?.file).toBe('ZumiBot-Setup-1.2.3-x64.exe')
  expect(pickInstaller(sums, '1.2.3', 'deb', 'arm64')).toBeNull()
  expect(pickInstaller(sums, '1.2.4', 'deb', 'x64')).toBeNull()
  expect(pickInstaller(sums, '1.2.3', 'manual', 'x64')).toBeNull()
})
```

- [ ] **Step 2:** `npx vitest run zumi-bot-server/shared/tests/update.test.ts zumi-bot-server/shared/tests/desktopUpdate.test.ts` → FAIL (not exported).
- [ ] **Step 3:** Implement the interfaces above. Add `minDesktop: MIN_DESKTOP` where `UpdateStatus` is built in `backend/src/core/update/updateService.ts`.
- [ ] **Step 4:** Same command → PASS; `npm run typecheck` → clean.
- [ ] **Step 5:** Checkpoint.

### Task 2: Sign the desktop sums in CI

**Files:**
- Modify: `zumi-bot-server/deploy/release-sign.mjs`
- Modify: `.github/workflows/electron-build.yml` (publish job)
- Test: `zumi-bot-server/backend/tests/core/update/signature.test.ts` (or a new `releaseSignDesktop.test.ts` beside it running the script with a test key)

**Interfaces:**
- Consumes: `desktopSignedText`, `RELEASE_PUBLIC_KEY`.
- Produces: `release-sign.mjs <version> <dir> desktop` reads `<dir>/SHA256SUMS-desktop`, writes `<dir>/SHA256SUMS-desktop.sig` (base64 + `\n`). Existing two-arg call unchanged.

- [ ] **Step 1: Failing test:** run the script in desktop mode with a generated ed25519 key whose public half is swapped in via an env override used only by the test (`RELEASE_SIGN_TEST_PUBLIC_KEY`, honoured only when `NODE_ENV=test`), assert the `.sig` verifies against `desktopSignedText(version, sha256(sumsFile))`; and that a missing `SHA256SUMS-desktop` exits 1 with `release-sign: SHA256SUMS-desktop is missing`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement desktop mode reusing key loading and self-verify.
- [ ] **Step 4:** In `electron-build.yml` publish job, after "Checksums": a step with `RELEASE_SIGNING_KEY: ${{ secrets.RELEASE_SIGNING_KEY }}` that needs checkout of `zumi-bot-server/deploy` and `zumi-bot-server/shared` (sparse checkout, as release.yml's sign job) and runs `node --experimental-strip-types zumi-bot-server/deploy/release-sign.mjs "${GITHUB_REF_NAME#v}" . desktop`; missing secret fails the job with the same message as release.yml. Upload `SHA256SUMS-desktop.sig` after `SHA256SUMS-desktop`.
- [ ] **Step 5:** Test → PASS. Checkpoint.

### Task 3: Site publishes the signature and the manifest field

**Files:**
- Modify: `zumi-bot-site/src/publishRelease.ts`, `zumi-bot-site/scripts/fetchRelease.mjs`
- Test: `zumi-bot-site/tests/publishRelease.test.ts`

**Interfaces:**
- Produces: `INSTALLER_SIG = 'SHA256SUMS-desktop.sig'`; `manifestFor(info, sha256, signature?, desktopSignature?)` adds `desktop: { sums: '/releases/<v>/SHA256SUMS-desktop', signature }` only when `desktopSignature` is given and valid (`signatureOf`), throws on an invalid one.

- [ ] **Step 1: Failing tests:** `manifestFor` with a valid desktop signature has `desktop.sums === '/releases/1.2.3/SHA256SUMS-desktop'`; without one has no `desktop` key; with `'bad'` throws.
- [ ] **Step 2:** `npx vitest run zumi-bot-site/tests/publishRelease.test.ts` → FAIL.
- [ ] **Step 3:** Implement. In `fetchRelease.mjs`: when installers were published and the release has `SHA256SUMS-desktop.sig`, download it, check `signatureOf`, copy both `SHA256SUMS-desktop` and the `.sig` into `releases/<v>/`, pass it to `manifestFor`; without it, warn and publish no `desktop`. `latest.json` must be written after both files are in place.
- [ ] **Step 4:** Test → PASS. Checkpoint.

### Task 4: Shell pure logic (kind, verify, decide)

**Files:**
- Create: `zumi-bot-desktop/src/main/desktopUpdateLogic.ts`
- Test: `zumi-bot-desktop/tests/desktopUpdateLogic.test.ts`

**Interfaces:**
- Consumes: Task 1 exports.
- Produces:
  - `installKind(o: { platform: NodeJS.Platform; packaged: boolean; env: NodeJS.ProcessEnv; exePath: string; hasPkexec: boolean }): DesktopKind` — `APPIMAGE` set → `appimage`; linux + packaged + exe under `/opt/ZumiBot/` + pkexec → `deb`; win32 + packaged → `nsis`; else `manual`.
  - `verifySums(sums: string, signatureB64: string, version: string, publicKeyB64: string): boolean` — ed25519 over `desktopSignedText(version, sha256(sums))`, SPKI built from the 32-byte raw key.
  - `offerFor(manifest: ReleaseManifest | null, current: string): { version: string; sums: string; signature: string } | null` — null unless `isNewer(manifest.version, current)` and `manifest.desktop` present.
  - `installArgs(kind: DesktopKind, file: string): { cmd: string; args: string[] } | null` — deb `{ cmd: 'pkexec', args: ['apt-get', 'install', '-y', file] }` (file absolute); nsis `{ cmd: file, args: ['/S', '--force-run'] }`; else null.
  - `cancelledByUser(kind: DesktopKind, code: number | null): boolean` — deb and code 126 or 127.

- [ ] **Step 1: Failing tests**, including: `installKind` for each branch (AppImage env wins on Linux; `/usr/bin/zumibot` → `manual`; darwin → `manual`; unpackaged → `manual`); `verifySums` true with a generated key pair, false when one byte of sums changes, false with a different version; `offerFor` null for equal version, older version, missing `desktop`; `installArgs('deb', '/x/ZumiBot_1.2.3_amd64.deb')`; `cancelledByUser('deb', 126) === true`, `('deb', 1) === false`.
- [ ] **Step 2:** `npx vitest run --project zumibot -t desktopUpdateLogic` (or the file path) → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** → PASS. Checkpoint.

### Task 5: Shell updater runtime and IPC

**Files:**
- Create: `zumi-bot-desktop/src/main/desktopUpdater.ts`
- Modify: `zumi-bot-desktop/src/main/index.ts` (create it after app ready, IPC handlers beside `desktop:agentCursor`), `zumi-bot-desktop/src/preload/index.ts`, `zumi-bot-server/shared/src/desktop.ts` (`DesktopBridge`)
- Test: `zumi-bot-desktop/tests/desktopUpdater.test.ts`

**Interfaces:**
- Consumes: Task 4.
- Produces:
  - `createDesktopUpdater(d: { current: string; kind: DesktopKind; arch: 'x64' | 'arm64'; dir: string; fetch: typeof fetch; run(cmd: string, args: string[]): Promise<number | null>; stopServer(): Promise<void>; startServer(): Promise<void>; relaunch(path?: string): void; quit(): void; log(text: string): void; now(): number }): { status(): DesktopUpdateStatus; check(): Promise<DesktopUpdateStatus>; install(): Promise<void>; onStatus(cb: (s: DesktopUpdateStatus) => void): () => void; dispose(): void }`
  - IPC (main frame of an app view only, `fromAppMain`): `desktop:update:status` (invoke), `desktop:update:check` (invoke), `desktop:update:install` (invoke), push `desktop:update:changed`.
  - `DesktopBridge.desktopUpdate?: { status(): Promise<DesktopUpdateStatus>; check(): Promise<DesktopUpdateStatus>; install(): Promise<void>; onChanged(cb: (s: DesktopUpdateStatus) => void): () => void }`
- Behaviour: checks at start and every `UPDATE_CHECK_MS`, packaged only. Install: download sums and installer into `<dir>/<v>/` with `progress`, verify sums signature then installer sha256, then per kind (deb: `stopServer`, `run`, on cancel `startServer` + `available` + error `Update cancelled`, on other failure `startServer` + `failed` + `log`; appimage: write temp next to `env.APPIMAGE`, chmod 755, rename, `relaunch(newPath)`; nsis: spawn detached, then `quit()`; the installer's `--force-run` starts the new app). `<dir>/<v>` removed after success or failure. `manual`: `install()` opens nothing and throws; the page links instead.

- [ ] **Step 1: Failing tests** with fakes for `fetch`/`run`: tampered installer bytes → `failed`, `run` never called, dir removed; `run` returns 126 → `stopServer` then `startServer` called, state `available`, error `Update cancelled`; returns 0 → `relaunch` called once; no `desktop` in manifest → state `idle`, `latest` null; equal version → `idle`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement; wire in `index.ts` with `stopServer: stopLocal`, `startServer` = relaunch of Local server only when it was running, `dir = join(app.getPath('userData'), 'desktop-updates')`, `run` = `spawn` with output captured to the data dir's `update-log.txt`.
- [ ] **Step 4:** → PASS; `npm run typecheck`; `npm run lint`. Checkpoint.

### Task 6: Server busy count for the page

**Files:**
- Modify: `zumi-bot-server/shared/src/types.ts` (`update.busy(): Promise<number>`), `zumi-bot-server/backend/src/rpc/handlers/updateHandlers.ts` (`'update:busy'`), `zumi-bot-server/backend/src/core/update/updateService.ts` (`busy(): number` passthrough), `zumi-bot-server/frontend/src/net/api.ts`
- Test: `zumi-bot-server/backend/tests/core/update/updateService.test.ts`

- [ ] **Step 1:** Failing test: with `busy: () => 2`, `service.busy()` is 2.
- [ ] **Step 2–4:** Implement, run, typecheck. Checkpoint.

### Task 7: Page — About row, Install routing, fallback notice

**Files:**
- Create: `zumi-bot-server/frontend/src/state/desktopUpdate.ts`
- Modify: `zumi-bot-server/frontend/src/components/Settings.tsx` (About), the update toast that calls `update.install`
- Test: `zumi-bot-server/frontend/tests/state/desktopUpdate.test.ts`

**Interfaces:**
- Consumes: `DesktopUpdateStatus`, `UpdateStatus.minDesktop`, `api.update.busy()`, `api.desktop?.desktopUpdate`.
- Produces:
  - `desktopRow(s: DesktopUpdateStatus): { line: string; action: 'install' | 'download' | null; label: string | null }` — `available` + kind ≠ manual → `install`, `Update to v<latest>`; `available` + manual → `download`, `Download v<latest>`; `downloading` → line `Downloading… <n>%`; `failed` → line is `error`.
  - `installTarget(server: UpdateStatus | null, desktop: DesktopUpdateStatus | null): 'desktop' | 'server' | null` — `desktop` when desktop is `available`, kind ≠ manual and `desktop.latest === server.latest?.version` (or server has none); else `server` when server offers one; else null.
  - `needsNewerDesktop(shellVersion: string | null, minDesktop: string): boolean` — true when shell present and `isNewer(minDesktop, shellVersion)`.
- Copy: notice `Some features need the desktop app v<minDesktop>. ` + link `Download` to `DESKTOP_DOWNLOAD_URL`, shown only when `needsNewerDesktop` and desktop kind is `manual` or the shell has no `desktopUpdate`.
- Busy: before `desktopUpdate.install()`, `await api.update.busy()`; > 0 → the same confirm copy the server install uses.

- [ ] **Step 1: Failing tests** for each function, including the Review Focus case: server latest `0.9.0`, desktop `available` latest `0.9.0`, kind `deb` → `installTarget` is `desktop`; desktop kind `manual` → `server`; desktop latest `0.9.1` with server `0.9.0` → `desktop`.
- [ ] **Step 2:** `npx vitest run zumi-bot-server/frontend/tests/state/desktopUpdate.test.ts` → FAIL.
- [ ] **Step 3:** Implement module, then the About row and routing in components (no logic in components beyond calling these).
- [ ] **Step 4:** → PASS; `npm test`; `npm run typecheck`. Checkpoint.

### Task 8: Docs and end-to-end check

**Files:**
- Modify: `docs/architecture/updates.md` (new "Desktop app" section; remove "never updates the Electron shell itself" lines; signing of desktop sums), `docs/architecture/desktop-shell.md`, `docs/architecture/data.md` (`<userData>/desktop-updates/`), `zumi-bot-desktop/src/main/CLAUDE.md`, `zumi-bot-docs/src/content/docs/**/updates.mdx`, `CHANGELOG.md` top section (note: this release must be installed by hand once).

- [ ] **Step 1:** Write docs.
- [ ] **Step 2:** `npm run build` → succeeds; `npm test` → all pass.
- [ ] **Step 3:** No dev override of the site or key is added (it would be a way around the signature). The real-world check happens on the release after the one that ships this: with the user's OK (CLAUDE.md: ask before installing a `.deb`), click Update, cancel the `pkexec` dialog once (expect "Update cancelled", server still answers), then accept it (expect relaunch on the new version, agent cursor present).
- [ ] **Step 4:** Checkpoint; report to the user.
