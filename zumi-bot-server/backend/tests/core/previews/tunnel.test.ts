import { expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { openTunnel, tunnelEnv } from '../../../src/core/previews/tunnel'

const fixture = fileURLToPath(new URL('../../fixtures/fake-cloudflared.mjs', import.meta.url))
it('opens only the supplied listener and scrubs secrets', async () => {
  let args: readonly string[] = []
  const tunnel = await openTunnel(12345, {
    locate: async () => process.execPath,
    timeoutMs: 10_000,
    spawn: (file, argv, options) => {
      args = argv
      return spawn(file, [fixture, 'ready', ...argv], options)
    }
  })
  expect(args).toContain('http://127.0.0.1:12345')
  expect(args).toContain('--no-autoupdate')
  expect(args).toContain('--config')
  expect(tunnel.url).toBe('https://fake-preview.trycloudflare.com')
  tunnel.close()
  expect(tunnelEnv({ PATH: '/bin', ZUMIBOT_SECRET: 'secret', AWS_SECRET_ACCESS_KEY: 'secret' })).toEqual({ PATH: '/bin' })
})
it.each(['silent', 'exit'])('kills a %s provider without exposing output', async (mode) => {
  await expect(
    openTunnel(12345, {
      locate: async () => process.execPath,
      timeoutMs: 100,
      spawn: (file, argv, options) => spawn(file, [fixture, mode, ...argv], options)
    })
  ).rejects.toThrow("Couldn't open a tunnel")
})
it('tells its owner when the provider dies after opening', async () => {
  let exited = 0
  const ended = new Promise<void>((resolve) => {
    void openTunnel(12345, {
      locate: async () => process.execPath,
      timeoutMs: 10_000,
      onExit: () => {
        exited++
        resolve()
      },
      spawn: (file, argv, options) => spawn(file, [fixture, 'die', ...argv], options)
    })
  })
  await ended
  expect(exited).toBe(1)
})
it('does not report its own close as a death', async () => {
  let exited = 0
  const tunnel = await openTunnel(12345, {
    locate: async () => process.execPath,
    timeoutMs: 10_000,
    onExit: () => exited++,
    spawn: (file, argv, options) => spawn(file, [fixture, 'ready', ...argv], options)
  })
  tunnel.close()
  await new Promise((r) => setTimeout(r, 200))
  expect(exited).toBe(0)
})
it('reports a missing binary', async () => {
  await expect(openTunnel(12345, { locate: async () => null })).rejects.toThrow('cloudflared not found')
})

it('cancels a provider while it is starting', async () => {
  const controller = new AbortController()
  const opening = openTunnel(12345, {
    locate: async () => process.execPath,
    signal: controller.signal,
    spawn: (file, argv, options) => spawn(file, [fixture, 'silent', ...argv], options)
  })
  controller.abort()
  await expect(opening).rejects.toThrow("Couldn't open a tunnel")
})

it('parses split provider output and terminates the child idempotently', async () => {
  const { EventEmitter } = await import('node:events')
  const { PassThrough } = await import('node:stream')
  const child = new EventEmitter() as import('node:child_process').ChildProcess
  const output = new PassThrough()
  Object.assign(child, { stdout: output, stderr: new PassThrough() })
  let killed = 0
  child.kill = () => {
    killed++
    queueMicrotask(() => child.emit('exit', 0))
    return true
  }
  const tunnel = await openTunnel(12345, {
    locate: async () => '/fake/cloudflared',
    spawn: () => {
      queueMicrotask(() => {
        output.write('https://fake-preview.trycloud')
        output.write('flare.com\n')
      })
      return child
    }
  })
  expect(tunnel.url).toBe('https://fake-preview.trycloudflare.com')
  tunnel.close()
  tunnel.close()
  expect(killed).toBe(1)
})
