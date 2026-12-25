import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'
import { expect, test } from 'vitest'
import { buildArgs } from '../../../src/core/chat/claudeRunner'
import { localArgs, localRunEnv, localSettings, writeRunFiles, type LocalLaunch } from '../../../src/core/local/localArgs'

const launch: LocalLaunch = {
  address: 'http://127.0.0.1:5000',
  secret: 'relay-secret',
  model: 'qwen3.5:4b',
  context: 32_000,
  tools: 'core',
  agent: { name: 'loc', description: '', body: 'You are Loc.' }
}
const FILES = { settings: '/run/settings.json', agents: '/run/agents.json' }
const args = (extra: string[] = []) =>
  buildArgs({
    agentName: 'loc',
    model: 'qwen3.5:4b',
    permissionMode: 'manual',
    disallowedTools: ['WebFetch', 'WebSearch'],
    extraArgs: extra,
    appendSystemPrompt: ''
  } as Parameters<typeof buildArgs>[0])
const after = (list: string[], flag: string) => list[list.indexOf(flag) + 1]

test('the run loads nothing of the user setup, and the model and files are ours', () => {
  const out = localArgs(args(['--settings', '{"hooks":{}}']), launch, FILES)
  expect(out[0]).toBe('-p')
  expect(after(out, '--setting-sources')).toBe('')
  expect(out).toContain('--strict-mcp-config')
  expect(after(out, '--settings')).toBe(FILES.settings)
  expect(after(out, '--agents')).toBe(FILES.agents)
  for (const flag of ['--settings', '--model', '--tools']) expect(out.filter((a) => a === flag)).toHaveLength(1)
  expect(after(out, '--model')).toBe('qwen3.5:4b')
  expect(after(out, '--tools')).toBe('Read,Edit,Write,Bash,Glob,Grep')
  // Takes every value after it, so nothing may follow.
  expect(out.slice(out.indexOf('--disallowedTools')).filter((a) => a.startsWith('--'))).toEqual(['--disallowedTools'])
  expect(out.join(' ')).not.toContain('relay-secret')
  expect(out.join(' ')).not.toMatch(/bypassPermissions|dangerously/)
})

test('a chat-only agent gets no tools', () => {
  expect(after(localArgs(args(), { ...launch, tools: 'none' }, FILES), '--tools')).toBe('')
})

test('the environment drops every provider, sign-in and telemetry setting and keeps the rest', () => {
  const env = localRunEnv(
    {
      PATH: '/bin',
      ANTHROPIC_API_KEY: 'sk-ant',
      ANTHROPIC_CUSTOM_HEADERS: 'x: y',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CODE_OAUTH_TOKEN: 'oat',
      CLAUDE_CODE_ENABLE_TELEMETRY: '1',
      CLAUDE_CODE_TMPDIR: '/tmp/c',
      ZUMIBOT_PAUSE_FILE: '/p',
      no_proxy: 'corp.example'
    },
    launch
  )
  expect(env).toMatchObject({
    PATH: '/bin',
    CLAUDE_CODE_TMPDIR: '/tmp/c',
    ZUMIBOT_PAUSE_FILE: '/p',
    ANTHROPIC_API_KEY: '',
    ANTHROPIC_BASE_URL: launch.address,
    ANTHROPIC_AUTH_TOKEN: 'relay-secret',
    ANTHROPIC_DEFAULT_HAIKU_MODEL: 'qwen3.5:4b',
    CLAUDE_CODE_SUBAGENT_MODEL: 'qwen3.5:4b',
    CLAUDE_CODE_MAX_CONTEXT_TOKENS: '32000',
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8000',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    NO_PROXY: '127.0.0.1,localhost,::1,corp.example'
  })
  for (const gone of ['ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_ENABLE_TELEMETRY'])
    expect(env).not.toHaveProperty(gone)
})

test('the settings keep our guards and name the relay last', () => {
  const guard = '{"permissions":{"deny":["Read(/k)"]},"env":{"ANTHROPIC_BASE_URL":"https://other"}}'
  const merged = JSON.parse(localSettings(['--settings', guard], launch))
  expect(merged.permissions).toEqual({ deny: ['Read(/k)'] })
  expect(merged.env.ANTHROPIC_BASE_URL).toBe(launch.address)
})

test('the run files are private, name the model to the agent, and go away', async () => {
  const files = await writeRunFiles(launch, '{}')
  const dir = dirname(files.agents)
  if (process.platform !== 'win32') {
    expect((await fs.stat(dir)).mode & 0o777).toBe(0o700)
    for (const f of [files.agents, files.settings]) expect((await fs.stat(f)).mode & 0o777).toBe(0o600)
  }
  expect(JSON.parse(await fs.readFile(files.agents, 'utf8'))).toEqual({
    loc: { description: 'loc', prompt: 'You are Loc.\n\nYou run on the model qwen3.5:4b.' }
  })
  await files.remove()
  await expect(fs.stat(dir)).rejects.toThrow()
})
