import { describe, expect, it } from 'vitest'
import type { AgentSummary } from '@zumibot/shared/types'
import { agentFolder } from '../../src/core/agents/agentFolder'

const agent = (name: string, extra: Partial<AgentSummary> = {}): AgentSummary => ({
  filePath: `/agents/${name}.md`,
  name,
  description: '',
  color: null,
  icon: null,
  error: null,
  builtIn: false,
  ...extra
})
const dirs = new Set(['/last'])
const isDir = async (p: string) => dirs.has(p)

describe('agentFolder', () => {
  it("prefers the agent's default folder to its last one", async () => {
    expect(await agentFolder('a', [agent('a', { defaultFolder: '/own' })], '/last', isDir)).toBe('/own')
  })
  it('falls back to the last folder while it is a folder, else null', async () => {
    expect(await agentFolder('a', [agent('a')], '/last', isDir)).toBe('/last')
    expect(await agentFolder('a', [agent('a')], '/deleted', isDir)).toBeNull()
    expect(await agentFolder('a', [agent('a')], undefined, isDir)).toBeNull()
  })
  it("ignores a broken or other agent's default folder", async () => {
    expect(await agentFolder('a', [agent('a', { defaultFolder: '/own', error: 'bad' })], '/last', isDir)).toBe('/last')
    expect(await agentFolder('a', [agent('b', { defaultFolder: '/own' })], undefined, isDir)).toBeNull()
  })
})
