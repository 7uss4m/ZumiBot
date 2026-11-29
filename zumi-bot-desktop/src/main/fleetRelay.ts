// Fleet view relay: each server's page reports its waiting items; the shell sends the OTHER servers' items to the home
// page only (home = first in the list). Pure and Electron-free; Electron wiring lives elsewhere.
// Reports live in memory only: never written anywhere and never logged, since entries carry agent text and file paths.
import { checkFleetReport, type FleetCounts, type FleetReport, type FleetWaiting } from '@zumibot/shared/fleet'

export interface RelayServer {
  id: string
  label: string
}
export interface FleetRelay {
  /** List order; servers[0] is home. A removed server's report goes; a rename or reorder resends. */
  setServers(servers: readonly RelayServer[]): void
  /** Accepted only while that server's view is on an app page. false: refused. */
  report(serverId: string, raw: unknown): boolean
  /** false (sign-in, error, crash, reload) drops the server's report at once. */
  setAppPage(serverId: string, onApp: boolean): void
  /** Home's page subscribed (first load or reload): send its list again even if unchanged. */
  homeLoaded(): void
  counts(serverId: string): FleetCounts | null
}

interface Held {
  report: FleetReport
  oversize: boolean
}

// What a page holds before anything was sent to it.
const EMPTY = '[]'

export function createFleetRelay(d: { send(targetId: string, others: FleetWaiting[]): void }): FleetRelay {
  let servers: RelayServer[] = []
  const onApp = new Set<string>()
  const held = new Map<string, Held>()
  // The JSON last sent to the current home's page; null: its page may hold something else, so the next send goes out.
  let lastSent: string | null = EMPTY

  const home = (): string | null => servers[0]?.id ?? null

  // Entries of a server whose view is off its app page are never in a payload: the report is dropped with the flag.
  const others = (): FleetWaiting[] => {
    const out: FleetWaiting[] = []
    for (const s of servers.slice(1)) {
      const h = held.get(s.id)
      if (!h) continue
      const { report, oversize } = h
      const base = { serverId: s.id, label: s.label, v: report.v, count: report.counts.waiting }
      out.push(oversize ? { ...base, unusable: 'size' } : { ...base, entries: report.waiting, chats: report.chats, agents: report.agents })
    }
    return out
  }

  const send = (): void => {
    const target = home()
    // A home on its sign-in or error page shows nothing; homeLoaded sends once its app page is up.
    if (target === null || !onApp.has(target)) return
    const list = others()
    const json = JSON.stringify(list)
    if (json === lastSent) return
    lastSent = json
    d.send(target, list)
  }

  return {
    setServers(next) {
      const oldHome = home()
      servers = next.map((s) => ({ id: s.id, label: s.label }))
      const ids = new Set(servers.map((s) => s.id))
      for (const id of [...onApp]) if (!ids.has(id)) onApp.delete(id)
      for (const id of [...held.keys()]) if (!ids.has(id)) held.delete(id)
      const newHome = home()
      if (newHome !== oldHome) {
        // The old home's page drops every foreign card. Sent even off its app page or when nothing was sent: a navigation
        // that never commits leaves the old document (and its cards) on screen, and [] on an empty page is harmless.
        if (oldHome !== null && ids.has(oldHome)) d.send(oldHome, [])
        // First list: nothing was sent yet, so the empty list needs no send. Later: the new home gets its list even if empty.
        lastSent = oldHome === null ? EMPTY : null
      }
      send()
    },
    report(serverId, raw) {
      if (!servers.some((s) => s.id === serverId) || !onApp.has(serverId)) return false
      const checked = checkFleetReport(raw)
      if (!checked) return false
      held.set(serverId, checked)
      send()
      return true
    },
    setAppPage(serverId, on) {
      if (!servers.some((s) => s.id === serverId)) return
      if (on) {
        onApp.add(serverId)
        return
      }
      onApp.delete(serverId)
      held.delete(serverId)
      // A reload follows, and its homeLoaded sends the list again.
      if (serverId === home()) lastSent = null
      send()
    },
    homeLoaded() {
      lastSent = null
      send()
    },
    counts(serverId) {
      return held.get(serverId)?.report.counts ?? null
    },
  }
}
