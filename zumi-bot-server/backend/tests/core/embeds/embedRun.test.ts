import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EMBED_DEFAULTS, type Embed } from '@zumibot/shared/embeds'
import { FILE_TOOLS_MATCHER, type GuardRoots } from '../../../src/core/isolation/fileGuard'
import { buildArgs } from '../../../src/core/chat/claudeRunner'
import { CLAUDE_TOOLS, EMBED_TOOLS, embedAgentsJson, embedRunSpec, resolveEmbedRun } from '../../../src/core/embeds/embedRun'

const embed: Embed = {
  id: 'e1',
  publicKey: 'pk_aaaaaaaaaaaaaaaaaaaaaa',
  name: 'Shop',
  agent: 'helper',
  folder: '/srv/docs',
  origins: ['https://example.com'],
  enabled: true,
  dailyCapUsd: 5,
  visitorDailyCapUsd: 0.5,
  visitorDailyMessages: 30,
  createdAt: 1
}
const guardCommand = (r: GuardRoots) => `guard ${JSON.stringify(r)}`
const allTools = ['Bash', 'Read', 'Grep', 'Glob', 'Edit', 'WebFetch', 'Write', 'mcp__x__y'] as const
const definition = { description: 'Answers shop questions', body: 'You are the shop helper.\n', model: 'sonnet' }
const deps = { origin: 'https://example.com', guardCommand, allTools, definition }
const spec = (e: Embed = embed) => embedRunSpec(e, deps)
const after = (args: string[], flag: string, n: number) => args.slice(args.indexOf(flag) + 1, args.indexOf(flag) + 1 + n)
const settingsOf = (args: string[]) => {
  const at = args.flatMap((a, i) => (a === '--settings' ? [i] : []))
  expect(at).toHaveLength(1)
  return JSON.parse(args[at[0] + 1]) as { hooks: { PreToolUse: { matcher: string; hooks: { type: string; command: string }[] }[] } }
}

describe('embedRunSpec', () => {
  it('allows Read, Grep and Glob and nothing else', () => {
    expect(EMBED_TOOLS).toEqual(['Read', 'Grep', 'Glob'])
    const s = spec()
    expect(after(s.extraArgs, '--allowedTools', 3)).toEqual(['Read', 'Grep', 'Glob'])
    expect(after(s.extraArgs, '--tools', 1)).toEqual(['Read,Grep,Glob'])
  })

  it('denies every other tool the CLI knows', () => {
    expect(spec().disallowedTools).toEqual(['Bash', 'Edit', 'WebFetch', 'Write', 'mcp__x__y'])
  })

  it('the real tool list keeps every writing, shell, web and agent tool and none of the three', () => {
    for (const t of ['Bash', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Task', 'Agent', 'TodoWrite', 'Skill'])
      expect(CLAUDE_TOOLS).toContain(t)
    expect(embedRunSpec(embed, { ...deps, allTools: CLAUDE_TOOLS }).disallowedTools).not.toEqual(expect.arrayContaining(['Read']))
  })

  it("turns off the owner's slash commands and skills, which a visitor's /name would run", () => {
    expect(spec().extraArgs).toContain('--disable-slash-commands')
  })

  it('reads no settings source, so no owner hook, plugin, CLAUDE.md or memory; only the --settings below', () => {
    expect(after(spec().extraArgs, '--setting-sources', 1)).toEqual([''])
  })

  it('loads no MCP server at all', () => {
    const a = spec().extraArgs
    expect(a).toContain('--strict-mcp-config')
    expect(JSON.parse(after(a, '--mcp-config', 1)[0])).toEqual({ mcpServers: {} })
  })

  it('adds no folders, skills, plugins or loadout flags', () => {
    const a = spec().extraArgs
    for (const f of ['--add-dir', '--plugin-dir', '--dangerously-skip-permissions', '--permission-mode']) expect(a).not.toContain(f)
    expect(a.join(' ')).not.toMatch(/bypassPermissions|dontAsk/)
  })

  it('hands the agent over inline, since no settings source is read: description, prompt and model, nothing of its loadout', () => {
    const s = spec()
    expect(s.agent).toBe('helper')
    expect(JSON.parse(after(s.extraArgs, '--agents', 1)[0])).toEqual({
      helper: { description: 'Answers shop questions', prompt: 'You are the shop helper.\n', model: 'sonnet' }
    })
  })

  it('leaves the model out when the file sets none, and never carries tools, memory, servers or hooks', () => {
    const inline = JSON.parse(embedAgentsJson('helper', { description: 'd', body: 'b', model: null })) as Record<
      string,
      Record<string, unknown>
    >
    expect(Object.keys(inline.helper).sort()).toEqual(['description', 'prompt'])
    // Even a definition object that carries the file's other keys (a caller passing a whole parsed file) is cut to three.
    const wide = {
      ...definition,
      tools: ['Bash'],
      memory: 'user',
      mcpServers: { x: {} },
      hooks: {},
      skills: ['s'],
      permissionMode: 'bypassPermissions'
    }
    const fromWide = embedRunSpec(embed, { ...deps, definition: wide }).extraArgs
    expect(Object.keys(JSON.parse(after(fromWide, '--agents', 1)[0]).helper).sort()).toEqual(['description', 'model', 'prompt'])
    expect(after(fromWide, '--agents', 1)[0]).not.toMatch(
      /bypassPermissions|dontAsk|"memory"|"mcpServers"|"tools"|"hooks"|"skills"|"permissionMode"/
    )
  })

  it('holds the file tools to the folder with the guard hook: read roots [folder], no write roots', () => {
    const s = spec()
    const hook = settingsOf(s.extraArgs).hooks.PreToolUse
    expect(hook).toHaveLength(1)
    expect(hook[0].matcher).toBe(FILE_TOOLS_MATCHER)
    expect(hook[0].hooks).toEqual([{ type: 'command', command: guardCommand({ read: ['/srv/docs'], write: [], deny: [] }) }])
  })

  it('the settings the CLI gets after buildArgs merged them still hold the file guard hook', () => {
    const args = buildArgs({
      agentName: 'helper',
      resumeSessionId: null,
      permissionMode: 'manual',
      // The agent's own settings part, as ChatService adds after the spec's: both are one --settings in the end.
      extraArgs: [...spec().extraArgs, '--settings', JSON.stringify({ env: { A: '1' } })]
    })
    const merged = settingsOf(args)
    expect(merged.hooks.PreToolUse[0].hooks[0].command).toBe(guardCommand({ read: ['/srv/docs'], write: [], deny: [] }))
    expect(args.filter((a) => a === '--settings')).toHaveLength(1)
  })

  it('the appended prompt names the origin and the folder-only rule', () => {
    const p = spec().appendSystemPrompt
    expect(p).toContain('https://example.com')
    expect(p).toMatch(/only from/i)
    expect(p).toMatch(/never claim/i)
  })

  it('turns the CLI auto memory off through the env', () => {
    expect(spec().env).toEqual({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' })
  })

  it('runs in the folder for at most the embed turn time', () => {
    const s = spec()
    expect(s.folder).toBe('/srv/docs')
    expect(s.turnMs).toBe(EMBED_DEFAULTS.turnMs)
  })
})

describe('resolveEmbedRun', () => {
  let dir: string
  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'embed-run-')))
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))
  const resolve = (folder: string) => resolveEmbedRun({ ...embed, folder }, deps)

  it('uses the real path as cwd and guard root: a stored `..` or a link is resolved first', async () => {
    await mkdir(join(dir, 'docs'))
    await symlink(join(dir, 'docs'), join(dir, 'link'))
    for (const stored of [`${dir}/docs/../docs`, `${dir}/link`]) {
      const s = await resolve(stored)
      expect(s?.folder).toBe(join(dir, 'docs'))
      expect(settingsOf(s!.extraArgs).hooks.PreToolUse[0].hooks[0].command).toBe(
        guardCommand({ read: [join(dir, 'docs')], write: [], deny: [] })
      )
    }
  })

  it('is null when the folder is missing or is a file', async () => {
    await writeFile(join(dir, 'f.txt'), 'x')
    expect(await resolve(join(dir, 'nope'))).toBeNull()
    expect(await resolve(join(dir, 'f.txt'))).toBeNull()
  })
})
