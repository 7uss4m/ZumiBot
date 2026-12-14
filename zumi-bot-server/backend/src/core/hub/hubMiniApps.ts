import { HUB_V, peerAssignee, type HubCallBody, type HubMiniAppMethod } from '@zumibot/shared/hub'
import type { MiniAppPinInput, PinnedMiniApp } from '@zumibot/shared/miniApps'
import type { InboundPeer } from '../peers/peerStore'
import type { MiniAppStoreLike } from '../miniapps/miniAppStore'
import { hubErrorText } from './hubOwner'

// The hub's side of the Apps for paired servers marked mine (docs/architecture/hub.md). The hub holds every app, its
// saved state and its data feed. Names are the hub's own: an app whose chat is a paired server's has `peer: <label>`,
// its creator `name@<label>`. Bridge calls reach here only for an app whose chat is the hub's.

export interface HubMiniAppsDeps {
  store: Pick<MiniAppStoreLike, 'get' | 'pin' | 'clearRefresh' | 'list' | 'getData'>
  /** One of this server's own `miniapps:*` RPC methods, with its own validators (late: built after this). */
  call(method: string, args: unknown[]): Promise<unknown>
  /** The apps list changed here (every tab, and the paired servers' long-polls). */
  changed(): void
}

// The app fields a paired server may change; its chat, folder and refresh binding are the hub's to keep.
const UPDATE_KEYS = new Set(['title', 'format', 'code', 'trust', 'refreshHow', 'lastOpenedAt'])
// The `miniapps:*` method each passed-through operation is.
const RPC: Partial<Record<HubMiniAppMethod, string>> = {
  list: 'miniapps:list',
  reconcile: 'miniapps:list',
  update: 'miniapps:update',
  remove: 'miniapps:remove',
  setError: 'miniapps:reportError',
  getState: 'miniapps:getState',
  setState: 'miniapps:setState',
  getData: 'miniapps:getData',
  setData: 'miniapps:setData',
  setRefresh: 'miniapps:setRefresh',
  refreshNow: 'miniapps:refreshNow',
  readFile: 'miniapps:readFile',
  sendPrompt: 'miniapps:sendPrompt',
  runWorkflow: 'miniapps:runWorkflow',
  confirmAsk: 'miniapps:confirmAsk',
  ask: 'miniapps:ask'
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/

export class HubMiniApps {
  constructor(private readonly d: HubMiniAppsDeps) {}

  async call(peer: InboundPeer, body: HubCallBody<HubMiniAppMethod>): Promise<{ v: number; result?: unknown; error?: string }> {
    try {
      const result = await this.run(peer, body.method, body.args)
      return { v: HUB_V, ...(result === undefined ? {} : { result }) }
    } catch (e) {
      return { v: HUB_V, error: hubErrorText(e) }
    }
  }

  private async run(peer: InboundPeer, method: HubMiniAppMethod, args: unknown[]): Promise<unknown> {
    switch (method) {
      case 'get':
        return this.d.store.get(this.id(args[0]))
      case 'pin':
        return this.pin(peer, args[0])
      case 'clearRefresh': {
        const app = await this.d.store.clearRefresh(this.id(args[0]))
        this.d.changed()
        return app
      }
      case 'dataTimes': {
        const out: Record<string, number | null> = {}
        for (const a of await this.d.store.list()) out[a.id] = (await this.d.store.getData(a.id))?.updatedAt ?? null
        return out
      }
      case 'update': {
        if (!isObj(args[1])) throw new TypeError('patch must be an object')
        const patch = Object.fromEntries(Object.entries(args[1]).filter(([k]) => UPDATE_KEYS.has(k)))
        return this.d.call('miniapps:update', [args[0], patch])
      }
      default:
        return this.d.call(RPC[method]!, args)
    }
  }

  private id(v: unknown): string {
    if (typeof v !== 'string' || !SAFE_ID.test(v)) throw new TypeError('id must be a valid mini-app id')
    return v
  }

  /**
   * An app the caller pins: its chat is the caller's own (`peer` its label) or the hub's, and its creator an agent of
   * that same server. Never a third server's.
   */
  private async pin(peer: InboundPeer, raw: unknown): Promise<PinnedMiniApp> {
    if (!isObj(raw)) throw new TypeError('input must be an object')
    const input = raw as Partial<MiniAppPinInput>
    if (input.peer !== undefined && input.peer !== peer.label) throw new Error('That chat is on another server.')
    const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
    const by = isObj(input.createdBy) ? input.createdBy : undefined
    if (by && (typeof by.chatId !== 'string' || typeof by.agent !== 'string')) throw new TypeError('createdBy is not valid')
    if (by && (peerAssignee(by.agent)?.label ?? undefined) !== input.peer) throw new Error(`${by.agent} is on another server.`)
    const app = await this.d.store.pin({
      title: String(input.title ?? ''),
      format: input.format as MiniAppPinInput['format'],
      code: String(input.code ?? ''),
      chatId: str(input.chatId),
      messageId: str(input.messageId),
      cwd: str(input.cwd),
      ...(by ? { createdBy: { chatId: by.chatId, agent: by.agent } } : {}),
      ...(input.peer && input.chatId ? { peer: input.peer } : {})
    })
    this.d.changed()
    return app
  }
}
