import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'vite'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { serveMemoryIpc } from '../../src/core/memory/memoryIpc'
import { MemoryStore } from '../../src/core/memory/memoryStore'
import { MEMORY_TOOL_TEXT, MemoryToolService, type MemoryToolOwner } from '../../src/core/memory/memoryToolService'
import { parseMemoryCall, parseMemoryWire } from '../../src/core/memory/memoryTools'

let root: string
let store: MemoryStore
let limit: number | null
let trashed: string[]
let service: MemoryToolService
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'cb-memory-tools-'))
  trashed = []
  limit = 25
  store = new MemoryStore({
    root,
    trash: async (p) => {
      trashed.push(p)
      await fs.rm(p)
    },
    log: () => {}
  })
  service = new MemoryToolService({ store, limitOf: async () => limit })
  return () => fs.rm(root, { recursive: true, force: true })
})

const owner = (agent = 'ann', planning = false) => {
  const touched: string[][] = []
  return { agent, planning: () => planning, touched: (...t: string[]) => void touched.push(t), list: touched } satisfies MemoryToolOwner & {
    list: string[][]
  }
}
const tea = { title: 'Tea', description: 'Likes green tea', type: 'user', body: 'Green, no sugar.' }
const save = (over: object = {}) => parseMemoryCall('save', { ...tea, ...over })

describe('memory tools', () => {
  it("saves, reads, updates and deletes in the agent's own folder, through Agent Studio's store", async () => {
    const o = owner()
    expect(await service.run(o, parseMemoryCall('read', {}))).toBe(MEMORY_TOOL_TEXT.empty)
    expect(await service.run(o, save())).toBe('Saved as user_tea.md.')
    expect(await service.run(o, parseMemoryCall('read', {}))).toBe('- [Tea](user_tea.md) — Likes green tea')
    expect(await service.run(o, save({ file: 'user_tea.md', body: 'Black now.' }))).toBe('Updated user_tea.md.')
    expect(await service.run(o, parseMemoryCall('read', { file: 'user_tea.md' }))).toContain('Black now.')
    expect(o.list).toEqual([
      ['user_tea.md', 'saved'],
      ['user_tea.md', 'updated']
    ])
    // Another agent sees none of it.
    await expect(service.run(owner('bob'), parseMemoryCall('read', { file: 'user_tea.md' }))).rejects.toThrow(MEMORY_TOOL_TEXT.none)
    expect(await service.run(o, parseMemoryCall('delete', { file: 'user_tea.md' }))).toBe('Deleted user_tea.md.')
    expect(trashed).toEqual([join(root, 'ann', 'user_tea.md')])
  })

  it('refuses every path out of the folder, unknown keys and over-long text', () => {
    for (const file of ['../bob/x.md', '/etc/passwd', 'MEMORY.md', 'a/b.md', '.x.md', 'x.txt'])
      for (const op of ['read', 'delete']) expect(() => parseMemoryCall(op, { file })).toThrow('Invalid memory call: file')
    expect(() => save({ file: '../x.md' })).toThrow('Invalid memory call: file')
    expect(() => save({ agent: 'bob' })).toThrow('Invalid memory call')
    expect(() => save({ body: 'x'.repeat(8001) })).toThrow('Invalid memory call: body')
    expect(() => save({ title: 'a\nb' })).toThrow('Invalid memory call: title')
    expect(() => save({ type: 'other' })).toThrow('Invalid memory call: type')
    expect(() => parseMemoryWire({ op: 'save', input: { ...tea, file: '../x.md' } })).toThrow('Invalid memory call: file')
    expect(parseMemoryWire(save({ file: 'user_tea.md' }))).toEqual(save({ file: 'user_tea.md' }))
  })

  it('holds the limit, writes nothing while the turn plans, and stops once memory is turned off', async () => {
    const planner = owner('ann', true)
    await expect(service.run(planner, save())).rejects.toThrow(MEMORY_TOOL_TEXT.planning)
    expect(existsSync(join(root, 'ann'))).toBe(false)
    limit = 1
    await service.run(owner(), save())
    await expect(service.run(owner(), save({ title: 'Two' }))).rejects.toThrow('reached its limit of 1')
    await expect(service.run(planner, parseMemoryCall('delete', { file: 'user_tea.md' }))).rejects.toThrow(MEMORY_TOOL_TEXT.planning)
    expect(await service.run(planner, parseMemoryCall('read', { file: 'user_tea.md' }))).toContain('Green')
    limit = null
    await expect(service.run(owner(), parseMemoryCall('read', {}))).rejects.toThrow(MEMORY_TOOL_TEXT.off)
  })
})

describe('zumibot_memory bridge', () => {
  let artifact: string
  beforeAll(async () => {
    artifact = await fs.mkdtemp(join(tmpdir(), 'cb-memory-bridge-'))
    await build({
      root: resolve('zumi-bot-server/backend'),
      configFile: resolve('zumi-bot-server/backend/vite.config.ts'),
      build: { outDir: artifact },
      logLevel: 'silent'
    })
  }, 60_000)
  afterAll(() => fs.rm(artifact, { recursive: true, force: true }))

  it("acts only as the token's agent, hides a failure's path, and ends with the turn", async () => {
    const entry = join(artifact, 'memoryBridge.mjs')
    const ipc = await serveMemoryIpc({ service, runtime: { node: process.execPath, memoryBridgeEntry: entry, electronNode: false } })
    const turn = ipc.createMemoryTurn(owner())
    expect(turn.args.join(' ')).not.toContain(turn.env.ZUMIBOT_MEMORY_CAPABILITY as string)
    const client = new Client({ name: 'test', version: '1' })
    await client.connect(
      new StdioClientTransport({ command: process.execPath, args: [entry], env: turn.env as Record<string, string>, stderr: 'pipe' })
    )
    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args })
    try {
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['read', 'save', 'delete'])
      // The longest body a save may carry, in characters JSON escapes.
      expect(await call('save', { ...tea, body: '\u0001'.repeat(8000) })).toMatchObject({ content: [{ text: 'Saved as user_tea.md.' }] })
      expect(existsSync(join(root, 'ann', 'user_tea.md'))).toBe(true)
      expect(await call('save', { ...tea, agent: 'bob' })).toMatchObject({ isError: true })
      // Thrown by hand: a file in the folder's place reads as ENOTDIR on POSIX but as a missing folder on Windows.
      vi.spyOn(service, 'run').mockRejectedValueOnce(new Error(`ENOTDIR: not a directory, scandir '${join(root, 'ann')}'`))
      expect(await call('read', {})).toEqual({ isError: true, content: [{ type: 'text', text: 'Memory unavailable' }] })
      turn.dispose()
      expect(await call('read', {})).toMatchObject({ isError: true })
    } finally {
      await client.close()
      await ipc.close()
    }
  }, 30_000)
})
