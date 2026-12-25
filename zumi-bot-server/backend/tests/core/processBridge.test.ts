import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'vite'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { PROCESS_REFUSALS } from '@zumibot/shared/processes'
import { ProcessIpcClient, serveProcessIpc, type ProcessIpcService } from '../../src/core/processes/processIpc'
import { PROCESS_ASK_SETTINGS, parseProcessCall } from '../../src/core/processes/processTools'

let artifact: string
beforeAll(async () => {
  artifact = await mkdtemp(join(tmpdir(), 'cb-process-bridge-test-'))
  await build({
    root: resolve('zumi-bot-server/backend'),
    configFile: resolve('zumi-bot-server/backend/vite.config.ts'),
    build: { outDir: artifact },
    logLevel: 'silent'
  })
}, 60000)
afterAll(async () => {
  await rm(artifact, { recursive: true, force: true })
})

const runtime = () => ({ node: process.execPath, processBridgeEntry: join(artifact, 'processBridge.mjs'), electronNode: false })

function fakeService(calls: unknown[][], onWait?: (signal?: AbortSignal) => Promise<string>): ProcessIpcService {
  return {
    agentStart: async (...a: unknown[]) => {
      calls.push(['start', ...a])
      return 'Started "dev" (p_0123456789).'
    },
    agentList: (...a: unknown[]) => {
      calls.push(['list', ...a])
      return 'No processes in this chat.'
    },
    agentLogs: async (...a: unknown[]) => {
      calls.push(['logs', ...a])
      return 'hello'
    },
    agentWait: async (_c: string, _a: unknown, signal?: AbortSignal) => (onWait ? onWait(signal) : 'Matched: ready'),
    agentOfferPreview: async (...a: unknown[]) => {
      calls.push(['offer_preview', ...a])
      return 'Offered to the user'
    },
    agentStop: async (...a: unknown[]) => {
      calls.push(['stop', ...a])
      throw new Error(PROCESS_REFUSALS.notRunning)
    }
  } as unknown as ProcessIpcService
}

describe('zumibot_processes bridge', () => {
  it('lists six tools, binds the chat from the token, and passes refusals through', async () => {
    const calls: unknown[][] = []
    const ipc = await serveProcessIpc({ service: fakeService(calls), runtime: runtime() })
    const turn = ipc.createProcessTurn({ chatId: 'c1', agent: () => 'ann', turn: 't1', approve: async () => ({ allow: true }) })
    expect(turn.args).toContain(PROCESS_ASK_SETTINGS)
    expect(JSON.parse(turn.args[1]).mcpServers.zumibot_processes).toMatchObject({ alwaysLoad: true, timeout: 86_400_000 })
    const client = new Client({ name: 'test', version: '1' })
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [join(artifact, 'processBridge.mjs')],
      env: turn.env as Record<string, string>,
      stderr: 'pipe'
    })
    let stderr = ''
    transport.stderr?.on('data', (d) => {
      stderr += d
    })
    try {
      await client.connect(transport)
      expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(['list', 'logs', 'offer_preview', 'start', 'stop', 'wait'])
      expect(await client.callTool({ name: 'start', arguments: { command: 'npm run dev', name: 'dev' } })).toMatchObject({
        content: [{ text: 'Started "dev" (p_0123456789).' }]
      })
      expect(calls[0]).toEqual(['start', 'c1', 'ann', { command: 'npm run dev', name: 'dev', cwd: undefined, timeoutMinutes: undefined }])
      expect(await client.callTool({ name: 'list', arguments: {} })).toMatchObject({ content: [{ text: 'No processes in this chat.' }] })
      expect(calls[1]).toEqual(['list', 'c1'])
      expect(await client.callTool({ name: 'stop', arguments: { id: 'p_0123456789' } })).toEqual({
        isError: true,
        content: [{ type: 'text', text: PROCESS_REFUSALS.notRunning }]
      })
      expect(await client.callTool({ name: 'offer_preview', arguments: { processId: 'p_0123456789' } })).toEqual({
        content: [{ type: 'text', text: 'Offered to the user' }]
      })
      expect(calls.at(-1)).toEqual(['offer_preview', 'c1', 'p_0123456789'])
      // A chat id is not part of any tool: refused before it reaches the server.
      expect(await client.callTool({ name: 'list', arguments: { chatId: 'other' } })).toMatchObject({ isError: true })
      expect(await client.callTool({ name: 'logs', arguments: { id: '../x' } })).toMatchObject({ isError: true })
      turn.dispose()
      expect(await client.callTool({ name: 'list', arguments: {} })).toMatchObject({
        isError: true,
        content: [{ text: 'Processes unavailable' }]
      })
      expect(stderr).not.toContain(turn.env.ZUMIBOT_PROCESSES_CAPABILITY)
    } finally {
      await client.close()
      turn.dispose()
      await ipc.close()
    }
  })

  it('refuses a start while planning and every call of a side run', async () => {
    const calls: unknown[][] = []
    const ipc = await serveProcessIpc({ service: fakeService(calls), runtime: runtime() })
    let planning = true
    const turn = ipc.createProcessTurn({
      chatId: 'c1',
      agent: () => 'ann',
      turn: 't1',
      planning: () => planning,
      approve: async () => ({ allow: true })
    })
    const side = ipc.createProcessTurn({ chatId: 'c1', agent: () => 'ann', turn: 't2', side: true })
    expect(side.args).not.toContain(PROCESS_ASK_SETTINGS)
    try {
      const c = await ProcessIpcClient.connect(ipc.socketPath, turn.env.ZUMIBOT_PROCESSES_CAPABILITY!)
      await expect(c.run({ op: 'start', command: 'x' })).rejects.toThrow(PROCESS_REFUSALS.plan)
      planning = false
      await expect(c.run({ op: 'start', command: 'x' })).resolves.toContain('Started')
      const s = await ProcessIpcClient.connect(ipc.socketPath, side.env.ZUMIBOT_PROCESSES_CAPABILITY!)
      await expect(s.run({ op: 'list' })).rejects.toThrow('No tools in a side answer')
      c.close()
      s.close()
    } finally {
      turn.dispose()
      side.dispose()
      await ipc.close()
    }
  })

  it('a call the client gives up withdraws its card, so a late yes starts nothing', async () => {
    const calls: unknown[][] = []
    const ipc = await serveProcessIpc({ service: fakeService(calls), runtime: runtime() })
    let asked: { signal: AbortSignal; answer: (v: { allow: true }) => void } | undefined
    const turn = ipc.createProcessTurn({
      chatId: 'c1',
      agent: () => 'ann',
      turn: 't1',
      approve: ({ signal }) => new Promise((answer) => (asked = { signal, answer }))
    })
    const client = new Client({ name: 'test', version: '1' })
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [join(artifact, 'processBridge.mjs')],
      env: turn.env as Record<string, string>
    })
    try {
      await client.connect(transport)
      await expect(client.callTool({ name: 'start', arguments: { command: 'x' } }, undefined, { timeout: 300 })).rejects.toThrow()
      await vi.waitFor(() => expect(asked?.signal.aborted).toBe(true))
      asked!.answer({ allow: true })
      // The connection still serves the next call.
      expect(await client.callTool({ name: 'list', arguments: {} })).toMatchObject({ content: [{ text: 'No processes in this chat.' }] })
      expect(calls.map((c) => c[0])).toEqual(['list'])
    } finally {
      await client.close()
      turn.dispose()
      await ipc.close()
    }
  })

  it('never starts without an approval, and passes the exact call to the approver', async () => {
    const calls: unknown[][] = []
    const ipc = await serveProcessIpc({ service: fakeService(calls), runtime: runtime() })
    const asked: unknown[] = []
    let allow = false
    const gated = ipc.createProcessTurn({
      chatId: 'c1',
      agent: () => 'ann',
      turn: 't1',
      approve: async ({ toolName, input }) => {
        asked.push({ toolName, input })
        return allow ? { allow: true } : { allow: false, reason: 'Denied' }
      }
    })
    const bare = ipc.createProcessTurn({ chatId: 'c1', agent: () => 'ann', turn: 't2' })
    let release!: () => void
    const stopped = ipc.createProcessTurn({
      chatId: 'c1',
      agent: () => 'ann',
      turn: 't3',
      approve: ({ signal }) =>
        new Promise((r) => {
          release = () => r({ allow: true })
          signal.addEventListener('abort', release, { once: true })
        })
    })
    try {
      const b = await ProcessIpcClient.connect(ipc.socketPath, bare.env.ZUMIBOT_PROCESSES_CAPABILITY!)
      await expect(b.run({ op: 'start', command: 'x' })).rejects.toThrow('Needs your approval in the chat')
      const c = await ProcessIpcClient.connect(ipc.socketPath, gated.env.ZUMIBOT_PROCESSES_CAPABILITY!)
      await expect(c.run({ op: 'start', command: 'x', name: 'dev' })).rejects.toThrow('Denied')
      expect(calls).toEqual([])
      expect(asked).toEqual([{ toolName: 'mcp__zumibot_processes__start', input: { command: 'x', name: 'dev' } }])
      // A Stop while the card waits: even an allow that lands with it starts nothing.
      const s = await ProcessIpcClient.connect(ipc.socketPath, stopped.env.ZUMIBOT_PROCESSES_CAPABILITY!)
      const waiting = s.run({ op: 'start', command: 'late' }).catch(() => 'closed')
      await expect.poll(() => release).toBeTypeOf('function')
      stopped.dispose()
      expect(await waiting).toBe('closed')
      await new Promise((r) => setTimeout(r, 20))
      expect(calls).toEqual([])
      allow = true
      await expect(c.run({ op: 'start', command: 'x' })).resolves.toContain('Started')
      b.close()
      c.close()
    } finally {
      gated.dispose()
      bare.dispose()
      await ipc.close()
    }
  })

  it('aborts a blocking wait when the bridge goes away', async () => {
    let aborted!: () => void
    const gone = new Promise<void>((r) => {
      aborted = r
    })
    const ipc = await serveProcessIpc({
      service: fakeService(
        [],
        (signal) =>
          new Promise((res) =>
            signal?.addEventListener('abort', () => {
              aborted()
              res('Wait ended.')
            })
          )
      ),
      runtime: runtime()
    })
    const turn = ipc.createProcessTurn({ chatId: 'c1', agent: () => 'ann', turn: 't1' })
    try {
      const c = await ProcessIpcClient.connect(ipc.socketPath, turn.env.ZUMIBOT_PROCESSES_CAPABILITY!)
      const w = c.run({ op: 'wait', id: 'p_0123456789', timeoutSeconds: 100 }).catch(() => 'closed')
      await new Promise((r) => setTimeout(r, 50))
      turn.dispose()
      await gone
      expect(await w).toBe('closed')
    } finally {
      await ipc.close()
    }
  })

  it('checks every argument exactly', () => {
    expect(parseProcessCall('start', { command: 'x', timeoutMinutes: 5 })).toEqual({ op: 'start', command: 'x', timeoutMinutes: 5 })
    expect(() => parseProcessCall('start', { command: 'x', timeoutMinutes: 0 })).toThrow(/timeoutMinutes/)
    expect(() => parseProcessCall('start', { command: 'x', shell: 'zsh' })).toThrow()
    expect(() => parseProcessCall('wait', { id: 'p_0123456789', patterns: [''] })).toThrow(/patterns/)
    expect(() => parseProcessCall('wait', { id: 'p_0123456789', patterns: ['a', 'b', 'c', 'd', 'e', 'f'] })).toThrow(/patterns/)
    expect(parseProcessCall('logs', { id: 'p_0123456789', grep: '' })).toEqual({ op: 'logs', id: 'p_0123456789' })
    expect(() => parseProcessCall('logs', { id: 'p_0123456789', from: -1 })).toThrow(/from/)
  })
})
