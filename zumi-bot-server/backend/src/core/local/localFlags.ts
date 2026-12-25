import { stat } from 'node:fs/promises'
import { runToEnd } from '../chat/dropsTurnProbe'

const FLAGS = ['--setting-sources', '--strict-mcp-config', '--agents', '--tools']

/** Whether this claude lists every flag that keeps a Local run apart from the user's own setup. Each binary is asked once. */
export function createLocalFlagsProbe(d: {
  env(): NodeJS.ProcessEnv
  run?: typeof runToEnd
  version?(bin: string): Promise<string>
}): (bin: string) => Promise<boolean> {
  const run = d.run ?? runToEnd
  const version =
    d.version ??
    (async (bin: string) => {
      const s = await stat(bin)
      return `${s.mtimeMs}:${s.size}`
    })
  const known = new Map<string, boolean>()
  return async (bin) => {
    const key = `${bin}\n${await version(bin).catch(() => '')}`
    const before = known.get(key)
    if (before !== undefined) return before
    const help = await run(bin, ['--help'], d.env()).catch(() => null)
    // Not kept: a help that could not be read says nothing about the binary.
    if (help === null) return false
    const words = new Set(help.split(/[\s,]+/))
    const ok = FLAGS.every((f) => words.has(f))
    known.set(key, ok)
    return ok
  }
}
