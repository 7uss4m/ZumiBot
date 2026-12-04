import { recheckDue, type CliInfo, type DiagnosticsReport, type DiagnosticsServer } from '@zumibot/shared/diagnostics'

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const
/** Below this much free space, or this share of the disk, the free-space row warns. */
const LOW_FREE_BYTES = 5 * 1024 ** 3
const LOW_FREE_SHARE = 0.05

/** 1024-based, one decimal under 10 of a unit: "512 B", "3.4 GB", "120 GB". */
export function formatBytes(n: number): string {
  let v = Math.max(0, n)
  let i = 0
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024
    i++
  }
  const shown = i === 0 || v >= 10 ? Math.round(v).toString() : (Math.round(v * 10) / 10).toString()
  return `${shown} ${UNITS[i]}`
}

/** The two largest units that are not zero: "45 s", "12 min", "3 h 5 min", "2 d 4 h". */
export function formatUptime(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const d = Math.floor(s / 86_400)
  const h = Math.floor((s % 86_400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (d > 0) return h > 0 ? `${d} d ${h} h` : `${d} d`
  if (h > 0) return m > 0 ? `${h} h ${m} min` : `${h} h`
  if (m > 0) return `${m} min`
  return `${s} s`
}

/** A CLI row's value. */
export function cliLine(c: CliInfo): string {
  if (c.path === null) return 'Not found'
  return c.version ?? 'Found, version unknown'
}

export function diskLine(disk: DiagnosticsReport['disk']): { text: string; low: boolean } {
  if (!disk) return { text: 'Unknown', low: false }
  const low = disk.free < LOW_FREE_BYTES || (disk.total > 0 && disk.free / disk.total < LOW_FREE_SHARE)
  return { text: `${formatBytes(disk.free)} free of ${formatBytes(disk.total)}`, low }
}

/** "3 connected, 1 needs sign-in, 1 failed"; disabled servers are counted apart, since that is the user's choice. */
export function serversSummary(servers: readonly DiagnosticsServer[]): string {
  if (servers.length === 0) return 'No MCP servers'
  const n = (pred: (s: DiagnosticsServer) => boolean) => servers.filter(pred).length
  const parts: string[] = []
  const ok = n((s) => s.status === 'connected')
  const auth = n((s) => s.status === 'needs-auth')
  const failed = n((s) => s.status === 'failed')
  const off = n((s) => s.status === 'disabled')
  const other = servers.length - ok - auth - failed - off
  if (ok) parts.push(`${ok} connected`)
  if (auth) parts.push(`${auth} ${auth === 1 ? 'needs' : 'need'} sign-in`)
  if (failed) parts.push(`${failed} failed`)
  if (off) parts.push(`${off} off`)
  if (other) parts.push(`${other} unknown`)
  return parts.join(', ')
}

// What needs the user first: failures, then sign-ins, then the rest; switched-off servers last.
const RANK: Record<DiagnosticsServer['status'], number> = { failed: 0, 'needs-auth': 1, pending: 2, unknown: 2, connected: 3, disabled: 4 }

/** The servers in the order the page lists them; within a status, the CLI's own order is kept. */
export const sortServers = (servers: readonly DiagnosticsServer[]): DiagnosticsServer[] =>
  servers
    .map((s, i) => ({ s, i }))
    .sort((a, b) => RANK[a.s.status] - RANK[b.s.status] || a.i - b.i)
    .map((x) => x.s)

/** The reminder under Claude Code: whether it is due, and its sentence. */
export function recheckLine(r: Pick<DiagnosticsReport, 'claude' | 'checkedClaude'>): { due: boolean; text: string } {
  if (r.claude.version === null) return { due: false, text: 'After a Claude Code update, run npm run e2e and probe:sandbox again.' }
  if (!recheckDue(r)) return { due: false, text: `npm run e2e and probe:sandbox are marked run for ${r.claude.version}.` }
  const from = r.checkedClaude === null ? '' : ` (last marked for ${r.checkedClaude})`
  return {
    due: true,
    text: `Claude Code is now ${r.claude.version}${from}. Run npm run e2e, which checks the hidden flags Edit and Resend use, and probe:sandbox again.`
  }
}
