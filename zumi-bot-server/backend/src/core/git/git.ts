import { execFile, spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

/** A failed git call. The message is one line of git's stderr (its fatal or error line, else the first), never the env. */
export class GitError extends Error {}

export interface GitResult {
  stdout: string
  code: number
}
export interface GitOptions {
  timeoutMs?: number
  allowExit?: number[]
  env?: Record<string, string>
  input?: string | Readable
  stdoutFile?: string
}
export type Git = (args: string[], cwd: string, o?: GitOptions) => Promise<GitResult>

const DEFAULT_TIMEOUT_MS = 30_000
const MAX_BUFFER = 16 * 1024 * 1024

/** `execFile` with no shell: every argument stays one argument, whatever it holds. */
function makeBufferedGit(env: () => NodeJS.ProcessEnv): Git {
  return (args, cwd, o = {}) =>
    new Promise<GitResult>((resolve, reject) => {
      execFile(
        'git',
        args,
        { cwd, env: { ...env(), ...o.env }, timeout: o.timeoutMs ?? DEFAULT_TIMEOUT_MS, maxBuffer: MAX_BUFFER, encoding: 'utf8' },
        (err, stdout, stderr) => {
          if (!err) return resolve({ stdout, code: 0 })
          const e = err as NodeJS.ErrnoException & { killed?: boolean }
          if (e.code === 'ENOENT') {
            // A missing cwd raises the same ENOENT as a missing binary.
            return void stat(cwd).then(
              () => reject(new GitError('git not found')),
              () => reject(new GitError('Folder not found'))
            )
          }
          if (typeof e.code === 'number') {
            if (o.allowExit?.includes(e.code)) return resolve({ stdout, code: e.code })
            // git often opens with progress lines ("Preparing worktree ..."): the reason is the fatal or error line.
            const lines = stderr
              .split('\n')
              .map((l) => l.trim())
              .filter(Boolean)
            const first = lines.find((l) => /^(fatal|error):/.test(l)) ?? lines[0]
            return reject(new GitError(first ?? `git exited with code ${e.code}`))
          }
          if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return reject(new GitError('git output too large'))
          if (e.killed) return reject(new GitError('git timed out'))
          reject(new GitError('git failed'))
        }
      )
    })
}

export function makeGit(env: () => NodeJS.ProcessEnv): Git {
  const buffered = makeBufferedGit(env)
  return (args, cwd, o = {}) =>
    o.input === undefined && o.stdoutFile === undefined ? buffered(args, cwd, o) : streamGit(args, cwd, o, env())
}

async function streamGit(args: string[], cwd: string, o: GitOptions, env: NodeJS.ProcessEnv): Promise<GitResult> {
  const child = spawn('git', args, { cwd, env: { ...env, ...o.env }, timeout: o.timeoutMs ?? DEFAULT_TIMEOUT_MS })
  let stdout = ''
  let stderr = ''
  let tooLarge = false
  let spawnFailed = false
  const collect = (which: 'out' | 'err', data: string): void => {
    if (which === 'out') stdout += data
    else stderr += data
    if (Buffer.byteLength(stdout) > MAX_BUFFER || Buffer.byteLength(stderr) > MAX_BUFFER) {
      tooLarge = true
      child.kill()
    }
  }
  child.stderr.setEncoding('utf8').on('data', (data: string) => collect('err', data))
  const streamError = (direction: string) => (): never => {
    child.kill()
    throw new GitError(`git ${direction} stream failed`)
  }
  const output = o.stdoutFile
    ? pipeline(child.stdout, createWriteStream(o.stdoutFile, { mode: 0o600 })).catch(streamError('output'))
    : Promise.resolve()
  if (!o.stdoutFile) child.stdout.setEncoding('utf8').on('data', (data: string) => collect('out', data))
  const source = typeof o.input === 'string' ? Readable.from([o.input]) : (o.input ?? Readable.from([]))
  const input = pipeline(source, child.stdin).catch((e: NodeJS.ErrnoException) => {
    // git refused before reading it all: its own exit and stderr say why. Windows names a closed pipe EOF.
    if (e.code === 'EPIPE' || e.code === 'EOF' || e.code === 'ERR_STREAM_PREMATURE_CLOSE') return
    streamError('input')()
  })
  const ended = new Promise<number>((resolve, reject) => {
    child.on('error', (e: NodeJS.ErrnoException) => {
      spawnFailed = true
      if (e.code !== 'ENOENT') return reject(new GitError('git failed'))
      void stat(cwd).then(
        () => reject(new GitError('git not found')),
        () => reject(new GitError('Folder not found'))
      )
    })
    child.on('close', (code) => {
      if (spawnFailed) return
      if (tooLarge) return reject(new GitError('git output too large'))
      if (code === null) return reject(new GitError('git timed out'))
      if (code === 0 || o.allowExit?.includes(code)) return resolve(code)
      const lines = stderr
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
      reject(new GitError(lines.find((l) => /^(fatal|error):/.test(l)) ?? lines[0] ?? `git exited with code ${code}`))
    })
  })
  const results = await Promise.allSettled([input, output, ended])
  for (const r of results) if (r.status === 'rejected') throw r.reason
  return { stdout, code: (results[2] as PromiseFulfilledResult<number>).value }
}
