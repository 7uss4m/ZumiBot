import { HUB_V, type HubCallBody, type HubNightMethod } from '@zumibot/shared/hub'
import type { NightShift } from '../nightShift/nightShift'
import type { InboundPeer } from '../peers/peerStore'
import { hubErrorText } from './hubOwner'

// The hub's side of Missions for paired servers marked mine (docs/architecture/hub.md): their Night Shift panel and
// Inbox reports are the hub's. The shift runs the hub's own agents only; nothing here names an agent, so no names map.

export interface HubNightShiftDeps {
  /** The hub's Night Shift (late: built after this); null when it has none. */
  night(): Pick<NightShift, 'reports' | 'setArchived' | 'remove' | 'restore'> | null
  /** One of this server's own `nightShift:*` RPC methods, with its own validators. */
  call(method: string, args: unknown[]): Promise<unknown>
  /** The Inbox changed here (every tab, and the paired servers' long-polls). */
  inboxChanged(): void
}

const RPC: Partial<Record<HubNightMethod, string>> = {
  get: 'nightShift:get',
  save: 'nightShift:save',
  startNow: 'nightShift:startNow',
  stop: 'nightShift:stop',
  allowMore: 'nightShift:allowMore',
  retry: 'nightShift:retry'
}
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/

export class HubNightShift {
  constructor(private readonly d: HubNightShiftDeps) {}

  async call(_peer: InboundPeer, body: HubCallBody<HubNightMethod>): Promise<{ v: number; result?: unknown; error?: string }> {
    try {
      const result = await this.run(body.method, body.args)
      return { v: HUB_V, ...(result === undefined ? {} : { result }) }
    } catch (e) {
      return { v: HUB_V, error: hubErrorText(e) }
    }
  }

  private async run(method: HubNightMethod, args: unknown[]): Promise<unknown> {
    const rpc = RPC[method]
    if (rpc) return this.d.call(rpc, args)
    const night = this.d.night()
    if (!night) throw new Error('Night Shift is off')
    if (method === 'reports') return night.reports({ live: true })
    const id = args[0]
    if (typeof id !== 'string' || !SAFE_ID.test(id)) throw new TypeError('id must be a report id')
    if (method === 'archive') {
      if (typeof args[1] !== 'boolean') throw new TypeError('on must be a boolean')
      await night.setArchived(id, args[1])
    } else if (method === 'remove') await night.remove(id)
    else await night.restore(id)
    this.d.inboxChanged()
    return undefined
  }
}
