import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer } from '../src/app'
import { loadConfig } from '../src/config'
import { writeFakeBin } from './support/fakeBin'

// The order startServer's cleanups run in, guarded so splitting the wiring into files cannot change it.

const SECRET = 'test-secret-'.padEnd(40, 'x')
const fake = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url))

// Pushed in this order while the server starts; unwind runs them backwards. The three marked optional are pushed only when
// they start (terminal input is null on Windows; a folder watch can fail), so they are checked only when present.
const PUSHED = [
  'lock',
  'bridgeHttp',
  'audit',
  'picks',
  'vaultApprovals',
  'browsers',
  'browserHub',
  'desktops',
  'desktopHub',
  'invites',
  'shares',
  'lineage',
  'terminals',
  'memoryIpc',
  'todoIpc',
  'processes',
  'processIpc',
  'previews',
  'vaultIpc',
  'recallIpc',
  'miniAppIpc',
  'miniAppShares',
  'peers',
  'askIpc',
  'screens',
  'webTab',
  'inputs',
  'automationIpc',
  'embeds',
  'update',
  'webPick',
  'hubWorker',
  'hub',
  'panelHub',
  'stopRuns',
  'server',
  'agentCoach',
  'autoskill',
  'agentsWatch',
  'memoryWatch',
  'control',
  'search',
  'usage'
]
const OPTIONAL = new Set(['inputs', 'agentsWatch', 'memoryWatch'])

const expected = (ran: string[], upTo: string): string[] =>
  PUSHED.slice(0, PUSHED.indexOf(upTo) + 1)
    .filter((l) => !OPTIONAL.has(l) || ran.includes(l))
    .reverse()

let root: string
let dataDir: string

const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  HOME: root,
  ZUMIBOT_MODE: 'local',
  ZUMIBOT_LOCAL_SECRET: SECRET,
  ZUMIBOT_DATA_DIR: dataDir,
  ZUMIBOT_AGENTS_DIR: join(root, 'agents'),
  // A temp folder, never the real ~/.config/zumibot-vault.
  ZUMIBOT_VAULT_KEY_FILE: join(root, 'zumibot-vault', 'vault.key'),
  ZUMIBOT_PORT: '0',
  ...extra
})

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cb-cleanup-'))
  dataDir = join(root, 'data')
  await mkdir(dataDir)
  await mkdir(join(root, 'agents'))
  const claudeBin = writeFakeBin(root, 'claude', fake)
  await writeFile(join(dataDir, 'settings.json'), JSON.stringify({ claudePath: claudeBin }))
  // Already switched over, so no first-start connector probe runs.
  await writeFile(join(dataDir, 'connectors.json'), JSON.stringify({ v: 1, agents: {}, migration: 'kept' }))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
})

describe('startServer cleanup order', () => {
  it('close() runs every cleanup once, in reverse of the order they were pushed, the lock last', async () => {
    const ran: string[] = []
    const s = await startServer(loadConfig(env()), { out: () => {}, onCleanup: (l) => ran.push(l) })
    expect(ran).toEqual([])
    await s.close()
    expect(ran).toEqual(expected(ran, 'usage'))
  })

  it('a start that fails at listen unwinds what was pushed before it, in the same reverse order', async () => {
    const taken = createServer()
    await new Promise<void>((r) => taken.listen(0, '127.0.0.1', r))
    const port = (taken.address() as AddressInfo).port
    const ran: string[] = []
    try {
      await expect(
        startServer(loadConfig(env({ ZUMIBOT_PORT: String(port) })), { out: () => {}, onCleanup: (l) => ran.push(l) })
      ).rejects.toThrow()
    } finally {
      taken.close()
    }
    expect(ran).toEqual(expected(ran, 'control'))
  })
})
