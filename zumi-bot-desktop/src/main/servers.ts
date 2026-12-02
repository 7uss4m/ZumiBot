import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { isThemePref, type ThemePref } from '@zumibot/shared/types'

// Fixed so webhook URLs survive restarts.
export const DEFAULT_LOCAL_PORT = 4318

export type ServerChoice = { kind: 'local'; port: number } | { kind: 'vps'; url: string }

const LOOPBACK = new Set(['127.0.0.1', 'localhost'])

// Windows runs the server natively (named pipes, taskkill trees). ZUMIBOT_LOCAL_WSL=1 still starts it inside WSL2 instead
// (wslLaunch.ts), for a user whose agents and tools live there.
export const localRunsInWsl = (platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): boolean =>
  platform === 'win32' && env['ZUMIBOT_LOCAL_WSL'] === '1'

type ParseOptions = { allowLoopbackHttp?: boolean }

/** A vps url is a bare origin: https, or http on loopback when allowLoopbackHttp (unpackaged dev only). */
export function parseServerChoice(raw: unknown, o: ParseOptions = {}): ServerChoice | null {
  if (!raw || typeof raw !== 'object') return null
  const { kind, url, port } = raw as { kind?: unknown; url?: unknown; port?: unknown }
  if (kind === 'local') {
    if (port === undefined) return { kind: 'local', port: DEFAULT_LOCAL_PORT }
    return typeof port === 'number' && Number.isInteger(port) && port >= 1024 && port <= 65535 ? { kind: 'local', port } : null
  }
  if (kind !== 'vps' || typeof url !== 'string') return null
  let u: URL
  try {
    u = new URL(url.trim())
  } catch {
    return null
  }
  const loopbackHttp = o.allowLoopbackHttp === true && u.protocol === 'http:' && LOOPBACK.has(u.hostname)
  if (u.protocol !== 'https:' && !loopbackHttp) return null
  if (u.username || u.password || u.search || u.hash || u.pathname !== '/') return null
  return { kind: 'vps', url: u.origin }
}

// server.json holds the server list and the last theme; each save keeps the other's fields.
function readRaw(file: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function writeRaw(file: string, data: Record<string, unknown>): void {
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`
  writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 })
  renameSync(tmp, file)
}

// Both formats share server.json. v1 is one bare choice; v2 is {v: 2, servers, selected}.
export const MAX_SERVERS = 9
export const LABEL_MAX = 24
export type ServerEntry = { id: string; label: string } & ServerChoice
export interface ServerList {
  servers: ServerEntry[]
  selected: string | null
}

const ID_RE = /^[\w-]{1,64}$/
const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/

export const newServerId = (): string => randomBytes(4).toString('hex')

export function serverOrigin(e: ServerChoice): string {
  return e.kind === 'local' ? `http://127.0.0.1:${e.port}` : e.url
}

/** "This PC" for Local; a vps host's first label (`zumibot-mac.tail73f97a.ts.net` -> `zumibot-mac`), whole for an IP. */
export function defaultLabel(c: ServerChoice): string {
  if (c.kind === 'local') return 'This PC'
  const host = new URL(c.url).hostname
  const label = IPV4_RE.test(host) || host.startsWith('[') ? host : (host.split('.')[0] ?? host)
  return label.slice(0, LABEL_MAX)
}

// A label outside 1..LABEL_MAX characters falls back to the default one.
const cleanLabel = (raw: unknown, c: ServerChoice): string => {
  const t = typeof raw === 'string' ? raw.trim() : ''
  return t.length >= 1 && t.length <= LABEL_MAX ? t : defaultLabel(c)
}

/** Never throws: a v1 file becomes one entry, a v2 file loses entries that break the list rules. */
export function loadServerList(file: string, o: ParseOptions = {}): ServerList {
  const raw = readRaw(file)
  if (raw['v'] !== 2 || !Array.isArray(raw['servers'])) {
    const c = parseServerChoice(raw, o)
    if (!c) return { servers: [], selected: null }
    const id = newServerId() // not stable until the first save
    return { servers: [{ id, label: defaultLabel(c), ...c }], selected: id }
  }
  const servers: ServerEntry[] = []
  const ids = new Set<string>()
  const origins = new Set<string>()
  let hasLocal = false
  for (const item of raw['servers'] as unknown[]) {
    if (servers.length >= MAX_SERVERS) break
    const c = parseServerChoice(item, o)
    const { id, label } = (item && typeof item === 'object' ? item : {}) as { id?: unknown; label?: unknown }
    if (!c || typeof id !== 'string' || !ID_RE.test(id) || ids.has(id)) continue
    if ((c.kind === 'local' && hasLocal) || origins.has(serverOrigin(c))) continue
    ids.add(id)
    origins.add(serverOrigin(c))
    hasLocal ||= c.kind === 'local'
    servers.push({ id, label: cleanLabel(label, c), ...c })
  }
  const sel = raw['selected']
  return { servers, selected: typeof sel === 'string' && ids.has(sel) ? sel : (servers[0]?.id ?? null) }
}

export function saveServerList(file: string, list: ServerList): void {
  const { lastTheme } = readRaw(file)
  const next: Record<string, unknown> = { v: 2, servers: list.servers, selected: list.selected }
  if (lastTheme !== undefined) next['lastTheme'] = lastTheme
  writeRaw(file, next)
}

export function addServer(list: ServerList, c: ServerChoice, id?: string): ServerList | { error: string } {
  if (c.kind === 'local' && list.servers.some((s) => s.kind === 'local')) return { error: 'Only one Local server can be added.' }
  if (list.servers.length >= MAX_SERVERS) return { error: `At most ${MAX_SERVERS} servers.` }
  if (list.servers.some((s) => serverOrigin(s) === serverOrigin(c))) return { error: 'That server is already in the list.' }
  let nid = id ?? newServerId()
  while (!id && list.servers.some((s) => s.id === nid)) nid = newServerId()
  return { servers: [...list.servers, { id: nid, label: defaultLabel(c), ...c }], selected: list.selected ?? nid }
}

/** A hosted server at another address, keeping its id and place; a name still on its old default follows the new address. */
export function setServerUrl(list: ServerList, id: string, url: string): ServerList | { error: string } {
  const s = list.servers.find((x) => x.id === id)
  if (s?.kind !== 'vps') return { error: 'Only a server you host has an address.' }
  if (list.servers.some((x) => x.id !== id && serverOrigin(x) === url)) return { error: 'That server is already in the list.' }
  return {
    ...list,
    servers: list.servers.map((x) =>
      x.id === id && x.kind === 'vps' ? { ...x, url, label: x.label === defaultLabel(x) ? defaultLabel({ kind: 'vps', url }) : x.label } : x
    )
  }
}

/** The Local server on another port; it keeps its id, name and place, so it stays home if it was. */
export function setLocalPort(list: ServerList, id: string, port: number): ServerList | { error: string } {
  const s = list.servers.find((x) => x.id === id)
  if (s?.kind !== 'local') return { error: 'Only the server on this computer has a port.' }
  if (list.servers.some((x) => x.id !== id && serverOrigin(x) === serverOrigin({ kind: 'local', port })))
    return { error: 'That server is already in the list.' }
  return { ...list, servers: list.servers.map((x) => (x.id === id && x.kind === 'local' ? { ...x, port } : x)) }
}

export function removeServer(list: ServerList, id: string): ServerList {
  const servers = list.servers.filter((s) => s.id !== id)
  return { servers, selected: list.selected === id ? (servers[0]?.id ?? null) : list.selected }
}

export function renameServer(list: ServerList, id: string, label: string): ServerList | { error: string } {
  const t = label.trim()
  if (t.length < 1 || t.length > LABEL_MAX) return { error: `Enter a name of 1 to ${LABEL_MAX} characters.` }
  return { ...list, servers: list.servers.map((s) => (s.id === id ? { ...s, label: t } : s)) }
}

/** `to` is the new index; the first server is home. Clamped to the list. */
export function moveServer(list: ServerList, id: string, to: number): ServerList {
  const from = list.servers.findIndex((s) => s.id === id)
  if (from < 0) return list
  const servers = [...list.servers]
  const [e] = servers.splice(from, 1)
  servers.splice(Math.max(0, Math.min(Math.trunc(to) || 0, servers.length)), 0, e as ServerEntry)
  return { ...list, servers }
}

export function selectServer(list: ServerList, id: string): ServerList {
  return list.servers.some((s) => s.id === id) ? { ...list, selected: id } : list
}

export interface ManagerRow {
  id: string
  label: string
  origin: string
  kind: ServerChoice['kind']
  home: boolean
}

/** What the server manager lists; the first server is home. */
export function managerRows(list: ServerList): { servers: ManagerRow[]; selected: string | null } {
  return {
    servers: list.servers.map((s, i) => ({ id: s.id, label: s.label, origin: serverOrigin(s), kind: s.kind, home: i === 0 })),
    selected: list.selected
  }
}

/** A manager call's id comes from page input: only a string naming a server in the list passes. */
export const knownServer = (list: ServerList, id: unknown): ServerEntry | null =>
  typeof id === 'string' ? (list.servers.find((s) => s.id === id) ?? null) : null

/** A move target from page input: a non-negative integer; one past the end is moveServer's to clamp. */
export const moveTarget = (to: unknown): number | null => (typeof to === 'number' && Number.isInteger(to) && to >= 0 ? to : null)

/** How the shell's views follow a changed list: the servers that need a view and the views to drop. */
export function planViews(have: readonly string[], servers: readonly ServerEntry[]): { add: string[]; drop: string[] } {
  const want = new Set(servers.map((s) => s.id))
  return { add: servers.filter((s) => !have.includes(s.id)).map((s) => s.id), drop: have.filter((id) => !want.has(id)) }
}

export function loadLastTheme(file: string): ThemePref | null {
  const { lastTheme } = readRaw(file)
  return isThemePref(lastTheme) ? lastTheme : null
}

export function saveLastTheme(file: string, theme: ThemePref): void {
  writeRaw(file, { ...readRaw(file), lastTheme: theme })
}
