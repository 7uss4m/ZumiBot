import { execFile } from 'node:child_process'
import { existsSync, promises as fsp, readdirSync, realpathSync, rmSync } from 'node:fs'
import type { Server } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { createNetProxy } from '../isolation/netProxy'

// The system's own lock on a read-only ACP run (`/btw`, Compact, a quiet check). ZumiBot rejects every request such an agent makes,
// but a tool the agent runs in its plan mode without asking never reaches ZumiBot: here it finds the disk read-only, and for an
// engine whose hosts are known, no network but those. Linux (bubblewrap) and macOS (sandbox-exec); elsewhere the runner stops the
// run at the first such tool (acpRunner.ts). It guards against an agent that oversteps, not one that attacks the kernel.

export type SandboxEngine = 'agy' | 'grok' | 'acp'

export interface SandboxRun {
  engine: SandboxEngine
  bin: string
  args: readonly string[]
  cwd: string
  env: NodeJS.ProcessEnv
}

export interface SandboxPlace {
  home: string
  /** ZumiBot's data and the agent files: readable, never writable, even under a folder that is. */
  protect: readonly string[]
  /** The Vault key's folder: unreadable. */
  keyDir: string
}

export interface SandboxFs {
  /** The path with its links resolved; null when there is none. */
  real(path: string): string | null
  /** Folder names in `path`; empty when unreadable. */
  dirs(path: string): string[]
}

const realFs: SandboxFs = {
  real: (p) => {
    try {
      return realpathSync(p)
    } catch {
      return null
    }
  },
  dirs: (p) => {
    try {
      return readdirSync(p, { withFileTypes: true })
        .filter((e) => e.isDirectory() || e.isSymbolicLink())
        .map((e) => e.name)
    } catch {
      return []
    }
  }
}

/** The model, sign-in and settings hosts of the engines ZumiBot starts itself, as their CLIs reach for them. */
export const SANDBOX_HOSTS: Partial<Record<SandboxEngine, readonly string[]>> = {
  agy: [
    'daily-cloudcode-pa.googleapis.com',
    'cloudcode-pa.googleapis.com',
    'aicode.googleapis.com',
    'oauth2.googleapis.com',
    'www.googleapis.com',
    'accounts.google.com',
    'lh3.googleusercontent.com'
  ],
  grok: ['x.ai', '*.x.ai', 'grok.com', '*.grok.com', 'api2.cursor.sh']
}

// ---- which folders an agent may write ---------------------------------------------------------

const OWN: Record<Exclude<SandboxEngine, 'acp'>, readonly string[]> = { agy: ['gemini'], grok: ['grok'] }
// Words of a launch that name no agent, and would open another program's folder ("code").
const PLAIN = new Set(
  'acp agent agents ai app bin bun bunx cli code config dist exec index js latest main mjs mcp node npm npx pnpm python python3 run serve server sh src stdio ts uv uvx x yarn'.split(
    ' '
  )
)
const LAUNCHERS = new Set(['npx', 'npm', 'pnpm', 'bunx', 'bun', 'uvx', 'uv'])
// Where the broad rule never goes: keys, and what starts programs. `.local` opens by its state folders only.
const NEVER = ['.ssh', '.gnupg', '.aws', '.kube', '.docker', '.password-store', '.local', '.git']
const LOCKED_INSIDE = ['.config/autostart', '.config/systemd', '.config/git', '.local/share/applications', '.local/share/systemd']
/** Env names that move an agent's state out of its usual folder. */
const MOVED = ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'GROK_HOME', 'GEMINI_CLI_HOME']

const words = (r: SandboxRun): string[] => {
  if (r.engine !== 'acp') return [...OWN[r.engine]]
  const named = [r.bin, ...r.args.filter((a) => !a.startsWith('-'))].flatMap((a) =>
    basename(a)
      .toLowerCase()
      .split(/[^a-z0-9]+/)
  )
  return [...new Set(named)].filter((w) => w.length > 2 && !PLAIN.has(w) && !/^\d+$/.test(w))
}

/** The state folders of this run's agent, found by its name; every dot folder when none has it, so an unknown agent still works. */
function stateFolders(r: SandboxRun, home: string, fs: SandboxFs): string[] {
  const own = words(r)
  const is = (name: string) => own.some((w) => name === w || name.startsWith(`${w}-`) || name.startsWith(`${w}.`))
  const xdg = (name: string, usual: string) => (r.env[name] && isAbsolute(r.env[name]!) ? r.env[name]! : join(home, usual))
  const parents = [
    xdg('XDG_CONFIG_HOME', '.config'),
    xdg('XDG_DATA_HOME', '.local/share'),
    xdg('XDG_STATE_HOME', '.local/state'),
    xdg('XDG_CACHE_HOME', '.cache'),
    join(home, 'Library', 'Application Support'),
    join(home, 'Library', 'Caches')
  ]
  const found = [
    ...fs
      .dirs(home)
      .filter((n) => n.startsWith('.') && is(n.slice(1).toLowerCase()))
      .map((n) => join(home, n)),
    ...parents.flatMap((p) =>
      fs
        .dirs(p)
        .filter((n) => is(n.toLowerCase()))
        .map((n) => join(p, n))
    ),
    ...MOVED.map((n) => r.env[n]).filter((p): p is string => p !== undefined && isAbsolute(p))
  ]
  if (own.includes('claude')) found.push(join(home, '.claude.json'))
  if (found.length === 0)
    return [
      ...fs
        .dirs(home)
        .filter((n) => n.startsWith('.') && !NEVER.includes(n))
        .map((n) => join(home, n)),
      ...parents
    ]
  if (LAUNCHERS.has(basename(r.bin))) found.push(join(home, '.npm'), join(home, '.bun'), join(home, '.cache', 'uv'))
  return found
}

export interface SandboxRule {
  path: string
  how: 'write' | 'read' | 'hide'
}

/** What the run may do where, parents first, so the last rule at or above a path decides. Everything else is read-only. */
export function sandboxRules(r: SandboxRun, place: SandboxPlace, extra: readonly string[] = [], fs: SandboxFs = realFs): SandboxRule[] {
  const rules: SandboxRule[] = []
  const add = (path: string, how: SandboxRule['how']) => {
    const real = fs.real(path)
    if (real !== null && real !== '/') rules.push({ path: real, how })
  }
  add(place.home, 'read')
  for (const path of stateFolders(r, place.home, fs)) add(path, 'write')
  for (const path of LOCKED_INSIDE) add(join(place.home, path), 'read')
  for (const path of [...place.protect, r.cwd, ...extra]) add(path, 'read')
  // Named again because /tmp is replaced: a command kept there would be gone.
  const bin = fs.real(r.bin)
  if (bin?.startsWith('/tmp/')) add(dirname(bin), 'read')
  add(place.keyDir, 'hide')
  const rank = { write: 0, read: 1, hide: 2 }
  const depth = (path: string) => path.split('/').length
  return rules.sort((a, b) => depth(a.path) - depth(b.path) || rank[a.how] - rank[b.how])
}

/** bwrap's arguments before the command. /tmp is the run's own. */
export function bwrapArgs(rules: readonly SandboxRule[], cwd: string, offline: boolean): string[] {
  return [
    ...['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc', '--die-with-parent'],
    ...(offline ? ['--unshare-net'] : []),
    ...['--tmpfs', '/tmp', '--setenv', 'TMPDIR', '/tmp'],
    ...rules.flatMap(({ path, how }) => (how === 'hide' ? ['--tmpfs', path] : [how === 'write' ? '--bind' : '--ro-bind', path, path])),
    ...['--chdir', cwd, '--']
  ]
}

/** A Seatbelt profile with the same rules: the last one that matches wins. macOS keeps the shared temp folders writable. */
export function seatbeltProfile(rules: readonly SandboxRule[]): string {
  const at = (path: string) => `(subpath ${JSON.stringify(path)})`
  return [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    `(allow file-write* ${['/dev', '/private/tmp', '/private/var/folders'].map(at).join(' ')})`,
    ...rules.map(({ path, how }) =>
      how === 'write'
        ? `(allow file-write* ${at(path)})`
        : how === 'read'
          ? `(deny file-write* ${at(path)})`
          : `(deny file-read* file-write* ${at(path)})`
    )
  ].join('\n')
}

// ---- starting a run in it ---------------------------------------------------------------------

export interface SandboxedCommand {
  bin: string
  args: string[]
  env: Record<string, string>
  dispose(): Promise<void>
}
/** The command to start instead, or null where this machine has no sandbox that works. */
export type ReadOnlySandbox = (r: SandboxRun) => Promise<SandboxedCommand | null>

export interface ReadOnlySandboxDeps {
  platform: NodeJS.Platform
  path(): string
  place: SandboxPlace
  /** The forwarder a run without network reaches its allowed hosts through (containerEntry.ts); null: the network stays open. */
  entry(): { node: string; entry: string; electronNode: boolean } | null
  /** Added to every host list: `ZUMIBOT_SIDE_HOSTS`. */
  hosts?: readonly string[]
  exists?(path: string): boolean
  /** Tests only: whether the sandbox holds, in place of trying it. */
  holds?(tool: string): Promise<boolean>
}

const PROXY = 'http://127.0.0.1:3128'
const done = async () => {}

export function createReadOnlySandbox(d: ReadOnlySandboxDeps): ReadOnlySandbox {
  const exists = d.exists ?? existsSync
  const wrap = (tool: string, r: SandboxRun, place: SandboxPlace, extra: readonly string[], before: string[], offline: boolean) => {
    const rules = sandboxRules(r, place, extra)
    const own = [...before, r.bin, ...r.args]
    return d.platform === 'darwin'
      ? { bin: tool, args: ['-p', seatbeltProfile(rules), ...own] }
      : { bin: tool, args: [...bwrapArgs(rules, realFs.real(r.cwd) ?? r.cwd, offline), ...own] }
  }
  // Not "does it start" but "does it hold": a write into the chat's folder must fail and one into the agent's own must land.
  const holds =
    d.holds ??
    (async (tool: string): Promise<boolean> => {
      // Not under /tmp on macOS: that stays writable there.
      const root = await fsp.mkdtemp(join(d.platform === 'darwin' ? homedir() : tmpdir(), '.zumibot-sandbox-'))
      try {
        const home = join(root, 'home'),
          cwd = join(home, 'work'),
          own = join(home, '.gemini')
        for (const dir of [cwd, own]) await fsp.mkdir(dir, { recursive: true })
        const c = wrap(
          tool,
          { engine: 'agy', bin: '/bin/sh', args: ['-c', 'echo x > "$0/a"; echo x > "$1/a"; exit 0', cwd, own], cwd, env: {} },
          { home, protect: [], keyDir: join(home, 'none') },
          [],
          [],
          false
        )
        await new Promise<void>((ok, bad) => execFile(c.bin, c.args, { timeout: 5_000 }, (err) => (err ? bad(err) : ok())))
        return existsSync(join(own, 'a')) && !existsSync(join(cwd, 'a'))
      } catch {
        return false
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    })
  let works: string | null = null
  const toolOf = async (): Promise<string | null> => {
    if (works !== null) return works
    const name = d.platform === 'linux' ? 'bwrap' : d.platform === 'darwin' ? 'sandbox-exec' : null
    if (name === null) return null
    const tool = [...d.path().split(':').filter(Boolean), '/usr/bin'].map((dir) => join(dir, name)).find(exists)
    // Only a success is kept, so installing bwrap needs no restart.
    return tool !== undefined && (await holds(tool)) ? (works = tool) : null
  }
  return async (r) => {
    const tool = await toolOf()
    if (tool === null) return null
    const hosts = d.platform === 'linux' ? SANDBOX_HOSTS[r.engine] : undefined
    const fwd = hosts ? d.entry() : null
    if (!hosts || fwd === null) return { ...wrap(tool, r, d.place, [], [], false), env: {}, dispose: done }
    // As a contained run (containerRunner.ts): the folder's name and socket are what the startup sweep knows.
    const dir = await fsp.mkdtemp('/tmp/cb-c-')
    const refused = new Set<string>()
    const proxy = createNetProxy({
      network: [...hosts, ...(d.hosts ?? [])],
      denied: (target) => {
        if (refused.size >= 20 || refused.has(target)) return
        refused.add(target)
        console.error(`[acp] a read-only ${r.engine} run was kept from ${target}`)
      }
    })
    const dispose = async () => {
      proxy.closeAllConnections()
      await new Promise<void>((ok) => proxy.close(() => ok()))
      await fsp.rm(dir, { recursive: true, force: true })
    }
    try {
      await listen(proxy, join(dir, 'net.sock'))
    } catch (err) {
      await dispose().catch(() => {})
      throw err
    }
    const extra = [dir, ...[fwd.entry, fwd.node].filter((p) => p.startsWith('/tmp/')).map((p) => dirname(p))]
    return {
      ...wrap(tool, r, d.place, extra, [fwd.node, fwd.entry], true),
      env: {
        CB_NET_SOCK: join(dir, 'net.sock'),
        ...(fwd.electronNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
        ...Object.fromEntries(['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy'].map((n) => [n, PROXY])),
        NO_PROXY: '127.0.0.1,localhost',
        no_proxy: '127.0.0.1,localhost'
      },
      dispose
    }
  }
}

const listen = (server: Server, path: string) =>
  new Promise<void>((ok, bad) => {
    server.once('error', bad)
    server.listen(path, () => ok())
  })
