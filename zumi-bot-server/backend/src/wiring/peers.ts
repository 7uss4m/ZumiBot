import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentStore } from '../core/agents/agentStore'
import type { AgentAsks } from '../core/asks/askService'
import type { AuditService } from '../core/audit/auditService'
import type { IsolationService } from '../core/isolation/isolationService'
import { auditedPeerRuns, type PeerAuditEvent } from '../core/peers/peerAudit'
import { PeerAskRegistry } from '../core/peers/peerAsks'
import { PeerClient } from '../core/peers/peerClient'
import { PeerStore, type Sealer } from '../core/peers/peerStore'
import { createLimiter } from '../auth/rateLimit'
import { createPeerHandler, type PeerHandlerDeps } from '../http/peer'
import { createPeerTeleport } from '../http/peerTeleport'
import type { TeleportOwner } from '../core/teleport/owner'
import type { Engine } from '@zumibot/shared/engine'
import type { WiringContext } from './context'

export interface PeersNeeds {
  vault: Sealer
  agents: Pick<AgentStore, 'list'>
  audit: Pick<AuditService, 'record'>
  isolation: Pick<IsolationService, 'levelOf'>
  engineOf(agent: string): Promise<Engine>
  permissionMode: string
  // Late: the asks service is built after this (it takes `peerOwner` from here), and a call comes long after both exist.
  asks: () => Pick<AgentAsks, 'runForPeer' | 'sideForPeer'>
  // The hub's board routes (docs/architecture/hub.md), for paired servers marked mine.
  hub?: PeerHandlerDeps['hub']
  // Late for the same reason; null until its records are read back.
  teleport: () => TeleportOwner | null
}

const AGENTS_REFRESH_MS = 30 * 60_000

/**
 * Peer asks (docs/architecture/peer-asks.md), the owner side: the paired-servers file, the registry of running asks and
 * the `/api/peer/` handler. Only a `vps` server is an owner; a Local one answers every peer route with a 404.
 */
export async function wirePeers(ctx: Pick<WiringContext, 'config' | 'dataDir' | 'now' | 'undo'>, needs: PeersNeeds) {
  const { dataDir } = ctx
  const mode = ctx.config.mode
  const peers = new PeerStore({ file: join(dataDir, 'peers.json'), vault: needs.vault, ownerAllowed: mode === 'vps' })
  // Before the first call: `secrets()` and `exposedAgents()` answer from memory.
  await peers.load()
  // A new start has a new id, so an asker whose ask vanished with the old process learns of the restart.
  const bootId = randomUUID()
  const record = (e: PeerAuditEvent): void => {
    void (async () => {
      await needs.audit.record({
        ts: ctx.now(),
        durationMs: null,
        chatId: e.chatId,
        itemId: null,
        turnId: null,
        agent: e.agent,
        subagent: null,
        parentToolUseId: null,
        engine: await needs.engineOf(e.agent),
        runKind: 'asked',
        mode: needs.permissionMode,
        isolation: needs.isolation.levelOf(e.agent),
        tool: e.kind === 'ask' ? 'PeerAsk' : 'PeerSideAsk',
        input: { peer: e.peer.id, label: e.peer.label },
        inputCut: null,
        decision: { kind: 'allowedByZumiBot', why: 'ask' },
        outcome: 'ok',
        error: null
      })
    })().catch((err) => console.error('peer audit record not written:', (err as { code?: unknown } | null)?.code ?? 'error'))
  }
  // The asks service is late-bound (built after this), so the wrapper resolves it per call.
  const runs = auditedPeerRuns(
    {
      runForPeer: (...a) => needs.asks().runForPeer(...a),
      sideForPeer: (...a) => needs.asks().sideForPeer(...a)
    },
    record
  )
  const registry = new PeerAskRegistry({ ...runs, bootId })
  // A revoked peer's running asks stop at once.
  peers.onInboundRemoved((id) => registry.stopPeer(id))
  let refresher: NodeJS.Timeout | undefined
  // A refresh in flight must not call a peer or write the peers file after shutdown: its request is aborted and its
  // answer, should one race the abort, is dropped by the client before any store write.
  const shutdown = new AbortController()
  ctx.undo.push('peers', async () => {
    shutdown.abort()
    clearInterval(refresher)
    registry.close()
    await peers.flush()
  })
  // The scratch folder a peer's chat starts in: its own, never one of the user's projects.
  const peerOwner = {
    countAsk: (id: string) => peers.countAsk(id),
    serverId: () => peers.serverId(),
    freshFolder: async (): Promise<string> => {
      const root = join(dataDir, 'peer-chats')
      await mkdir(root, { recursive: true, mode: 0o700 })
      const dir = join(root, randomUUID())
      await mkdir(dir, { mode: 0o700 })
      return dir
    }
  }
  const peerHandler = createPeerHandler({
    store: peers,
    registry,
    bootId,
    agents: () => needs.agents.list(),
    mode,
    ...(needs.hub ? { hub: needs.hub } : {}),
    // Its own instance: peer failures never count against a login, nor a webhook secret.
    limiter: createLimiter({ now: Date.now }),
    teleport: createPeerTeleport({
      owner: needs.teleport,
      ready: () => needs.teleport() !== null,
      log: (line) => console.error(line)
    })
  })
  // What this server calls itself when it pairs: the first label of its own host, or a plain default (Local mode has no
  // public name). The owner turns it into a handle label for us.
  const ownLabel = async (): Promise<string> => {
    try {
      return new URL(ctx.config.origin).hostname.split('.')[0] || 'zumibot'
    } catch {
      return 'zumibot'
    }
  }
  const client = new PeerClient({ store: peers, ownServerId: () => peers.serverId(), ownLabel, now: ctx.now, shutdown: shutdown.signal })
  // The roster in an agent's prompt lists each paired server's agents, so their lists are kept fresh: at start and every 30 minutes.
  // Not awaited and never fatal: a server that does not answer keeps its last list (`agents` marks it unreachable).
  const refresh = (): void => {
    void (async () => {
      for (const p of await peers.outbound()) {
        if (shutdown.signal.aborted) return
        await client.agents(p.id).catch(() => null)
      }
    })().catch(() => undefined)
  }
  refresh()
  refresher = setInterval(refresh, AGENTS_REFRESH_MS)
  refresher.unref()
  return { peers, registry, peerOwner, peerHandler, client, bootId }
}
