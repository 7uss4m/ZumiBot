import { PEER_CAPS, PEER_DAILY_CAP_MAX, exposableAgentNames, isPeerLabel, normalizePeerLabel, type PeersView } from '@zumibot/shared/peers'
import { PeerStoreError } from '../../core/peers/peerStore'
import { bool, str, strMax, strings } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type PeersHandlerDeps = Pick<HandlerDeps, 'peerAdmin' | 'agents'>

// Fixed sentences: what a refusal says never holds a token, a code or a store message.
const TEXT = {
  unavailable: 'Paired servers are not available on this server',
  localOnly: "This server can't be asked: it runs on this computer only",
  invites: 'Too many pair codes are waiting. Use one or wait for it to expire.',
  peers: `This server already has ${PEER_CAPS.peers} paired servers, the most it allows. Remove one first.`,
  label: `That label is taken or not valid. Use ${PEER_CAPS.labelMax} or fewer lowercase letters, digits and dashes.`,
  permission: 'Only a server marked as mine can move chats.',
  unknown: 'That server is not paired any more.',
  pairFailed: "Couldn't pair with that server.",
  id: 'id must be 1 to 64 characters',
  other: 'Something went wrong; try again.'
}

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** The object's keys must be among `allowed` (and `required` ones present): an unknown key is a bug or an attack, never ignored. */
function shape(v: unknown, what: string, allowed: readonly string[], required: readonly string[] = []): Record<string, unknown> {
  if (!isRec(v)) throw new TypeError(`${what} must be an object`)
  for (const k of Object.keys(v)) if (!allowed.includes(k)) throw new TypeError(`${what} has an unknown field`)
  for (const k of required) if (!(k in v)) throw new TypeError(`${what} needs ${k}`)
  return v
}

function peerId(v: unknown): string {
  const id = str(v, 'id')
  if (id.length < 1 || id.length > 64) throw new TypeError(TEXT.id)
  return id
}

function dailyCap(v: unknown): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > PEER_DAILY_CAP_MAX)
    throw new TypeError(`dailyCap must be a whole number from 1 to ${PEER_DAILY_CAP_MAX}`)
  return v
}

function label(v: unknown): string {
  const l = str(v, 'label')
  if (!isPeerLabel(l)) throw new Error(TEXT.label)
  return l
}

// What a pasted code or label may be at most: a longer one is no pair code, so nothing reads it.
const CODE_MAX = 600
const LABEL_RAW_MAX = 60

/** A store refusal as its fixed sentence; any other error says nothing of itself (it could hold a path or an address). */
function refusal(e: unknown): never {
  throw new Error(e instanceof PeerStoreError ? TEXT[e.code] : TEXT.other)
}

/** The peers:* RPC methods: Settings › Peers. Only the user, from Settings, pairs, changes or removes a server. */
export function createPeersHandlers(d: PeersHandlerDeps): AreaHandlers {
  const admin = () => {
    if (!d.peerAdmin) throw new Error(TEXT.unavailable)
    return d.peerAdmin
  }
  // The server's own list, never the page's: a name that is not an exposable agent never reaches a peer.
  const exposable = async (names: string[]): Promise<string[]> => {
    const ok = new Set(exposableAgentNames(await d.agents.list()))
    return [...new Set(names)].filter((n) => ok.has(n))
  }
  const push = async (a: ReturnType<typeof admin>): Promise<PeersView> => {
    const v = await a.store.view()
    a.changed(v)
    return v
  }
  return {
    'peers:list': async () => admin().store.view(),
    'peers:invite': async (o) => {
      const body = shape(o, 'invite', ['agents', 'auto', 'mine'], ['agents', 'auto', 'mine'])
      const agents = strings(body.agents, 'agents')
      const auto = bool(body.auto, 'auto')
      const mine = bool(body.mine, 'mine')
      const a = admin()
      if (!(await a.store.view()).ownerAllowed) throw new Error(TEXT.localOnly)
      try {
        const out = await a.store.invite(a.origin(), { agents: await exposable(agents), auto, mine })
        // The view tells the other tabs a code is waiting; the code itself goes back to this call only.
        await push(a)
        return out
      } catch (e) {
        return refusal(e)
      }
    },
    'peers:add': async (code, rawLabel, mine) => {
      const c = strMax(code, 'code', CODE_MAX)
      const l = normalizePeerLabel(strMax(rawLabel, 'label', LABEL_RAW_MAX))
      const m = bool(mine, 'mine')
      const a = admin()
      let r: { ok: true } | { error: string }
      try {
        r = await a.client.pair(c, l, m)
      } catch {
        // Nothing of the failure is shown: it could name the code or the address.
        return { error: TEXT.pairFailed }
      }
      if ('error' in r) return r
      const added = (await a.store.outbound()).find((p) => p.label === l)
      // Its list is fresh at once, so the roster shows the agents; a failure leaves the list pairing brought.
      if (added)
        void a.client
          .agents(added.id)
          .then(
            () => push(a),
            () => undefined
          )
          .catch(() => undefined)
      await push(a)
      return r
    },
    'peers:updateInbound': async (id, patch) => {
      const pid = peerId(id)
      const p = shape(patch, 'patch', ['label', 'mine', 'teleport', 'agents', 'auto', 'sendWithoutOk', 'dailyCap'])
      const out: Parameters<ReturnType<typeof admin>['store']['updateInbound']>[1] = {}
      if ('label' in p) out.label = label(p.label)
      if ('mine' in p) out.mine = bool(p.mine, 'mine')
      if ('teleport' in p) out.teleport = bool(p.teleport, 'teleport')
      if ('agents' in p) out.agents = await exposable(strings(p.agents, 'agents'))
      if ('auto' in p) out.auto = bool(p.auto, 'auto')
      if ('sendWithoutOk' in p) out.sendWithoutOk = bool(p.sendWithoutOk, 'sendWithoutOk')
      if ('dailyCap' in p) out.dailyCap = dailyCap(p.dailyCap)
      const a = admin()
      let found: boolean
      try {
        found = await a.store.updateInbound(pid, out)
      } catch (e) {
        return refusal(e)
      }
      if (!found) throw new Error(TEXT.unknown)
      return push(a)
    },
    'peers:updateOutbound': async (id, patch) => {
      const pid = peerId(id)
      const p = shape(patch, 'patch', ['label', 'mine', 'teleport'])
      const out: { label?: string; mine?: boolean; teleport?: boolean } = {}
      if ('label' in p) out.label = label(p.label)
      if ('mine' in p) out.mine = bool(p.mine, 'mine')
      if ('teleport' in p) out.teleport = bool(p.teleport, 'teleport')
      const a = admin()
      let found: boolean
      try {
        found = await a.store.updateOutbound(pid, out)
      } catch (e) {
        return refusal(e)
      }
      if (!found) throw new Error(TEXT.unknown)
      return push(a)
    },
    // The store's removal hook stops the peer's running asks (wiring/peers.ts), so nothing here stops them a second time.
    'peers:removeInbound': async (id) => {
      const pid = peerId(id)
      const a = admin()
      await a.store.removeInbound(pid)
      return push(a)
    },
    'peers:removeOutbound': async (id) => {
      const pid = peerId(id)
      const a = admin()
      await a.store.removeOutbound(pid)
      return push(a)
    },
    'peers:refresh': async (id) => {
      const pid = peerId(id)
      const a = admin()
      await a.client.agents(pid).catch(() => null)
      return push(a)
    }
  }
}
