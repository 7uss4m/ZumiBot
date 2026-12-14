import { HUB_V, peerAssignee, type HubAppCall, type HubCallBody, type HubMiniAppMethod, type HubRelayedAppCall } from '@zumibot/shared/hub'
import { MINIAPP_ASK_TIMEOUT_MS, type MiniAppPinInput, type PinnedMiniApp } from '@zumibot/shared/miniApps'
import type { InboundPeer } from '../peers/peerStore'
import type { MiniAppStoreLike } from '../miniapps/miniAppStore'
import { hubErrorText } from './hubOwner'

// The hub's side of the Apps for paired servers marked mine (docs/architecture/hub.md). The hub holds every app, its
// saved state and its data feed. Names are the hub's own: an app whose chat is a paired server's has `peer: <label>`,
// its creator `name@<label>`. Bridge calls reach here only for an app whose chat is the hub's.

export interface HubMiniAppsDeps {
  store: Pick<MiniAppStoreLike, 'get' | 'pin' | 'clearRefresh' | 'list' | 'getData' | 'renameAgent'>
  /** One of this server's own `miniapps:*` RPC methods, with its own validators (late: built after this). */
  call(method: string, args: unknown[]): Promise<unknown>
  /** The apps list changed here (every tab, and the paired servers' long-polls). */
  changed(): void
  /** Whether the paired server with that label polls this hub now (so it can take a relayed call). */
  online(label: string): boolean
  /** Wakes the paired servers' long-polls, so a relayed call is taken at once. */
  wake(): void
  newId(): string
}

export const RELAY_OFFLINE = (peer: string): string => `${peer} is not connected: open the app there, or try again when it is on.`
export const RELAY_LATE = (peer: string): string => `${peer} did not answer in time.`
// How long a relayed call waits for its answer: a side question runs a turn there.
const RELAY_MS: Record<HubRelayedAppCall, number> = { readFile: 20_000, confirmAsk: 20_000, ask: MINIAPP_ASK_TIMEOUT_MS + 15_000 }
const RELAY_MAX = 32

interface Relayed {
  call: HubAppCall
  peer: string
  taken: boolean
  done(r: { result?: unknown; error?: string }): void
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
const NAME = /^[A-Za-z0-9_.-]{1,60}$/

export class HubMiniApps {
  private readonly relayed = new Map<string, Relayed>()

  constructor(private readonly d: HubMiniAppsDeps) {}

  /**
   * A bridge call for an app whose chat is the paired server `peer`'s: held here until that server's next pull takes it
   * (`calls`) and answers (`answer`). Refused at once while it is not connected; a late answer is an error.
   */
  relay(peer: string, method: HubRelayedAppCall, arg: Record<string, unknown>): Promise<unknown> {
    if (!this.d.online(peer)) return Promise.reject(new Error(RELAY_OFFLINE(peer)))
    if (this.relayed.size >= RELAY_MAX) return Promise.reject(new Error('Too many app calls are waiting. Try again soon.'))
    const id = this.d.newId()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.relayed.delete(id)
        reject(new Error(RELAY_LATE(peer)))
      }, RELAY_MS[method])
      this.relayed.set(id, {
        call: { id, method, arg },
        peer,
        taken: false,
        done: (r) => {
          clearTimeout(timer)
          this.relayed.delete(id)
          if (typeof r.error === 'string') reject(new Error(r.error))
          else resolve(r.result)
        }
      })
      this.d.wake()
    })
  }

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
      case 'adopt':
        return this.adopt(peer, args[0], args[1])
      case 'renameAgent': {
        // The caller's own agent only, in the hub's names.
        const [from, to] = args
        if (typeof from !== 'string' || typeof to !== 'string' || !NAME.test(from) || !NAME.test(to))
          throw new TypeError('names must be agent names')
        await this.d.store.renameAgent(`${from}@${peer.label}`, `${to}@${peer.label}`)
        this.d.changed()
        return undefined
      }
      case 'calls': {
        const out: HubAppCall[] = []
        for (const r of this.relayed.values()) {
          if (r.peer !== peer.label || r.taken) continue
          r.taken = true
          out.push(r.call)
        }
        return out
      }
      case 'answer': {
        const [id, r] = args
        const held = typeof id === 'string' ? this.relayed.get(id) : undefined
        if (!held || held.peer !== peer.label || !isObj(r)) return false
        const error = typeof r.error === 'string' ? r.error.slice(0, 500) : undefined
        held.done(error !== undefined ? { error } : { result: r.result })
        return true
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

  /** One of the caller's own apps, copied in under its id (once: an app already here with that id is returned). */
  private async adopt(peer: InboundPeer, raw: unknown, id: unknown): Promise<PinnedMiniApp> {
    const had = await this.d.store.get(this.id(id))
    if (had && had.peer !== peer.label) throw new Error('An app with that id is already here.')
    return had ?? this.pin(peer, raw, id as string)
  }

  /**
   * An app the caller pins: its chat is the caller's own (`peer` its label) or the hub's, and its creator an agent of
   * that same server. Never a third server's.
   */
  private async pin(peer: InboundPeer, raw: unknown, id?: string): Promise<PinnedMiniApp> {
    if (!isObj(raw)) throw new TypeError('input must be an object')
    const input = raw as Partial<MiniAppPinInput>
    if (input.peer !== undefined && input.peer !== peer.label) throw new Error('That chat is on another server.')
    const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
    const by = isObj(input.createdBy) ? input.createdBy : undefined
    if (by && (typeof by.chatId !== 'string' || typeof by.agent !== 'string')) throw new TypeError('createdBy is not valid')
    if (by && (peerAssignee(by.agent)?.label ?? undefined) !== input.peer) throw new Error(`${by.agent} is on another server.`)
    const app = await this.d.store.pin(
      {
        title: String(input.title ?? ''),
        format: input.format as MiniAppPinInput['format'],
        code: String(input.code ?? ''),
        chatId: str(input.chatId),
        messageId: str(input.messageId),
        cwd: str(input.cwd),
        ...(by ? { createdBy: { chatId: by.chatId, agent: by.agent } } : {}),
        ...(input.peer && input.chatId ? { peer: input.peer } : {})
      },
      id
    )
    this.d.changed()
    return app
  }
}
