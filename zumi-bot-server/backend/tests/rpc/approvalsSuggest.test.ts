import { describe, expect, it } from 'vitest'
import { createApprovalsHandlers, type ApprovalsHandlerDeps } from '../../src/rpc/handlers/approvalsHandlers'

const agent = (name: string, provider?: string) => ({ name, error: null, ...(provider ? { provider } : {}) })

function make(o: { audit?: boolean; rules?: string[] } = {}) {
  const asked: string[] = []
  const deps = {
    approvals: { list: () => (o.rules ?? []).map((cli) => ({ key: JSON.stringify(['cli', cli]), toolName: 'Bash', command: null, cli })) },
    approvalsChanged: () => {},
    agents: { list: async () => [agent('tester'), agent('coder', 'codex'), agent('web-dev', 'agy'), agent('zumi-bot')] },
    ...(o.audit === false
      ? {}
      : {
          audit: {
            approvedCommands: async (a: string) => {
              asked.push(a)
              return new Map([
                ['npm test', 4],
                ['npm test -- foo', 8]
              ])
            }
          }
        })
  } as unknown as ApprovalsHandlerDeps
  return { h: createApprovalsHandlers(deps), asked }
}

describe('approvals:suggest', () => {
  it('suggests a prefix the user approved often for a Claude agent', async () => {
    const { h, asked } = make()
    expect(await h['approvals:suggest']('tester', 'npm test')).toEqual([{ part: 'npm test', prefix: 'npm test', count: 12 }])
    expect(asked).toEqual(['tester'])
  })

  it('suggests for an Antigravity agent too: ZumiBot applies its prefix rules itself', async () => {
    const { h, asked } = make()
    expect(await h['approvals:suggest']('web-dev', 'npm test')).toEqual([{ part: 'npm test', prefix: 'npm test', count: 12 }])
    expect(asked).toEqual(['web-dev'])
  })

  it('gives nothing for a held rule, another engine, Zumi Bot, an unknown agent or no audit log', async () => {
    expect(await make({ rules: ['Bash(npm test:*)'] }).h['approvals:suggest']('tester', 'npm test')).toEqual([])
    expect(await make().h['approvals:suggest']('coder', 'npm test')).toEqual([])
    expect(await make().h['approvals:suggest']('zumi-bot', 'npm test')).toEqual([])
    expect(await make().h['approvals:suggest']('ghost', 'npm test')).toEqual([])
    expect(await make({ audit: false }).h['approvals:suggest']('tester', 'npm test')).toEqual([])
  })

  it('checks its args', async () => {
    const { h } = make()
    await expect(h['approvals:suggest'](5, 'x')).rejects.toThrow(/agentName must be a string/)
    await expect(h['approvals:suggest']('tester', null)).rejects.toThrow(/command must be a string/)
    await expect(h['approvals:suggest']('tester', 'x'.repeat(20_001))).rejects.toThrow(/too long/)
  })
})
