import type { DesktopUpdateStatus } from '@zumibot/shared/desktopUpdate'
import { isNewer, parseVersion, type UpdateStatus } from '@zumibot/shared/update'
import { installErrorText, toastVersion } from './update'

// The desktop app's own update, beside the server's (docs/architecture/updates.md). Every status here is null in a browser
// and in a shell too old to update itself: the page then behaves as it did before.

export interface DesktopRow {
  line: string
  action: 'install' | 'download' | null
  label: string | null
}

/** The "Desktop app" row in About: its line and its button. */
export function desktopRow(s: DesktopUpdateStatus): DesktopRow {
  const bare = (line: string): DesktopRow => ({ line, action: null, label: null })
  const offer = (line: string): DesktopRow => {
    if (s.latest === null) return bare(line)
    return s.kind === 'manual'
      ? { line, action: 'download', label: `Download v${s.latest}` }
      : { line, action: 'install', label: `Update to v${s.latest}` }
  }
  switch (s.state) {
    case 'available':
      return offer(s.error ?? `Version ${s.latest} is available`) // an error here is a cancel
    case 'failed':
      return offer(s.error ?? 'The update could not be installed') // the button stays, to try again
    case 'downloading':
      return bare(s.progress === null ? 'Downloading…' : `Downloading… ${s.progress}%`)
    case 'installing':
      return bare('Installing…')
    case 'checking':
      return bare('Checking…')
    case 'idle':
      return bare(s.error ?? 'Up to date')
  }
}

/** The status to offer from: a check that runs over an earlier answer does not take that answer away. */
export function settledDesktop(prev: DesktopUpdateStatus | null, next: DesktopUpdateStatus): DesktopUpdateStatus {
  return next.state === 'checking' && prev ? prev : next
}

/** The desktop app is being updated: nothing else may start, and the Local server is about to stop. */
export const desktopWorking = (s: DesktopUpdateStatus | null): boolean => s?.state === 'downloading' || s?.state === 'installing'

const serverOffer = (s: UpdateStatus | null): string | null =>
  s && s.availability === 'ok' && s.newer && s.latest ? s.latest.version : null

/**
 * What Install updates. The desktop app carries its own server, so on that server's page its update covers both; on a VPS
 * page the two are separate, and the server's goes first.
 */
export function installTarget(server: UpdateStatus | null, desktop: DesktopUpdateStatus | null): 'desktop' | 'server' | null {
  const ofServer = serverOffer(server)
  const ofDesktop = desktop && desktop.state === 'available' && desktop.kind !== 'manual' ? desktop.latest : null
  if (ofDesktop !== null && (ofServer === null || (server?.local && !isNewer(ofServer, ofDesktop)))) return 'desktop'
  return ofServer === null ? null : 'server'
}

/**
 * The Local server offers a release its shell has not seen: each checks by its own timer. Installing then would update the
 * server alone and leave the app old, so the shell checks first. After a failed install the server's is the way on.
 */
export function shellBehind(server: UpdateStatus | null, desktop: DesktopUpdateStatus | null): boolean {
  const offer = serverOffer(server)
  if (!server?.local || offer === null || !desktop || desktop.kind === 'manual') return false
  if (desktop.state === 'failed' || desktopWorking(desktop)) return false
  return isNewer(offer, desktop.current) && (desktop.latest === null || isNewer(offer, desktop.latest))
}

export interface ToastOffer {
  version: string
  text: string
  /** About has release notes for it: they come with the server's offer. */
  notes: boolean
}

/** The one release the toast offers, the desktop app's or the server's, or null. */
export function toastOffer(server: UpdateStatus | null, desktop: DesktopUpdateStatus | null, dismissed: string | null): ToastOffer | null {
  // The shell answers before the socket is up: waiting keeps the offer from changing while the user reaches for it.
  if (server === null || desktopWorking(desktop)) return null
  if (installTarget(server, desktop) !== 'desktop') {
    const version = toastVersion(server, dismissed)
    // The app's own update just failed: say that this one is another.
    const what = server.local && desktop?.state === 'failed' ? 'ZumiBot server' : 'ZumiBot'
    return version === null ? null : { version, text: `${what} v${version} is available`, notes: true }
  }
  const version = desktop?.latest ?? null
  if (version === null || version === dismissed) return null
  // The server may already run this version: without the app's name the toast would look wrong.
  const notes = serverOffer(server) !== null
  return { version, text: `${notes ? 'ZumiBot' : 'ZumiBot desktop app'} v${version} is available`, notes }
}

/** Names one outcome, to remember that the user closed it. */
export const desktopErrorKey = (s: DesktopUpdateStatus): string => `${s.latest} ${s.error}`

/** Why the last desktop install did not happen, until the user closes it. A failed check is About's alone. */
export function desktopToastError(s: DesktopUpdateStatus | null, closed: string | null): string | null {
  if (!s || s.error === null || (s.state !== 'failed' && s.state !== 'available')) return null
  return desktopErrorKey(s) === closed ? null : s.error
}

/** Ask this page's server about running replies: the Local one stops with the app. A VPS runs on, and the shell asks for the Local one. */
export const asksBusy = (server: UpdateStatus | null): boolean => server?.local !== false

/** The app's version in Electron's default user agent, for shells from before `desktopUpdate`. */
export function uaShellVersion(ua: string): string | null {
  const v = /(?:^|\s)zumibot\/(\S+)/i.exec(ua)?.[1]
  return v && parseVersion(v) ? v : null
}

/** The desktop shell's version, or null in a browser or when it cannot be told. */
export function shellVersion(inShell: boolean, desktop: DesktopUpdateStatus | null, ua: string): string | null {
  return inShell ? (desktop?.current ?? uaShellVersion(ua)) : null
}

export function needsNewerDesktop(shell: string | null, minDesktop: string): boolean {
  return shell !== null && isNewer(minDesktop, shell)
}

/** The line before the Download link for a shell that is too old and cannot update itself, or null. */
export function fallbackNotice(
  shell: string | null,
  minDesktop: string | undefined,
  desktop: DesktopUpdateStatus | null,
  canAsk: boolean // the shell has `desktopUpdate`
): string | null {
  if (minDesktop === undefined || !needsNewerDesktop(shell, minDesktop)) return null
  if (canAsk && desktop?.kind !== 'manual') return null
  return `Some features need the desktop app v${minDesktop}. `
}

/** What to tell the user when the shell refuses a call: Electron puts the channel's name before the message. */
export function ipcErrorText(e: unknown): string {
  if (!(e instanceof Error)) return installErrorText(e)
  return installErrorText(new Error(e.message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: ?)?/, '')))
}
