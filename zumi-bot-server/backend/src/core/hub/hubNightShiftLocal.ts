import type { InboxMessages, ShiftReportEntry } from '@zumibot/shared/inbox'
import type { NightShiftView } from '@zumibot/shared/nightShift'
import { MESSAGE_NOT_FOUND } from '../workflows/workflowMessages'
import type { HubClient } from './hubClient'

// This server's Night Shift while its Missions are its hub's (docs/architecture/hub.md): the panel shows and drives the
// hub's shift, and the Inbox lists the hub's reports beside this server's own earlier ones. This server's own Night
// Shift is paused meanwhile (`NightShiftDeps.paused`: its board is the hub's).

type HandlerMap = Record<string, (...args: unknown[]) => Promise<unknown>>
type Client = Pick<HubClient, 'missionsOn' | 'nightshift' | 'youAre'>

const PASSED = ['save', 'startNow', 'stop', 'allowMore', 'retry'] as const

export function hubNightHandlers(handlers: HandlerMap, d: { client: Client }): HandlerMap {
  const { client } = d
  const out: HandlerMap = { ...handlers }
  const hubLabel = async (): Promise<string> => (await client.youAre()).label

  out['nightShift:get'] = async (...a) => {
    if (!client.missionsOn()) return handlers['nightShift:get']!(...a)
    const view = (await client.nightshift('get', [])) as NightShiftView
    return { ...view, hub: await hubLabel() } satisfies NightShiftView
  }
  for (const m of PASSED) {
    out[`nightShift:${m}`] = async (...a) => (client.missionsOn() ? client.nightshift(m, a) : handlers[`nightShift:${m}`]!(...a))
  }

  // The hub's reports join this server's own (earlier ones stay readable); a report id this server does not know is the hub's.
  out['inbox:messages'] = async (...a) => {
    const local = (await handlers['inbox:messages']!(...a)) as InboxMessages
    if (!client.missionsOn()) return local
    const label = await hubLabel()
    const hub = ((await client.nightshift('reports', []).catch(() => [])) as ShiftReportEntry[]).map((r) => ({ ...r, hub: label }))
    if (hub.length === 0) return local
    return { ...local, reports: [...hub, ...(local.reports ?? [])].sort((x, y) => y.at - x.at) } satisfies InboxMessages
  }
  const orHub =
    (m: 'archive' | 'remove' | 'restore') =>
    async (...a: unknown[]): Promise<unknown> => {
      try {
        return await handlers[`inbox:${m}`]!(...a)
      } catch (e) {
        if (!client.missionsOn() || !(e instanceof Error) || e.message !== MESSAGE_NOT_FOUND) throw e
        return client.nightshift(m, a)
      }
    }
  out['inbox:archive'] = orHub('archive')
  out['inbox:remove'] = orHub('remove')
  out['inbox:restore'] = orHub('restore')
  return out
}
