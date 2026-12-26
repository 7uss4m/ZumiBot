import { afterAll, beforeAll, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'vite'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { TabCommand } from '@zumibot/shared/webTab'
import { serveTabIpc } from '../../src/core/webtab/tabIpc'

let artifact: string
beforeAll(async () => {
  artifact = await mkdtemp(join(tmpdir(), 'cb-tab-bridge-test-'))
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

it('serves its tools, passes checked commands on, and dies with its turn', async () => {
  const seen: TabCommand[] = []
  const entry = join(artifact, 'tabBridge.mjs')
  const ipc = await serveTabIpc({ waitMs: 60_000, runtime: { node: process.execPath, tabBridgeEntry: entry, electronNode: false } })
  const turn = ipc.createTabTurn(async (command) => {
    seen.push(command)
    return command.op === 'back' ? { ok: false, text: 'no' } : { ok: true, text: 'yes' }
  })
  const client = new Client({ name: 'test', version: '1' })
  try {
    await client.connect(
      new StdioClientTransport({ command: process.execPath, args: [entry], env: turn.env as Record<string, string>, stderr: 'pipe' })
    )
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name)).toEqual([
      'tab_observe',
      'tab_click',
      'tab_type',
      'tab_select',
      'tab_scroll',
      'tab_back',
      'tab_wait',
      'tab_steps'
    ])
    expect(await client.callTool({ name: 'tab_observe', arguments: {} })).toEqual({ content: [{ type: 'text', text: 'yes' }] })
    expect(await client.callTool({ name: 'tab_back', arguments: {} })).toEqual({ isError: true, content: [{ type: 'text', text: 'no' }] })
    for (const [name, args] of [
      ['tab_observe', { op: 'back' }],
      ['tab_observe', { chatId: 'c2' }],
      ['tab_scroll', { deltaY: 99999 }],
      ['tab_eval', {}]
    ] as const)
      expect(await client.callTool({ name, arguments: args })).toMatchObject({ isError: true })
    expect(seen).toEqual([{ op: 'observe' }, { op: 'back' }])
    turn.dispose()
    expect(await client.callTool({ name: 'tab_observe', arguments: {} })).toMatchObject({ isError: true })
    expect(seen).toHaveLength(2)
  } finally {
    await client.close()
    await ipc.close()
  }
})
