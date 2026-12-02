import { afterAll, beforeAll, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'vite'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { serveScreenIpc } from '../../src/core/screen/screenIpc'
import type { ScreenOutcome } from '../../src/core/screen/screenRequests'

let artifact: string
beforeAll(async () => {
  artifact = await mkdtemp(join(tmpdir(), 'cb-screen-bridge-test-'))
  await build({
    root: resolve('zumi-bot-server/backend'),
    configFile: resolve('zumi-bot-server/backend/vite.config.ts'),
    build: { outDir: artifact },
    logLevel: 'silent'
  })
}, 30000)
afterAll(async () => {
  await rm(artifact, { recursive: true, force: true })
})

it('lists screen_look and returns the frame, a fixed denial text, or unavailable', async () => {
  const frame = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 8, 7])
  const calls: unknown[] = []
  let aborted = false
  const service = {
    look: async (owner: { chatId: string; turnId: string; agent: () => string }, reason: string, signal: AbortSignal) => {
      calls.push([owner.chatId, owner.turnId, owner.agent(), reason])
      if (reason === 'slow')
        return await new Promise<ScreenOutcome>((_r, reject) =>
          signal.addEventListener(
            'abort',
            () => {
              aborted = true
              reject(new Error('Stopped'))
            },
            { once: true }
          )
        )
      if (reason === 'deny') return { ok: false, status: 'denied' } as const
      return { ok: true, mime: 'image/png', data: frame, width: 1920, height: 1080 } as const
    }
  }
  const ipc = await serveScreenIpc({
    service,
    waitMs: 600000,
    runtime: { node: process.execPath, screenBridgeEntry: join(artifact, 'screenBridge.mjs'), electronNode: false }
  })
  const turn = ipc.createScreenTurn({ chatId: 'c1', turnId: 't1', agent: () => 'ann' })
  const client = new Client({ name: 'test', version: '1' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(artifact, 'screenBridge.mjs')],
    env: turn.env as Record<string, string>,
    stderr: 'pipe'
  })
  let stderr = ''
  transport.stderr?.on('data', (d) => {
    stderr += d
  })
  try {
    await client.connect(transport)
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['screen_look'])
    expect(await client.callTool({ name: 'screen_look', arguments: { reason: ' the error ' } })).toEqual({
      content: [
        { type: 'image', data: frame.toString('base64'), mimeType: 'image/png' },
        { type: 'text', text: 'Screen frame 1920×1080' }
      ]
    })
    expect(calls).toEqual([['c1', 't1', 'ann', 'the error']])
    expect(await client.callTool({ name: 'screen_look', arguments: { reason: 'deny' } })).toEqual({
      content: [{ type: 'text', text: 'The user did not share their screen.' }]
    })
    // A chat id is not part of the tool: refused before it reaches the server, with our own sentence.
    expect(await client.callTool({ name: 'screen_look', arguments: { reason: 'x', chatId: 'other' } })).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'Invalid screen call: screen_look takes reason only' }]
    })
    expect(await client.callTool({ name: 'screen_look', arguments: { reason: 'x'.repeat(201) } })).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'Invalid screen call: reason is longer than 200 characters' }]
    })
    expect(calls).toHaveLength(2)
    // The SDK's request signal reaches the service: cancelling the call aborts it.
    const ctl = new AbortController()
    const slow = client
      .callTool({ name: 'screen_look', arguments: { reason: 'slow' } }, undefined, { signal: ctl.signal })
      .catch(() => 'cancelled')
    await expect.poll(() => calls.length).toBe(3)
    ctl.abort()
    expect(await slow).toBe('cancelled')
    await expect.poll(() => aborted).toBe(true)
    turn.dispose()
    expect(await client.callTool({ name: 'screen_look', arguments: { reason: 'x' } })).toEqual({
      content: [{ type: 'text', text: 'Screen sharing is unavailable in this run.' }]
    })
    expect(stderr).not.toContain(turn.env.ZUMIBOT_SCREEN_CAPABILITY)
  } finally {
    await client.close()
    turn.dispose()
    await ipc.close()
  }
}, 30000)
