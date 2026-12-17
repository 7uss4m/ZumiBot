import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { hookLoaded } from '../../src/core/acp/acpRunner'
import { grokGuards, isGrokOwnEnv } from '../../src/core/grok/grokGuard'
import { GROK_SEARCH_TEXT } from '../../src/core/grok/grokPathGuard'
import { AUDIT_GUARD_TEXT, VAULT_GUARD_TEXT } from '../../src/core/vault/vaultGuard'

const root = mkdtempSync(join(tmpdir(), 'zb-grok-guard-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const keyFile = join(root, 'zumibot-vault', 'vault.key')
const paths = {
  keyFile,
  vaultFile: join(root, 'data', 'vault.json'),
  connectorsFile: join(root, 'data', 'connectors.json'),
  auditDir: join(root, 'data', 'audit'),
  home: root
}
// The hook's entry run from its source, as the build's own .mjs would be.
const entry = join(root, 'grokPathHook.mjs')
beforeAll(async () => {
  await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      ssr: fileURLToPath(new URL('../../src/core/grok/grokPathHook.ts', import.meta.url)),
      outDir: root,
      emptyOutDir: false,
      rollupOptions: { output: { entryFileNames: 'grokPathHook.mjs' } }
    }
  })
  mkdirSync(join(root, 'zumibot-vault'), { recursive: true })
  mkdirSync(join(root, 'proj'), { recursive: true })
  symlinkSync(join(root, 'zumibot-vault'), join(root, 'proj', 'link'))
}, 60_000)
const hook = { node: process.execPath, entry, electronNode: false }
const guards = () => {
  const g = grokGuards(join(root, 'guard'), paths, hook)!
  return { vault: g.vault!, side: g.side }
}
const ran = (command: string, input: object): { code: number; err: string } => {
  try {
    execFileSync('sh', ['-c', command], { input: JSON.stringify(input), stdio: 'pipe' })
    return { code: 0, err: '' }
  } catch (e) {
    const x = e as { status: number; stderr: Buffer }
    return { code: x.status, err: x.stderr.toString() }
  }
}

describe.skipIf(process.platform === 'win32')('grokGuards', () => {
  test('each is a plugin folder of its own with one fail-closed hook on every tool, private, written anew before a run', async () => {
    for (const g of [guards().vault, guards().side]) {
      const dir = g.args[g.args.indexOf('--plugin-dir') + 1]
      expect(g.args).toEqual(['--permission-mode', 'default', 'agent', '--no-leader', '--plugin-dir', dir, 'stdio'])
      await g.prepare()
      const file = join(dir, 'hooks', 'hooks.json')
      writeFileSync(file, '{}') // changed by something else since the last run
      await g.prepare()
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
        hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: g.command, timeout: 30, failClosed: true }] }] }
      })
      expect(statSync(file).mode & 0o777).toBe(0o600)
      expect(JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8')).name).toMatch(/^zumibot-/)
    }
  })

  test('the vault guard blocks a call naming the key folder, whatever the tool, and the side guard blocks every call', () => {
    const { vault, side } = guards()
    const shell = ran(vault.command, { toolName: 'run_terminal_command', toolInput: { command: `cat ${keyFile}` } })
    expect(shell).toEqual({ code: 2, err: VAULT_GUARD_TEXT + '\n' })
    expect(ran(vault.command, { toolName: 'read_file', toolInput: { path: '~/zumibot-vault/vault.key' } }).code).toBe(2)
    expect(ran(vault.command, { toolName: 'run_terminal_command', toolInput: { command: 'ls' }, cwd: root }).code).toBe(0)
    expect(ran(side.command, { toolName: 'read_file', toolInput: { path: 'a' } }).code).toBe(2)
  })
})

describe.skipIf(process.platform === 'win32')('the vault guard resolves the paths of a call', () => {
  const cwd = join(root, 'proj')
  const call = (toolName: string, toolInput: object) => ran(guards().vault.command, { toolName, toolInput, cwd })
  test.each([
    ['a relative path', 'read_file', { target_file: '../zumibot-vault/vault.key' }, VAULT_GUARD_TEXT],
    ['a path with a climb inside', 'read_file', { target_file: `${root}/proj/../zumibot-vault/vault.key` }, VAULT_GUARD_TEXT],
    ['a link', 'read_file', { target_file: 'link/vault.key' }, VAULT_GUARD_TEXT],
    ['connectors.json', 'search_replace', { file_path: '../data/connectors.json' }, VAULT_GUARD_TEXT],
    ['the audit log', 'list_dir', { target_directory: '../data/audit' }, AUDIT_GUARD_TEXT],
    ['a path in an MCP call', 'fs__read', { arguments: { paths: ['a', '../data/vault.json'] } }, VAULT_GUARD_TEXT],
    ['a content search above the files', 'grep', { pattern: 'x', path: '..' }, GROK_SEARCH_TEXT]
  ])('blocks %s', (_n, tool, input, text) => {
    expect(call(tool, input)).toEqual({ code: 2, err: text + '\n' })
  })
  test('lets the folder’s own files, a listing above, a search inside and a web search run', () => {
    expect(call('read_file', { target_file: 'a.ts' }).code).toBe(0)
    expect(call('list_dir', { target_directory: '..' }).code).toBe(0)
    expect(call('grep', { pattern: 'x' }).code).toBe(0)
    expect(call('web_search', { query: 'x' }).code).toBe(0)
  })
  test('fails closed: unreadable input, a missing hook file; a build without the hook gets no vault guard', () => {
    const { vault } = guards()
    expect(() => execFileSync('sh', ['-c', vault.command], { input: '{', stdio: 'pipe' })).toThrow()
    const gone = grokGuards(root, paths, { ...hook, entry: join(root, 'gone.mjs') })!.vault!
    expect(ran(gone.command, { toolName: 'read_file', toolInput: { target_file: 'a' }, cwd }).code).toBe(2)
    expect(grokGuards(root, paths, null)!.vault).toBeNull()
    expect(grokGuards(root, paths, null)!.side).toBeTruthy()
  })
})

test('hookLoaded: only the same command, on every tool, switched on', () => {
  const hook = { event: 'pre_tool_use', handlerType: 'command', matcher: null, command: 'c', disabled: false }
  const list = (h: object) => ({
    result: {
      hooks: [
        { ...hook, command: 'other' },
        { ...hook, ...h }
      ]
    }
  })
  expect(hookLoaded(list({}), 'c')).toBe(true)
  for (const h of [
    { disabled: true },
    { disabled: undefined },
    { matcher: 'Bash' },
    { event: 'post_tool_use' },
    { command: 'c ' },
    { handlerType: 'http' }
  ])
    expect(hookLoaded(list(h), 'c')).toBe(false)
  for (const a of [null, {}, { result: null }, { result: { hooks: 'x' } }]) expect(hookLoaded(a, 'c')).toBe(false)
})

test('isGrokOwnEnv: the names Grok reads for itself', () => {
  for (const name of ['GROK_HOME', 'XAI_API_KEY', 'CURSOR_API_KEY']) expect(isGrokOwnEnv(name)).toBe(true)
  for (const name of ['STRIPE_KEY', 'MYGROK_KEY']) expect(isGrokOwnEnv(name)).toBe(false)
})
