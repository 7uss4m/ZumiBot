import { createHash } from 'node:crypto'
import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, isAbsolute, join, posix } from 'node:path'
import { verifyEd25519 } from '@zumibot/backend/signature'
import type { DesktopKind, DesktopUpdateStatus } from '@zumibot/shared/desktopUpdate'
import { desktopSignedText, isNewer, type ReleaseManifest } from '@zumibot/shared/update'
import { HIDDEN_FLAG } from './autostart'
import { SWITCH_SERVER_FLAG } from './switchTrigger'

export interface InstallKindInput {
  platform: NodeJS.Platform
  packaged: boolean
  env: NodeJS.ProcessEnv
  exePath: string
  hasPkexec: boolean
}

export const CANCELLED = 'Update cancelled'
export const DECLINED = 'You cancelled this update a moment ago. Try again in a few minutes.'
/** How long another server's page waits after a No before its request opens a dialog again. */
export const ASK_AGAIN_MS = 5 * 60_000

/** Whether an absolute path lies in `dir`. '/' and a relative folder never count: they say nothing about the path. */
export function isInside(path: string, dir: string | undefined): boolean {
  if (!dir?.startsWith('/')) return false
  const folder = posix.normalize(`${dir}/`)
  return folder !== '/' && posix.normalize(path).startsWith(folder)
}

/**
 * How this install can update itself. APPIMAGE is inherited by child processes, so a .deb started from a terminal
 * inside another AppImage would carry it: an AppImage is only this one when the exe is inside its own mount (APPDIR).
 */
export function installKind(o: InstallKindInput): DesktopKind {
  if (!o.packaged) return 'manual'
  if (o.platform === 'win32') return 'nsis'
  if (o.platform !== 'linux') return 'manual'
  const { APPIMAGE, APPDIR } = o.env
  if (APPIMAGE?.startsWith('/') && isInside(o.exePath, APPDIR)) return 'appimage'
  if (o.exePath.startsWith('/opt/ZumiBot/') && o.hasPkexec) return 'deb'
  return 'manual'
}

/** Whether `signatureB64` signs this checksum list for this version. `sums` must be the text exactly as fetched. */
export function verifySums(sums: string, signatureB64: string, version: string, publicKeyB64: string): boolean {
  try {
    const sha = createHash('sha256').update(sums, 'utf8').digest('hex')
    return verifyEd25519(desktopSignedText(version, sha), signatureB64, publicKeyB64)
  } catch {
    return false
  }
}

/** The desktop update to offer, or null. The version becomes a folder name and a URL part, so only plain x.y.z passes. */
export function offerFor(manifest: ReleaseManifest | null, current: string): { version: string; sums: string; signature: string } | null {
  if (!manifest || !manifest.desktop) return null
  if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) return null
  if (!isNewer(manifest.version, current)) return null
  return { version: manifest.version, sums: manifest.desktop.sums, signature: manifest.desktop.signature }
}

/** The most an installer may weigh, for the download and for root's copy. */
export const MAX_INSTALLER_BYTES = 600 * 1024 * 1024
/** The .deb script's exit code when the file is no longer the one that was checked. */
export const DEB_MISMATCH = 65

// Runs as root: the downloaded .deb on stdin, its SHA-256 as $1. This user's processes can change the file until root has
// it, so root copies it into a folder only it can write, checks the copy and installs that. Stdin, not a path: root would
// open whatever the path had become (a pipe, a device). apt's own user reads the package, so the folder opens after the
// check. The password dialog shows the start of the command, hence the first line. 126 and 127 mean a cancelled pkexec,
// so no failure here may end with them.
const DEB_SCRIPT = `# Update ZumiBot desktop
set -eu
umask 077
d=
trap 's=$?; [ -z "$d" ] || rm -rf -- "$d" || :; case $s in 126|127) exit 1;; esac; exit "$s"' EXIT
trap 'exit 1' HUP INT TERM
d=$(mktemp -d /var/tmp/zumibot-update.XXXXXXXXXX)
f=$d/zumibot.deb
head -c ${MAX_INSTALLER_BYTES} > "$f"
printf '%s  %s\\n' "$1" "$f" | sha256sum -c --status - || { echo 'The installer changed after it was checked' >&2; exit ${DEB_MISMATCH}; }
chmod 755 "$d"
chmod 644 "$f"
umask 022
apt-get install -y -o DPkg::Lock::Timeout=120 "$f" </dev/null || exit 1`

export interface InstallStep {
  cmd: string
  args: string[]
  stdin?: string // a file to feed it
}

/** The installer command for a checked download, or null when this kind installs by other means. Throws for a relative deb path. */
export function installArgs(kind: DesktopKind, file: string, sha256: string): InstallStep | null {
  if (kind === 'deb') {
    if (!isAbsolute(file)) throw new Error('The installer path must be absolute.')
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error('The installer checksum is not a SHA-256.')
    // apt waits for another package manager (automatic updates, say) instead of failing after the password was typed.
    return { cmd: 'pkexec', args: ['/bin/sh', '-c', DEB_SCRIPT, 'zumibot-update', sha256], stdin: file }
  }
  // --updated: without it the installer makes the shortcuts the user removed again.
  if (kind === 'nsis') return { cmd: file, args: ['/S', '--updated', '--force-run'] }
  return null
}

/** pkexec exits 126 when the user dismisses the prompt, 127 when authorization could not be obtained. */
export function cancelledByUser(kind: DesktopKind, code: number | null): boolean {
  return kind === 'deb' && (code === 126 || code === 127)
}

/** Whether `cmd` is an executable file in one of the PATH's folders. */
export function onPath(cmd: string, path: string | undefined): boolean {
  return (path ?? '').split(delimiter).some((dir) => {
    if (!isAbsolute(dir)) return false
    const file = join(dir, cmd)
    try {
      accessSync(file, constants.X_OK)
      return statSync(file).isFile()
    } catch {
      return false
    }
  })
}

/** What the updated app is started with: this run's arguments without those that only made sense once. */
export function relaunchArgs(argv: readonly string[]): string[] {
  // The Windows installer starts the app with its own --updated.
  const once = new Set([HIDDEN_FLAG, SWITCH_SERVER_FLAG, '--updated'])
  return argv.slice(1).filter((a) => !once.has(a) && !a.startsWith('zumibot:'))
}

/**
 * Whether stopping the Local server needs the shell's own question. Its page asks before it calls install, but only about
 * the replies running then (`consented`, 0 for none); for any other page the shell's first dialog did. Background processes alone do not ask, as for a server update.
 */
export function mustAskToStop(o: { busy: number; consented: number }): boolean {
  return o.busy > o.consented
}

export interface InstallQuestion {
  version: string
  message: string
  detail?: string
  button: string
}

/**
 * What to ask before a page that is not the Local server's updates this app: the shell does not trust such a page to have
 * asked. null when the install would be refused anyway. `busy` is the Local server's running replies, for one dialog in all.
 */
export function installQuestion(s: DesktopUpdateStatus, busy: number): InstallQuestion | null {
  if (s.latest === null || s.kind === 'manual' || s.state === 'downloading' || s.state === 'installing') return null
  const message = `Update the desktop app to v${s.latest}? ZumiBot closes and opens again.`
  if (busy === 0) return { version: s.latest, message, button: 'Update' }
  const replies = busy === 1 ? '1 reply' : `${busy} replies`
  const detail = `${replies} still running on the Local server. Updating stops ${busy === 1 ? 'it' : 'them'}.`
  return { version: s.latest, message, detail, button: 'Stop & Update' }
}

/** Whether a view's user said No so recently that its next request is refused without a dialog. */
export function recentlyDeclined(declinedAt: number | null, now: number): boolean {
  if (declinedAt === null) return false
  const since = now - declinedAt // negative when the clock was set back
  return since >= 0 && since < ASK_AGAIN_MS
}
