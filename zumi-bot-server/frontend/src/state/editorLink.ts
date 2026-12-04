import { resolvePath } from '@zumibot/shared/chatFiles'

// "Open in VS Code" links. A local server's files are on this PC: vscode://file/<path>. A VPS server's are not, so the
// link asks VS Code's Remote - SSH to open the path on that host. Which name this PC's ssh knows the server by is a
// preference of this device (its ~/.ssh/config), so it lives in localStorage, never on the server.

export type EditorTarget = { kind: 'local' } | { kind: 'ssh'; host: string }

const KEY = 'zumibot.vscodeSshHost'

// An ssh destination as Remote - SSH takes it in the URL's authority: an alias, a host name or address, user@ optional.
// Anything else (spaces, a port, a slash) would break out of `ssh-remote+<host>`.
const HOST = /^(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9._-]+$/
const DRIVE = /^[A-Za-z]:[\\/]/

export const validSshHost = (host: string): boolean => HOST.test(host)

/** The ssh host links use: the one saved on this device, else the page's own host name. null when neither fits. */
export function sshHostFor(saved: string, pageHost: string): string | null {
  const s = saved.trim()
  if (s !== '') return validSshHost(s) ? s : null
  return validSshHost(pageHost) ? pageHost : null
}

/** The absolute path for a tool's or a file's path, resolved against the chat's folder when it is relative. */
export function absolutePath(path: string, cwd: string | null): string | null {
  if (path === '' || path.startsWith('~')) return null
  if (path.startsWith('/') || DRIVE.test(path)) return resolvePath(path, '/')
  return cwd ? resolvePath(path, cwd) : null
}

// Each segment percent-encoded (a `#` or `?` in a name must not end the path); a drive's colon stays readable.
function urlPath(abs: string): string {
  const parts = DRIVE.test(abs) ? abs.replace(/\\/g, '/').split('/') : abs.split('/')
  const out = parts.map((s) => encodeURIComponent(s).replace(/^([A-Za-z])%3A$/, '$1:')).join('/')
  return out.startsWith('/') ? out : `/${out}`
}

/** The vscode:// link for an absolute path, optionally at a line; null when the path is not absolute. */
export function vscodeUrl(abs: string, target: EditorTarget, line?: number): string | null {
  if (!abs.startsWith('/') && !DRIVE.test(abs)) return null
  const at = line !== undefined && Number.isInteger(line) && line > 0 ? `:${line}` : ''
  if (target.kind === 'local') return `vscode://file${urlPath(abs)}${at}`
  // A remote path is the server's, always `/`-rooted; a drive path cannot be on a Linux VPS.
  if (DRIVE.test(abs) || !validSshHost(target.host)) return null
  return `vscode://vscode-remote/ssh-remote+${target.host}${urlPath(abs)}${at}`
}

export function loadSshHost(): string {
  try {
    return localStorage.getItem(KEY) ?? ''
  } catch {
    return ''
  }
}

export function saveSshHost(host: string): void {
  try {
    if (host.trim() === '') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, host.trim())
  } catch {
    // storage unavailable: the host just isn't remembered
  }
}

// One store per page: the server's mode (known once the socket answers) and the saved host.
type Listener = () => void
let mode: 'vps' | 'local' | null = null
let saved: string | null = null
let snapshot: EditorTarget | null = null
const listeners = new Set<Listener>()

/** The target for a server mode; null until the mode is known, or on a VPS with no usable host. */
export function targetFor(m: 'vps' | 'local' | null, savedHost: string, pageHost: string): EditorTarget | null {
  if (m === null) return null
  if (m === 'local') return { kind: 'local' }
  const host = sshHostFor(savedHost, pageHost)
  return host === null ? null : { kind: 'ssh', host }
}

const key = (t: EditorTarget | null): string => (t === null ? '' : t.kind === 'local' ? 'local' : `ssh:${t.host}`)

function recompute(pageHost: string): void {
  const next = targetFor(mode, saved ?? loadSshHost(), pageHost)
  if (key(next) === key(snapshot)) return
  snapshot = next
  for (const l of listeners) l()
}

export const editorTarget = {
  get: (): EditorTarget | null => snapshot,
  subscribe(l: Listener): () => void {
    listeners.add(l)
    return () => listeners.delete(l)
  },
  setMode(m: 'vps' | 'local', pageHost: string): void {
    mode = m
    recompute(pageHost)
  },
  setHost(host: string, pageHost: string): void {
    saveSshHost(host)
    saved = host.trim()
    recompute(pageHost)
  }
}
