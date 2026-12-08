import { spawn, type ChildProcess } from 'node:child_process'
import { homedir } from 'node:os'
import type { AgyInfo } from '@zumibot/shared/engine'

const LIST_TIMEOUT_MS = 15_000
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/
const EFFORT_SUFFIX = /-(low|medium|high|xhigh|max)$/
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g

export interface AgyInfoDeps {
  locate(): Promise<string | null>
  list(bin: string): Promise<string[]>
}

/**
 * What Antigravity CLI (`agy`) reports on this machine. The first non-empty model list is kept for the server's life;
 * a failed, timed out or empty one is not, so the next call asks again. Calls made together share one listing.
 */
export function createAgyInfo(d: AgyInfoDeps): () => Promise<AgyInfo> {
  let models: string[] | null = null
  let inflight: Promise<string[]> | null = null
  return async () => {
    const bin = await d.locate().catch(() => null)
    if (!bin) return { found: false, models: [] }
    if (models) return { found: true, models: [...models] }
    const run = (inflight ??= d.list(bin).finally(() => {
      inflight = null
    }))
    try {
      const list = await run
      if (list.length > 0) models = list
      return { found: true, models: [...list] }
    } catch {
      return { found: true, models: [] }
    }
  }
}

/**
 * Strip a trailing Antigravity effort suffix (`-low|-medium|-high|-xhigh|-max`) from a combined model ID.
 * Assumes Antigravity base model names do not themselves end in one of those effort tokens.
 */
export const stripAgyEffortSuffix = (model: string): string => model.replace(EFFORT_SUFFIX, '')

/**
 * Parse `agy models` stdout into deduplicated base model IDs. Strips ANSI escapes and carriage-return
 * spinner frames, takes the first whitespace-separated token of each line that looks like a model ID,
 * and collapses effort-suffixed variants into their base model ID in order of first appearance.
 */
export function parseAgyModels(output: string): string[] {
  const found = new Set<string>()
  for (const rawLine of output.split('\n')) {
    // Spinner frames rewrite the same line with `\r`; the final segment holds the model row.
    const segment = rawLine.includes('\r') ? (rawLine.split('\r').pop() ?? '') : rawLine
    const clean = segment.replace(ANSI, '').trim()
    if (!clean) continue
    const token = clean.split(/\s+/)[0] ?? ''
    // Real model IDs have a hyphen (e.g. `gemini-4-neon-high`, `claude-opus-5-5-medium`), filtering out single-word headers.
    if (token.includes('-') && MODEL_ID.test(token)) found.add(stripAgyEffortSuffix(token))
  }
  return [...found]
}

/** List available models from `agy models` (model-free, no session created). */
export function listAgyModels(bin: string, o: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<string[]> {
  return new Promise<string[]>((resolve, reject) => {
    let child: ChildProcess | null = null
    let done = false
    let stdout = ''
    const finish = (err: Error | null, list?: string[]) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try {
        child?.kill('SIGKILL')
      } catch {
        /* already gone */
      }
      if (err) reject(err)
      else resolve(list ?? [])
    }
    const timer = setTimeout(() => finish(new Error('Antigravity did not answer')), o.timeoutMs ?? LIST_TIMEOUT_MS)
    try {
      child = spawn(bin, ['models'], {
        cwd: homedir(),
        env: o.env ?? process.env,
        stdio: ['ignore', 'pipe', 'ignore']
      })
    } catch {
      return finish(new Error('Antigravity could not start'))
    }
    child.stdout!.setEncoding('utf8')
    child.stdout!.on('data', (c: string) => {
      if (stdout.length < 256 * 1024) stdout += c
    })
    child.on('error', () => finish(new Error('Antigravity could not start')))
    // Wait for `close` (not `exit`) so stdout is fully drained before parsing.
    child.on('close', (code) => {
      if (code !== 0) return finish(new Error('Antigravity model list failed'))
      finish(null, parseAgyModels(stdout))
    })
  })
}
