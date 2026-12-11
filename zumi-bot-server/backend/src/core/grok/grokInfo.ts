import { spawn, type ChildProcess } from 'node:child_process'
import { homedir } from 'node:os'
import type { GrokInfo } from '@zumibot/shared/engine'

const LIST_TIMEOUT_MS = 15_000
const MODEL_ID = '[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}'
const MODEL_ROW = new RegExp(`^[*-]\\s+(${MODEL_ID})(?:\\s|$)`)
const HEADER = /^Available models:/i
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g

export interface GrokInfoDeps {
  locate(): Promise<string | null>
  list(bin: string): Promise<string[]>
}

/**
 * What Grok Build (`grok`) reports on this machine. The first non-empty model list is kept for the server's life;
 * a failed, timed out or empty one is not, so the next call asks again. Calls made together share one listing.
 */
export function createGrokInfo(d: GrokInfoDeps): () => Promise<GrokInfo> {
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
 * Parse `grok models` stdout: only the bullet rows (`* id (default)`, `- id`) after the `Available models:` header,
 * ANSI escapes stripped. Without that header nothing is guessed.
 */
export function parseGrokModels(output: string): string[] {
  const found = new Set<string>()
  let inList = false
  for (const rawLine of output.split('\n')) {
    const segment = rawLine.includes('\r') ? (rawLine.split('\r').pop() ?? '') : rawLine
    const clean = segment.replace(ANSI, '').trim()
    if (!clean) continue
    if (HEADER.test(clean)) {
      inList = true
      continue
    }
    if (!inList) continue
    const id = MODEL_ROW.exec(clean)?.[1]
    if (id) found.add(id)
  }
  return [...found]
}

/** List available models from `grok models` (model-free, no session created). */
export function listGrokModels(bin: string, o: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<string[]> {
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
    const timer = setTimeout(() => finish(new Error('Grok did not answer')), o.timeoutMs ?? LIST_TIMEOUT_MS)
    try {
      child = spawn(bin, ['models'], {
        cwd: homedir(),
        env: o.env ?? process.env,
        stdio: ['ignore', 'pipe', 'ignore']
      })
    } catch {
      return finish(new Error('Grok could not start'))
    }
    child.stdout!.setEncoding('utf8')
    child.stdout!.on('data', (c: string) => {
      if (stdout.length < 256 * 1024) stdout += c
    })
    child.on('error', () => finish(new Error('Grok could not start')))
    // Wait for `close` (not `exit`) so stdout is fully drained before parsing.
    child.on('close', (code) => {
      if (code !== 0) return finish(new Error('Grok model list failed'))
      finish(null, parseGrokModels(stdout))
    })
  })
}
