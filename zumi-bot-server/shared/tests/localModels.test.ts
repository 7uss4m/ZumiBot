import { expect, test } from 'vitest'
import { localAddress, localMaxOutput, contextRefusal, looksLikeClaude, LOCAL_TEXT } from '../src/localModels'
import { parseAgent, serializeAgent } from '../src/frontmatter'
import { modeFits, effortFits } from '../src/chatRun'
import { modelFits } from '../src/chatModel'
import { engineCaps } from '../src/engine'

test('local address, context and models', () => {
  expect(localAddress('http://localhost:11434/')).toBe('http://localhost:11434')
  expect(localAddress('http://[::1]:1234')).toBe('http://[::1]:1234')
  for (const bad of [
    'https://ollama.com',
    'http://192.168.1.10:11434',
    'http://127.0.0.1.evil.com',
    'http://u:p@127.0.0.1',
    'http://127.0.0.1/x',
    'http://127.0.0.1?x=1',
    'http://localhost/#',
    'http://2130706433'
  ])
    expect(localAddress(bad)).toBeNull()
  expect(localMaxOutput(32_000)).toBe(8_000)
  expect(localMaxOutput(128_000)).toBe(8_192)
  expect(contextRefusal(7_999, 'none')).toBe(LOCAL_TEXT.small)
  expect(contextRefusal(8_000, 'none')).toBeNull()
  expect(contextRefusal(31_999, 'core')).toBe(LOCAL_TEXT.smallForTools)
  expect(contextRefusal(null, 'none')).toBe(LOCAL_TEXT.unknownContext)
  expect(looksLikeClaude('my-Claude-distill')).toBe(true)
  expect(looksLikeClaude('qwen3.5:9b')).toBe(false)
  expect(modelFits('local', 'org/qwen3.5:9b')).toBe(true)
  expect(modelFits('local', 'my-sonnet')).toBe(false)
  expect(modeFits('local', 'plan')).toBe(false)
  expect(effortFits('local', 'medium')).toBe(false)
  expect(
    Object.entries(engineCaps('local'))
      .filter(([, v]) => v)
      .map(([k]) => k)
      .sort()
  ).toEqual(['pause', 'compact', 'rewind', 'files', 'steer', 'resend', 'fork', 'models', 'bridges'].sort())
})
test('local keys round trip and preserve unrelated bytes', () => {
  for (const keys of ['', 'provider: local\nlocalTools: core\nlocalContext: 32000\n', 'localTools: wrong\nlocalContext: 2.5\n']) {
    const raw = `---\nname: helper\ndescription: Help\ncustom: [one, two] # keep\n${keys}---\nBody\n`
    const parsed = parseAgent(raw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(serializeAgent(raw, parsed.fields, parsed.body)).toBe(raw)
    expect(parsed.fields.localTools).toBe(keys.includes('core') ? 'core' : null)
    expect(parsed.fields.localContext).toBe(keys.includes('32000') ? 32000 : null)
    const changed = serializeAgent(raw, { ...parsed.fields, localTools: 'none', localContext: 64000 }, parsed.body)
    expect(changed).toContain('custom: [one, two] # keep')
    expect(changed).toContain('localContext: 64000')
    expect(changed.endsWith('Body\n')).toBe(true)
  }
})
