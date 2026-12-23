import { existsSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { chatEngine, type Engine } from '@zumibot/shared/engine'
import type { ClaudeAccount, ChatPush } from '@zumibot/shared/types'
import type { AgentStore } from '../core/agents/agentStore'
import type { AttachmentStore } from '../core/attachments/attachmentStore'
import type { AuditService } from '../core/audit/auditService'
import type { TaskQueue } from '../core/chat/taskQueue'
import type { ExtensionsService } from '../core/extensions/extensionsService'
import type { IsolationService } from '../core/isolation/isolationService'
import type { Git } from '../core/git/git'
import type { WorktreeService } from '../core/git/worktrees'
import { which } from '../core/isolation/containerSupport'
import type { PeerClient } from '../core/peers/peerClient'
import type { PeerStore } from '../core/peers/peerStore'
import type { ProcessService } from '../core/processes/processService'
import type { ChatStore } from '../core/store/chatStore'
import { Courier } from '../core/teleport/courier'
import { TeleportDriver } from '../core/teleport/driver'
import { FolderCapture } from '../core/teleport/folder'
import { TeleportOwner } from '../core/teleport/owner'
import { FolderPlacer } from '../core/teleport/place'
import { TeleportService } from '../core/teleport/teleportService'
import { Transfers } from '../core/teleport/transfers'
import type { TerminalService } from '../core/terminals/terminalService'
import type { VaultStore } from '../core/vault/vaultStore'
import type { WiringContext } from './context'
import type { RunEnv } from './engines'

export interface TeleportNeeds {
  chats: ChatStore
  tasks: TaskQueue
  agents: Pick<AgentStore, 'list'>
  files: Pick<AttachmentStore, 'dirOf'>
  git: Git
  worktrees: WorktreeService
  processes: Pick<ProcessService, 'list' | 'endChat'>
  terminals: Pick<TerminalService, 'runningByChat' | 'endChat'>
  extensions: Pick<ExtensionsService, 'loadout'>
  vault: Pick<VaultStore, 'grantedTo'>
  peers: PeerStore
  client: PeerClient
  audit: Pick<AuditService, 'record'>
  isolation: Pick<IsolationService, 'levelOf'>
  runEnv: Pick<RunEnv, 'env' | 'ready'>
  locate: Partial<Record<Engine, () => Promise<unknown>>>
  account(): Promise<ClaudeAccount>
  permissionMode: string
  push(p: ChatPush): void
  sideAtRest(chatId: string): Promise<boolean>
  /** What other services hold in memory of a chat whose files were just replaced. */
  reload(chatId: string): void
}

// A loadout asks the CLI: on a cold start it takes seconds, and a check must not wait for it for long.
const LOADOUT_MS = 15_000

/** Teleport (docs/architecture/teleport.md): moving a chat to a paired server and back. */
export function wireTeleport(ctx: Pick<WiringContext, 'dataDir' | 'home' | 'claudeDir' | 'now' | 'broadcast'>, n: TeleportNeeds) {
  const log = (line: string): void => console.error(line)
  const dir = join(ctx.dataDir, 'teleport')
  const capture = new FolderCapture({ git: n.git, tmp: dir })
  const transfers = new Transfers({ dir, now: ctx.now, log })
  const within = async <T>(ms: number, p: Promise<T>): Promise<T | null> => {
    let timer: NodeJS.Timeout | undefined
    try {
      return await Promise.race([p.catch(() => null), new Promise<null>((r) => (timer = setTimeout(() => r(null), ms)))])
    } finally {
      clearTimeout(timer)
    }
  }
  const loadout = (agent: string, folder: string) => within(LOADOUT_MS, n.extensions.loadout(folder, agent, false))
  const courier = new Courier({
    store: n.chats,
    queue: n.tasks,
    files: n.files,
    snapshotsDir: (id) => join(ctx.dataDir, 'file-snapshots', id),
    whiteboardFile: (id) => join(ctx.dataDir, 'whiteboards', `${id}.json`),
    claudeDir: ctx.claudeDir,
    home: ctx.home,
    git: n.git,
    capture,
    placer: new FolderPlacer({ git: n.git, tmp: dir, capture, worktrees: n.worktrees }),
    worktrees: n.worktrees,
    machine: {
      agent: async (name) => {
        const a = (await n.agents.list()).find((x) => x.name === name)
        return !a ? 'missing' : a.error === null ? 'ok' : 'broken'
      },
      engineOf: async (chat) => chatEngine(chat, await n.agents.list()),
      cli: async (engine) => {
        const find = n.locate[engine as Engine]
        if (!find) return 'ok'
        if (!(await find().catch(() => null))) return 'missing'
        if (engine !== 'claude') return 'ok'
        const env = n.runEnv.env()
        if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || env.CLAUDE_CODE_OAUTH_TOKEN) return 'ok'
        const a = await n.account().catch(() => null)
        return a && a.email === null && a.plan === null ? 'signedOut' : 'ok'
      },
      program: async (name) => {
        // PATH lookups there need PATHEXT; a wrong "missing" is worse than none.
        if (process.platform === 'win32') return true
        await n.runEnv.ready()
        return which(n.runEnv.env().PATH ?? '', existsSync, name) !== null
      },
      vaultItems: async (agent) => n.vault.grantedTo(agent).map((i) => i.name),
      mcpServers: async (agent, folder) => (await loadout(agent, folder))?.servers.map((s) => s.name) ?? null,
      skills: async (agent, folder) => (await loadout(agent, folder))?.skills.filter((s) => s.on).map((s) => s.name) ?? null
    },
    transfers,
    sideAtRest: n.sideAtRest,
    runs: (id) => n.processes.list(id).filter((p) => p.state === 'running').length + (n.terminals.runningByChat()[id] ?? 0),
    endRuns: async (id) => {
      n.terminals.endChat(id, 'archive')
      await n.processes.endChat(id, 'archive').catch(() => log('teleport: ending the processes of a moved chat failed'))
    },
    changed: (meta) => n.push({ chatId: meta.id, kind: 'meta', meta }),
    replaced: (meta, items) => {
      n.reload(meta.id)
      n.push({ chatId: meta.id, kind: 'meta', meta })
      n.push({ chatId: meta.id, kind: 'items', items, clearStreaming: true })
    },
    forget: (id) => n.chats.remove(id),
    now: ctx.now,
    hex: () => randomBytes(3).toString('hex'),
    log
  })

  const inbound = async () => (await n.peers.view()).inbound
  const owner = new TeleportOwner({
    courier,
    transfers,
    peer: async (id) => (await inbound()).find((p) => p.id === id && p.mine && p.teleport) ?? null,
    audit: (e) => {
      void (async () => {
        const chat = await n.chats.get(e.chatId)
        await n.audit.record({
          ts: ctx.now(),
          durationMs: null,
          chatId: e.chatId,
          itemId: null,
          turnId: null,
          agent: e.agent,
          subagent: null,
          parentToolUseId: null,
          engine: chat ? chatEngine(chat, await n.agents.list()) : 'claude',
          runKind: 'asked',
          mode: n.permissionMode,
          isolation: n.isolation.levelOf(e.agent),
          tool: 'PeerTeleport',
          input: { peer: e.peer.id, label: e.peer.label },
          inputCut: null,
          decision: { kind: 'allowedByZumiBot', why: 'ask' },
          outcome: 'ok',
          error: null
        })
      })().catch(() => log('teleport audit record not written'))
    },
    now: ctx.now,
    log
  })
  const driver = new TeleportDriver({
    courier,
    transfers,
    client: n.client,
    outbound: () => n.peers.outbound(),
    progress: (e) => ctx.broadcast({ event: 'teleport:progress', payload: e }),
    now: ctx.now,
    log
  })
  const teleport = new TeleportService({
    courier,
    driver,
    owner,
    transfers,
    peers: async () => ({ outbound: await n.peers.outbound(), inbound: await inbound() }),
    log
  })
  return { teleport, teleportOwner: owner }
}
