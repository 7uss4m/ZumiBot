import type { PtyLike, PtySpawn } from './terminalService'

export type PtyLoad = { spawn: PtySpawn } | { error: string }

/** The only part of node-pty used. It is an optional dependency, so its types may be missing on a machine that cannot build it. */
interface PtyModule {
  spawn?: (file: string, args: string[], o: Parameters<PtySpawn>[2]) => PtyLike
  default?: { spawn?: PtyModule['spawn'] }
}

// Not a literal: a literal makes tsc resolve the package, and that fails (TS2307) where npm skipped the optional dependency.
const PTY_PACKAGE = 'node-pty'

let cached: Promise<PtyLoad> | null = null

/** node-pty is an optional dependency with a native part: a missing package or a missing binary for this platform is an `error`, never a throw. Cached, success or not. */
export function loadPty(): Promise<PtyLoad> {
  cached ??= load()
  return cached
}

async function load(): Promise<PtyLoad> {
  try {
    const mod = (await import(PTY_PACKAGE)) as PtyModule
    const spawn = mod.spawn ?? mod.default?.spawn
    if (typeof spawn !== 'function') return { error: 'node-pty has no spawn function' }
    return { spawn: (file, args, o) => spawn(file, args, { ...o }) }
  } catch (e) {
    const code = (e as { code?: string } | null)?.code
    if (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND') return { error: 'node-pty is not installed' }
    const first = (e instanceof Error ? e.message : String(e)).split('\n')[0].slice(0, 120)
    return { error: `node-pty could not load: ${first}` }
  }
}
