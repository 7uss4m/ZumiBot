import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it, vi } from 'vitest'
import {
  bwrapArgs,
  createReadOnlySandbox,
  sandboxRules,
  seatbeltProfile,
  type SandboxFs,
  type SandboxRule,
  type SandboxRun
} from '../../src/core/acp/readOnlySandbox'

const HOME = '/home/u'
const DIRS: Record<string, string[]> = {
  [HOME]: ['.gemini', '.grok', '.config', '.ssh', '.local', '.claude', '.npm', 'Documents'],
  [`${HOME}/.config`]: ['opencode', 'Code', 'autostart', 'zumibot-vault'],
  [`${HOME}/.local/share`]: ['opencode', 'zumibot'],
  '/xdg': ['opencode']
}
const fs: SandboxFs = { real: (p) => p, dirs: (p) => DIRS[p] ?? [] }
const place = { home: HOME, protect: [`${HOME}/.local/share/zumibot`, `${HOME}/.claude/agents`], keyDir: `${HOME}/.config/zumibot-vault` }
const run = (o: Partial<SandboxRun> = {}): SandboxRun => ({
  engine: 'acp',
  bin: '/usr/bin/opencode',
  args: ['acp'],
  cwd: `${HOME}/proj`,
  env: {},
  ...o
})
const ruleAt = (rules: SandboxRule[], path: string) =>
  rules.filter((r) => path === r.path || path.startsWith(`${r.path}/`)).at(-1)?.how ?? 'read'
const writable = (rules: SandboxRule[]) => rules.filter((r) => r.how === 'write').map((r) => r.path.replace(`${HOME}/`, ''))

// Windows has no such sandbox (createReadOnlySandbox gives none there), so its rules are only ever made from POSIX paths.
const posix = process.platform !== 'win32'

describe.skipIf(!posix)('sandboxRules', () => {
  it("opens only the agent's own state folders", () => {
    expect(writable(sandboxRules(run({ engine: 'agy', bin: '/x/agy' }), place, [], fs))).toEqual(['.gemini'])
    expect(writable(sandboxRules(run({ engine: 'grok', bin: '/x/grok' }), place, [], fs))).toEqual(['.grok'])
    expect(writable(sandboxRules(run(), place, [], fs))).toEqual(['.config/opencode', '.local/share/opencode'])
  })
  it('reads the agent off a launcher and its package, never from a plain word such as code', () => {
    const rules = sandboxRules(run({ bin: '/usr/bin/npx', args: ['-y', '@zed-industries/claude-code-acp'] }), place, [], fs)
    expect(writable(rules)).toEqual(['.claude', '.claude.json', '.npm', '.bun', '.cache/uv'])
    expect(ruleAt(rules, `${HOME}/.claude/agents/a.md`)).toBe('read')
  })
  it('follows state moved by the environment', () => {
    expect(writable(sandboxRules(run({ env: { XDG_CONFIG_HOME: '/xdg', CODEX_HOME: '/c' } }), place, [], fs))).toEqual([
      '/c',
      '/xdg/opencode',
      '.local/share/opencode'
    ])
  })
  it('opens the dot folders to an agent it cannot place, but for keys, start-up entries and ZumiBot', () => {
    const rules = sandboxRules(run({ bin: '/x/mystery' }), place, [], fs)
    for (const p of ['.gemini/a', '.config/x/a', '.local/share/x/a']) expect(ruleAt(rules, `${HOME}/${p}`)).toBe('write')
    for (const p of ['.ssh/a', '.bashrc', '.config/autostart/a', '.local/bin/a', '.local/share/zumibot/a', 'Documents/a', 'proj/a'])
      expect(ruleAt(rules, `${HOME}/${p}`)).toBe('read')
    expect(ruleAt(rules, `${HOME}/.config/zumibot-vault/vault.key`)).toBe('hide')
  })
  it('keeps the chat folder read-only inside a state folder, and the state writable when the chat folder is the home folder', () => {
    expect(ruleAt(sandboxRules(run({ cwd: `${HOME}/.config/opencode` }), place, [], fs), `${HOME}/.config/opencode/a`)).toBe('read')
    expect(ruleAt(sandboxRules(run({ cwd: HOME }), place, [], fs), `${HOME}/.config/opencode/a`)).toBe('write')
  })
})

it('a Seatbelt profile denies writes first and ends on the deepest rule', () => {
  const lines = seatbeltProfile([
    { path: '/Users/u', how: 'read' },
    { path: '/Users/u/.gemini', how: 'write' },
    { path: '/Users/u/"v"', how: 'hide' }
  ]).split('\n')
  expect(lines.slice(1, 3)).toEqual(['(allow default)', '(deny file-write*)'])
  expect(lines.slice(-3)).toEqual([
    '(deny file-write* (subpath "/Users/u"))',
    '(allow file-write* (subpath "/Users/u/.gemini"))',
    '(deny file-read* file-write* (subpath "/Users/u/\\"v\\""))'
  ])
})

describe('createReadOnlySandbox', () => {
  const make = (o: object) =>
    createReadOnlySandbox({
      platform: 'linux',
      path: () => '/usr/bin',
      place,
      entry: () => null,
      exists: () => true,
      holds: async () => true,
      ...o
    })
  it('gives none on Windows, without the tool, or where the lock does not hold', async () => {
    expect(await make({ platform: 'win32' })(run())).toBeNull()
    expect(await make({ exists: () => false })(run())).toBeNull()
    expect(await make({ holds: async () => false })(run())).toBeNull()
  })
  it.skipIf(!posix)('keeps only a success', async () => {
    const holds = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true)
    const box = make({ holds })
    expect(await box(run())).toBeNull()
    expect((await box(run()))?.bin).toBe('/usr/bin/bwrap')
    expect((await box(run()))?.args.slice(-3)).toEqual(['--', '/usr/bin/opencode', 'acp'])
    expect(holds).toHaveBeenCalledTimes(2)
  })
  it.skipIf(!posix)('uses sandbox-exec on macOS', async () => {
    const cmd = await make({ platform: 'darwin' })(run())
    expect([cmd?.bin, cmd?.args[0], ...cmd!.args.slice(-2)]).toEqual(['/usr/bin/sandbox-exec', '-p', '/usr/bin/opencode', 'acp'])
  })
})

// ---- the real bwrap, through the same self-test the server runs ----
const root = realpathSync(mkdtempSync(join(tmpdir(), 'cb-ro-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const home = join(root, 'home')
const at = (p: string) => join(home, p)
for (const d of ['proj', '.gemini', '.grok', '.ssh', '.config/vault', '.local/share/zumibot']) mkdirSync(at(d), { recursive: true })
writeFileSync(at('.config/vault/vault.key'), 'secret')
const ENTRY = fileURLToPath(new URL('../../dist/containerEntry.mjs', import.meta.url))
const real = createReadOnlySandbox({
  platform: process.platform,
  path: () => process.env.PATH ?? '',
  place: { home, protect: [at('.local/share/zumibot')], keyDir: at('.config/vault') },
  entry: () => (existsSync(ENTRY) ? { node: process.execPath, entry: ENTRY, electronNode: false } : null)
})
const sh = (engine: SandboxRun['engine'], script: string): SandboxRun => ({
  engine,
  bin: '/bin/sh',
  args: ['-c', script],
  cwd: at('proj'),
  env: {}
})
const works = process.platform === 'linux' && (await real(sh('acp', 'true'))) !== null

describe.skipIf(!works)('the real bwrap', () => {
  it("lets the agent write its own state and nothing of the user's, with a /tmp of its own, and hides the Vault key", async () => {
    const targets = ['proj/a', '.ssh/a', '.bashrc', '.local/share/zumibot/a', '.grok/a', '.gemini/a'].map(at)
    const loose = join(tmpdir(), `cb-ro-loose-${process.pid}`)
    // No forwarder: this one is about files.
    const files = createReadOnlySandbox({
      platform: 'linux',
      path: () => process.env.PATH ?? '',
      place: { home, protect: [at('.local/share/zumibot')], keyDir: at('.config/vault') },
      entry: () => null
    })
    const cmd = (await files(
      sh(
        'agy',
        `for f in ${[...targets, loose].map((t) => `'${t}'`).join(' ')}; do echo x > "$f"; done 2>/dev/null; cat '${at('.config/vault/vault.key')}' 2>/dev/null; pwd`
      )
    ))!
    expect(execFileSync(cmd.bin, cmd.args).toString().trim()).toBe(at('proj'))
    expect(targets.filter(existsSync)).toEqual([at('.gemini/a')])
    expect(existsSync(loose)).toBe(false)
  })
  it.skipIf(!existsSync(ENTRY))(
    'an engine with a host list reaches nothing else, this machine included, and leaves no socket folder',
    async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const script = `const h=require('node:http'),n=require('node:net');const r=h.request({host:'127.0.0.1',port:3128,method:'CONNECT',path:'example.com:443'});r.on('connect',(x)=>{console.log('proxy',x.statusCode);const s=n.connect(22,'1.1.1.1');s.on('error',e=>{console.log(e.code);process.exit()})});r.end()`
      const before = readdirSync('/tmp').filter((n) => n.startsWith('cb-c-'))
      const cmd = (await real({ ...sh('agy', ''), bin: process.execPath, args: ['-e', script] }))!
      const out = await new Promise<string>((r) => execFile(cmd.bin, cmd.args, { env: { ...process.env, ...cmd.env } }, (_e, o) => r(o)))
      await cmd.dispose()
      expect(out.trim().split('\n')).toEqual(['proxy 403', 'ENETUNREACH'])
      expect(readdirSync('/tmp').filter((n) => n.startsWith('cb-c-') && !before.includes(n))).toEqual([])
    }
  )
})

it('bwrap gives a run /tmp of its own before the rules that name paths in it', () => {
  const args = bwrapArgs([{ path: '/tmp/work', how: 'read' }], '/tmp/work', true)
  expect(args).toContain('--unshare-net')
  expect(args.indexOf('--tmpfs')).toBeLessThan(args.indexOf('/tmp/work'))
})
