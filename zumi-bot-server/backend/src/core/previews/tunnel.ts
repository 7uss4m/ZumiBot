import { spawn, type SpawnOptions, type ChildProcess } from 'node:child_process'
import { defaultLocateDeps, locateBin } from '../chat/claudeLocator'

export interface Tunnel {
  url: string
  close(): void
}
export interface TunnelDeps {
  locate(): Promise<string | null>
  spawn?(file: string, args: string[], options: SpawnOptions): ChildProcess
  signal?: AbortSignal
  timeoutMs?: number
  /** The provider died after it opened: the link it served is gone. Not called for our own close. */
  onExit?(): void
}
export const locateTunnel = (): Promise<string | null> => locateBin('cloudflared', defaultLocateDeps(null, 'cloudflared'))

// An allowlist keeps provider credentials and ZumiBot secrets out of the child.
export function tunnelEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([k, v]) => v !== undefined && /^(PATH|SystemRoot|WINDIR|TEMP|TMP|LANG)$/i.test(k)))
}

export async function openTunnel(port: number, d: TunnelDeps = { locate: locateTunnel }): Promise<Tunnel> {
  const binary = await d.locate()
  if (!binary) throw new Error('cloudflared not found')
  if (d.signal?.aborted) throw new Error("Couldn't open a tunnel")
  return new Promise((resolve, reject) => {
    const child = (d.spawn ?? spawn)(
      binary,
      ['--no-autoupdate', '--config', process.platform === 'win32' ? 'NUL' : '/dev/null', 'tunnel', '--url', `http://127.0.0.1:${port}`],
      { env: tunnelEnv(process.env), stdio: ['ignore', 'pipe', 'pipe'], shell: false }
    )
    let closed = false
    let settled = false
    const close = (): void => {
      if (closed) return
      closed = true
      d.signal?.removeEventListener('abort', fail)
      child.kill('SIGTERM')
      const kill = setTimeout(() => child.kill('SIGKILL'), 3000)
      kill.unref()
      child.once('exit', () => clearTimeout(kill))
    }
    const fail = (): void => {
      clearTimeout(timer)
      close()
      if (!settled) {
        settled = true
        reject(new Error("Couldn't open a tunnel"))
      }
    }
    const timer = setTimeout(fail, d.timeoutMs ?? 30_000)
    timer.unref()
    let output = ''
    const read = (chunk: Buffer): void => {
      if (settled) return
      output = (output + chunk.toString()).slice(-8192)
      const match = /https:\/\/[a-z0-9]+(?:-[a-z0-9]+)*\.trycloudflare\.com(?=[\s/]|$)/.exec(output)
      if (!match) return
      settled = true
      clearTimeout(timer)
      resolve({ url: match[0], close })
    }
    child.stdout?.on('data', read)
    child.stderr?.on('data', read)
    child.on('error', fail)
    child.on('exit', () => {
      if (settled && !closed) d.onExit?.()
      fail()
    })
    d.signal?.addEventListener('abort', fail, { once: true })
    if (d.signal?.aborted) fail()
  })
}
