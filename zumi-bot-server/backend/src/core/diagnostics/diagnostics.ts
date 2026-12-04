import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { parseCliVersion, type CliInfo, type DiagnosticsReport, type DiagnosticsServers } from '@zumibot/shared/diagnostics'
import type { Loadout } from '@zumibot/shared/extensions'
import { writeFileAtomic } from '../fsutil'

const VERSION_TIMEOUT_MS = 10_000
const SIZE_TTL_MS = 60_000
const WALK_PARALLEL = 16
const ACK_FILE = 'diagnostics.json'
const SERVERS_FAILED = 'Claude Code could not list its MCP servers. Try again, or open Settings › Claude Code.'

export interface DiagnosticsDeps {
  dataDir: string
  home: string
  locateClaude(): Promise<string | null>
  locateCodex(): Promise<string | null>
  /** `<bin> --version`'s stdout; rejects on a failed or slow run. */
  version(bin: string): Promise<string>
  loadout(folder: string, refresh: boolean): Promise<Pick<Loadout, 'servers' | 'errors'>>
  statfs(path: string): Promise<{ bavail: number; blocks: number; bsize: number }>
  /** Bytes under a folder; links are not followed. */
  folderBytes(path: string): Promise<number>
  serverUptimeSec(): number
  hostUptimeSec(): number
  now(): number
}

export interface Diagnostics {
  report(): Promise<DiagnosticsReport>
  servers(refresh: boolean): Promise<DiagnosticsServers>
  /** Marks the e2e suite and the sandbox probe as run against the Claude Code version found now; returns it. */
  markChecked(): Promise<string | null>
}

/** `<bin> --version`, with the run env (PATH from the user's shell) and a deadline. */
export function cliVersion(bin: string, env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin, ['--version'], { env, timeout: VERSION_TIMEOUT_MS, maxBuffer: 64 * 1024 }, (err, stdout) =>
      err ? reject(new Error('version failed')) : resolve(String(stdout))
    )
  })
}

/** Sums file sizes under `root` with lstat (a link counts as itself), a few folders at a time; unreadable entries count 0. */
export async function folderBytes(root: string): Promise<number> {
  let total = 0
  const queue: string[] = [root]
  const work = async (): Promise<void> => {
    for (let dir = queue.pop(); dir !== undefined; dir = queue.pop()) {
      let entries: import('node:fs').Dirent[]
      try {
        entries = await fs.readdir(dir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const e of entries) {
        const p = join(dir, e.name)
        if (e.isDirectory()) queue.push(p)
        else {
          try {
            total += (await fs.lstat(p)).size
          } catch {
            /* gone since the listing */
          }
        }
      }
    }
  }
  // Workers drain one shared queue; a worker that finds it empty while others still list folders simply ends early.
  while (queue.length > 0) await Promise.all(Array.from({ length: Math.min(WALK_PARALLEL, queue.length) }, work))
  return total
}

export function createDiagnostics(d: DiagnosticsDeps): Diagnostics {
  const ackPath = join(d.dataDir, ACK_FILE)
  let size: { bytes: number | null; at: number } | null = null
  let sizing: Promise<number | null> | null = null

  const cli = async (locate: () => Promise<string | null>): Promise<CliInfo> => {
    const path = await locate().catch(() => null)
    if (!path) return { path: null, version: null }
    const out = await d.version(path).catch(() => '')
    return { path, version: parseCliVersion(out) }
  }

  // Walking a big data folder takes a while, so one walk serves every tab for a minute.
  const dataBytes = async (): Promise<number | null> => {
    if (size && d.now() - size.at < SIZE_TTL_MS) return size.bytes
    const run = (sizing ??= d
      .folderBytes(d.dataDir)
      .catch(() => null)
      .then((bytes) => {
        size = { bytes, at: d.now() }
        return bytes
      })
      .finally(() => {
        sizing = null
      }))
    return run
  }

  const disk = async (): Promise<DiagnosticsReport['disk']> => {
    try {
      const s = await d.statfs(d.dataDir)
      return { free: s.bavail * s.bsize, total: s.blocks * s.bsize }
    } catch {
      return null
    }
  }

  const readAck = async (): Promise<string | null> => {
    try {
      const raw: unknown = JSON.parse(await fs.readFile(ackPath, 'utf8'))
      const v = (raw as { checkedClaude?: unknown } | null)?.checkedClaude
      return typeof v === 'string' ? v : null
    } catch {
      return null // missing or unreadable: nothing was marked
    }
  }

  return {
    async report() {
      const [claude, codex, bytes, space, checkedClaude] = await Promise.all([
        cli(d.locateClaude),
        cli(d.locateCodex),
        dataBytes(),
        disk(),
        readAck()
      ])
      return {
        claude,
        codex,
        dataDir: d.dataDir,
        dataBytes: bytes,
        disk: space,
        serverUptimeSec: Math.floor(d.serverUptimeSec()),
        hostUptimeSec: Math.floor(d.hostUptimeSec()),
        checkedClaude,
        at: d.now()
      }
    },
    async servers(refresh) {
      try {
        const l = await d.loadout(d.home, refresh)
        if (l.errors.servers) return { servers: [], error: l.errors.servers, at: d.now() }
        return { servers: l.servers.map(({ name, status, source }) => ({ name, status, source })), error: null, at: d.now() }
      } catch {
        return { servers: [], error: SERVERS_FAILED, at: d.now() }
      }
    },
    async markChecked() {
      const { version } = await cli(d.locateClaude)
      if (version === null) throw new Error('Claude Code was not found, or did not report its version.')
      await writeFileAtomic(ackPath, JSON.stringify({ checkedClaude: version }, null, 2), 0o600)
      return version
    }
  }
}
