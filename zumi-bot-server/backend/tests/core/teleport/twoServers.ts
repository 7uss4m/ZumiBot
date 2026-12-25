import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TeleportProgress } from '@zumibot/shared/teleport'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import { createLimiter } from '../../../src/auth/rateLimit'
import { makeGit } from '../../../src/core/git/git'
import { WorktreeService } from '../../../src/core/git/worktrees'
import { PeerAskRegistry } from '../../../src/core/peers/peerAsks'
import { PeerClient } from '../../../src/core/peers/peerClient'
import { PeerStore } from '../../../src/core/peers/peerStore'
import { ChatStore } from '../../../src/core/store/chatStore'
import { Courier } from '../../../src/core/teleport/courier'
import { TeleportDriver } from '../../../src/core/teleport/driver'
import { FolderCapture } from '../../../src/core/teleport/folder'
import { TeleportOwner } from '../../../src/core/teleport/owner'
import { FolderPlacer } from '../../../src/core/teleport/place'
import { TeleportService } from '../../../src/core/teleport/teleportService'
import { Transfers } from '../../../src/core/teleport/transfers'
import { createPeerHandler } from '../../../src/http/peer'
import { createPeerTeleport } from '../../../src/http/peerTeleport'
import { isolatedGitEnv } from '../../support/gitEnv'

export const git = makeGit(() => ({
  ...isolatedGitEnv(),
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid'
}))

const vault = {
  sealExtra: async (_i: string, _a: number, body: unknown) => JSON.stringify(body),
  openExtra: (_i: string, _a: number, sealed: string): unknown => JSON.parse(sealed)
}

/** Called before a request leaves ('before') and once its answer is in ('after'); true loses it. */
export type Fault = (when: 'before' | 'after', method: string, route: string) => boolean | Promise<boolean>

/** One machine: its own home, data, claude and git folders, with a peer endpoint on loopback. */
export class Machine {
  store!: ChatStore
  peers!: PeerStore
  transfers!: Transfers
  service!: TeleportService
  driver!: TeleportDriver
  owner!: TeleportOwner
  courier!: Courier
  progress: TeleportProgress[] = []
  logs: string[] = []
  audits: string[] = []
  ended: string[] = []
  fault: Fault = () => false
  clock = 0
  private http: Server | null = null
  port = 0

  private constructor(
    readonly name: string,
    readonly dir: string
  ) {}

  static async make(name: string): Promise<Machine> {
    const m = new Machine(name, await realpath(await mkdtemp(join(tmpdir(), `teleport-${name}-`))))
    await mkdir(m.home)
    await mkdir(m.data)
    await m.start()
    return m
  }

  get home(): string {
    return join(this.dir, 'home')
  }
  get data(): string {
    return join(this.dir, 'data')
  }
  get claude(): string {
    return join(this.dir, 'claude')
  }

  async start(): Promise<void> {
    const now = (): number => Date.now() + this.clock
    this.store = new ChatStore(this.data, now)
    this.peers = new PeerStore({ file: join(this.data, 'peers.json'), vault, ownerAllowed: true })
    await this.peers.load()
    const tmp = join(this.data, 'teleport')
    this.transfers = new Transfers({ dir: tmp, now, log: (l) => this.logs.push(l), free: async () => 1e13 })
    const capture = new FolderCapture({ git, tmp })
    const hex = (): string => createHash('sha256').update(randomUUID()).digest('hex').slice(0, 6)
    const worktrees = new WorktreeService({ git, store: this.store, push: () => {}, hex, log: () => {} })
    this.courier = new Courier({
      store: this.store,
      queue: {
        exclusive: async (id, fn) => {
          const meta = await this.store.get(id)
          if (!meta || meta.inFlight) throw new Error('Chat is busy')
          return fn(meta)
        }
      },
      files: { dirOf: (id) => join(this.data, 'attachments', id) },
      snapshotsDir: (id) => join(this.data, 'snapshots', id),
      whiteboardFile: (id) => join(this.data, 'whiteboards', `${id}.json`),
      claudeDir: this.claude,
      home: this.home,
      git,
      capture,
      placer: new FolderPlacer({ git, tmp, capture, worktrees }),
      worktrees,
      machine: {
        agent: async () => 'ok',
        engineOf: async () => 'claude',
        cli: async () => 'ok',
        program: async () => true,
        vaultItems: async () => [],
        mcpServers: async () => [],
        skills: async () => []
      },
      transfers: this.transfers,
      sideAtRest: async () => true,
      runs: () => 0,
      endRuns: async (id) => void this.ended.push(id),
      changed: () => {},
      replaced: () => {},
      forget: (id) => this.store.remove(id),
      now,
      hex,
      log: (l) => this.logs.push(l)
    })
    const real = new PeerClient({ store: this.peers, ownServerId: () => this.peers.serverId(), ownLabel: async () => this.name })
    const client: Pick<PeerClient, 'teleport'> = {
      teleport: async (id, o) => {
        if (await this.fault('before', o.method, o.route)) return null
        const r = await real.teleport(id, o)
        return (await this.fault('after', o.method, o.route)) ? null : r
      }
    }
    this.owner = new TeleportOwner({
      courier: this.courier,
      transfers: this.transfers,
      peer: async (id) => (await this.peers.view()).inbound.find((p) => p.id === id && p.mine && p.teleport) ?? null,
      audit: (e) => this.audits.push(e.chatId),
      now,
      log: (l) => this.logs.push(l)
    })
    this.driver = new TeleportDriver({
      courier: this.courier,
      transfers: this.transfers,
      client,
      outbound: () => this.peers.outbound(),
      progress: (e) => this.progress.push(e),
      now,
      log: (l) => this.logs.push(l),
      sleep: (ms, signal) => new Promise((r) => (signal.aborted ? r() : setTimeout(r, Math.min(ms, 20))))
    })
    this.service = new TeleportService({
      courier: this.courier,
      driver: this.driver,
      owner: this.owner,
      transfers: this.transfers,
      peers: async () => ({ outbound: await this.peers.outbound(), inbound: (await this.peers.view()).inbound }),
      log: (l) => this.logs.push(l)
    })
    const handler = createPeerHandler({
      store: this.peers,
      registry: new PeerAskRegistry({
        run: async () => ({ refusal: 'notExposed' }),
        side: async () => ({ refusal: 'notExposed' }),
        bootId: 'b'
      }),
      bootId: 'b',
      agents: async () => [],
      mode: 'vps',
      limiter: createLimiter({ now: Date.now }),
      // The budget is for real speeds; these tests poll far faster.
      now: (() => {
        let t = 0
        return () => (t += 1000)
      })(),
      teleport: createPeerTeleport({ owner: () => this.owner, ready: () => this.service.ready, log: (l) => this.logs.push(l) })
    })
    await this.service.recover()
    this.http = createServer((req, res) => {
      const path = new URL(req.url!, 'http://x').pathname.replace('/api/peer/', '')
      void handler(req, res, path)
    })
    await new Promise<void>((r) => this.http!.listen(this.port, '127.0.0.1', r))
    this.port = (this.http.address() as AddressInfo).port
  }

  /** As a stop of the process, but orderly; `cut` leaves the running work where it stands. */
  async stop(): Promise<void> {
    await this.service.stop()
    await new Promise<void>((r) => {
      this.http?.close(() => r())
      this.http?.closeAllConnections()
    })
    await this.peers.flush()
  }

  async restart(): Promise<void> {
    await this.stop()
    await this.start()
  }

  async remove(): Promise<void> {
    await this.stop()
    await rm(this.dir, { recursive: true, force: true })
  }

  chat(id: string): Promise<ChatMeta | null> {
    return this.store.get(id)
  }
}

/** `from` holds the outbound pairing; both sides allow moves. */
export async function pair(from: Machine, to: Machine): Promise<{ out: string; in: string }> {
  const { code } = await to.peers.invite(`https://owner.test`, { agents: [], auto: false, mine: true })
  const { token, inboundId } = (await to.peers.redeem(code.split('#')[1]!, { serverId: 'a'.repeat(16), label: from.name }))!
  await to.peers.updateInbound(inboundId, { teleport: true })
  await from.peers.addOutbound({
    serverId: 'b'.repeat(16),
    label: to.name,
    url: `http://127.0.0.1:${to.port}`,
    token,
    agents: [],
    mine: true
  })
  return { out: (await from.peers.outbound())[0]!.id, in: inboundId }
}

export const user = (id: string, text: string): ChatItem => ({ type: 'user', id, text, ts: 1 }) as ChatItem

/** A repository at home/<name> on both, and a chat on `on` with a session, whose folder has staged, unstaged, new and ignored work. */
export async function project(on: Machine, other: Machine, name = 'app'): Promise<{ id: string; folder: string; there: string }> {
  const folder = join(on.home, name)
  await mkdir(folder)
  await git(['init', '-b', 'main'], folder)
  await writeFile(join(folder, 'a.txt'), 'one\n')
  await writeFile(join(folder, 'b.txt'), 'one\n')
  await writeFile(join(folder, '.gitignore'), '.env\n')
  await git(['add', '.'], folder)
  await git(['commit', '-m', 'first'], folder)
  const there = join(other.home, name)
  await git(['clone', folder, there], on.dir)
  await writeFile(join(folder, 'a.txt'), 'staged\n')
  await git(['add', 'a.txt'], folder)
  await writeFile(join(folder, 'b.txt'), 'unstaged\n')
  await writeFile(join(folder, 'new.txt'), 'new\n')
  await writeFile(join(folder, '.env'), 'SECRET=1\n')
  const chat = await on.store.create('dev', folder)
  const session = randomUUID()
  const sessions = join(on.claude, 'projects', 'any')
  await mkdir(sessions, { recursive: true })
  await writeFile(join(sessions, `${session}.jsonl`), '{"type":"user"}\n')
  await on.store.update(chat.id, { sessionId: session, title: 'Work' })
  await on.store.saveItems(chat.id, [user('u1', 'hello')])
  return { id: chat.id, folder, there }
}
