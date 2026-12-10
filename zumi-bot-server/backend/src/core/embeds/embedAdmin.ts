import { readdir, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import {
  embedScriptTag,
  parseEmbedInput,
  type Embed,
  type EmbedHostStatus,
  type EmbedView,
  type EmbedWarning
} from '@zumibot/shared/embeds'
import { engineOfAgent } from '@zumibot/shared/engine'
import type { AgentSummary } from '@zumibot/shared/types'
import type { EmbedService } from './embedService'
import type { EmbedStore } from './embedStore'

export const NEEDS_VPS = 'Needs a VPS or Tailscale-served server'
export const NEEDS_CLAUDE = 'Website embeds need a Claude agent'
export const BAD_FOLDER = 'Pick a folder that holds only what visitors may read'

export interface EmbedAdminDeps {
  store: Pick<EmbedStore, 'list' | 'get' | 'create' | 'update' | 'remove' | 'rotateKey'>
  service: Pick<EmbedService, 'today' | 'dropQueued'>
  /** The embed's visitor chats, for the delete (which archives them). */
  chats: {
    /** Ids of every chat that belongs to the embed, archived or not. */
    ofEmbed(embedId: string): Promise<string[]>
    /** Stops a turn running on it and archives it (the owner keeps the conversation, visitors lose access). */
    archive(chatId: string): Promise<void>
  }
  log?(line: string): void
  agents: { list(): Promise<AgentSummary[]> }
  mode: 'vps' | 'local'
  /** The server's own address (ZUMIBOT_ORIGIN), the one in the script tag. */
  origin(): string
  /** Dev hook: `http://localhost:<port>` may be an origin. */
  httpLocalhost(): boolean
  /** True once a public embed request arrived with no visitor address behind the proxy. */
  noProxyIp(): boolean
  /** Places an embed's folder must never be, or hold: everything private ZumiBot keeps. */
  paths: PrivatePaths
}

const hostOf = (origin: string): string => {
  try {
    return new URL(origin).hostname.toLowerCase()
  } catch {
    return ''
  }
}

const inside = (path: string, root: string): boolean => {
  const r = relative(root, path)
  // A child named `..x` is inside; only `..` itself, or `../…`, climbs out.
  return r === '' || (r !== '..' && !r.startsWith('..' + sep) && !isAbsolute(r))
}

/** How many entries the link scan reads: a huge folder is not walked for a note. */
const LINK_SCAN_MAX = 5000

/**
 * True when the folder holds a symlink, looking at most LINK_SCAN_MAX entries deep and wide, breadth first and never into a link.
 * The file guard holds `Read` by real path, but `Grep` and `Glob` can follow a link out of the folder: Settings says so.
 */
export async function holdsSymlink(root: string): Promise<boolean> {
  const queue = [root]
  let seen = 0
  while (queue.length > 0) {
    const dir = queue.shift()!
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const e of entries) {
      if (e.isSymbolicLink()) return true
      if (e.isDirectory()) queue.push(join(dir, e.name))
      if (++seen >= LINK_SCAN_MAX) return false
    }
  }
  return false
}

/** The real path of an existing one; a place that is not there yet is compared as written. */
const real = (p: string): Promise<string> => realpath(p).catch(() => resolve(p))

/** Places an embed's folder must never be, or hold: everything private ZumiBot keeps, and the user's home. */
export interface PrivatePaths {
  home: string
  dataDir: string
  keyDir: string
  claudeDir: string
}

/**
 * True when `path` (a real path) is a place visitors must never be given: `/`, home or any parent of home (a parent holds every
 * user's home, `.ssh` included), or anything that holds or sits in the data, vault key or Claude config folder. Checked when an
 * embed is saved and again every turn, since a link can be retargeted and embeds.json restored from another machine.
 */
export async function isPrivateFolder(path: string, paths: PrivatePaths): Promise<boolean> {
  // A drive root on Windows is not a parent of home when home sits on another drive.
  if (path === parse(path).root) return true
  const homeReal = await real(paths.home)
  if (inside(homeReal, path)) return true
  for (const p of await Promise.all([paths.dataDir, paths.keyDir, paths.claudeDir].map(real)))
    if (inside(path, p) || inside(p, path)) return true
  return false
}

/**
 * The owner's side of website embeds (Settings › Website): the checks only the server can make before an embed is saved, and the
 * view the page lists. The store keeps the data; the service judges the visitors.
 */
export class EmbedAdmin {
  constructor(private readonly d: EmbedAdminDeps) {}

  async list(): Promise<EmbedView[]> {
    return Promise.all(this.d.store.list().map((e) => this.view(e)))
  }

  /** `id` null makes a new embed. Everything is checked before anything is written. */
  async save(id: string | null, raw: unknown): Promise<EmbedView> {
    const input = parseEmbedInput(raw, { httpLocalhost: this.d.httpLocalhost() })
    if (this.d.mode !== 'vps') throw new Error(NEEDS_VPS)
    // Also what guards turning an embed on again after its agent was deleted: `update` clears `agentMissing`.
    await this.checkAgent(input.agent)
    await this.checkFolder(input.folder)
    const saved = id === null ? await this.d.store.create(input) : await this.d.store.update(id, input)
    return this.view(saved)
  }

  /**
   * Deletes the embed and archives its chats: the owner keeps the conversations, and no queued message of one starts a turn.
   * One chat that cannot be archived is logged and left; it never keeps the embed from going.
   */
  async remove(id: string): Promise<void> {
    if (this.d.store.get(id)) {
      for (const chatId of await this.d.chats.ofEmbed(id)) {
        try {
          await this.d.service.dropQueued(chatId, true)
          await this.d.chats.archive(chatId)
        } catch (err) {
          // Only the code: an fs error names the data folder.
          const code = (err as { code?: unknown } | null)?.code
          ;(this.d.log ?? ((l: string) => console.error(l)))(`embed chat not archived: ${typeof code === 'string' ? code : 'error'}`)
        }
      }
    }
    await this.d.store.remove(id)
  }

  async rotateKey(id: string): Promise<EmbedView> {
    return this.view(await this.d.store.rotateKey(id))
  }

  async status(): Promise<EmbedHostStatus> {
    if (this.d.mode !== 'vps') return { mode: 'local', origin: null, warnings: [] }
    const origin = this.d.origin()
    const host = hostOf(origin)
    const warnings: EmbedWarning[] = []
    // Visitors reach a tailnet name only through Tailscale Funnel.
    if (host.endsWith('.ts.net')) warnings.push('tailnet')
    // Caddy's `tls internal` is the only way an install gets a certificate for a loopback name: no public CA signs one.
    if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') warnings.push('internalTls')
    if (this.d.noProxyIp()) warnings.push('noProxyIp')
    return { mode: 'vps', origin, warnings }
  }

  private async view(e: Embed): Promise<EmbedView> {
    const today = await this.d.service.today(e.id)
    return {
      ...e,
      scriptTag: embedScriptTag(this.d.origin(), e.publicKey),
      spentTodayUsd: today.spentUsd,
      trippedToday: today.tripped,
      ...((await holdsSymlink(e.folder)) ? { linkedFolder: true as const } : {})
    }
  }

  private async checkAgent(name: string): Promise<void> {
    const a = (await this.d.agents.list()).find((x) => x.name === name)
    // The built-in assistant manages ZumiBot itself: never one a stranger talks to.
    if (!a || a.error !== null || a.builtIn || engineOfAgent(a) !== 'claude') throw new Error(NEEDS_CLAUDE)
  }

  /** The folder is the only thing visitors' questions can reach: it exists, and is not a place that holds ZumiBot's own data. */
  private async checkFolder(folder: string): Promise<void> {
    let path: string
    try {
      path = await realpath(folder)
    } catch {
      throw new Error('That folder does not exist')
    }
    if (!(await stat(path)).isDirectory()) throw new Error('That path is not a folder')
    if (await isPrivateFolder(path, this.d.paths)) throw new Error(BAD_FOLDER)
  }
}
