import { describe, expect, it } from 'vitest'
import { ACP_TEXT, refusedArg } from '@zumibot/shared/acp'
import { AGUI_TEXT } from '@zumibot/shared/agui'
import { engineCaps, spendCapRefusal } from '@zumibot/shared/engine'
import { parseAgent, type AgentFields } from '@zumibot/shared/frontmatter'
import { agentSaveChecks } from '../../src/core/agents/agentSaveChecks'

const fieldsOf = (head: string): AgentFields => {
  const p = parseAgent(`---\nname: gem\ndescription: Gemini\n${head}---\nYou help.\n`)
  if (!p.ok) throw new Error('bad test agent')
  return p.fields
}
const deps = { caps: engineCaps }

describe('agentSaveChecks', () => {
  it('requires a Local model', async () => {
    expect(await agentSaveChecks(fieldsOf('provider: local\n'), deps)).toBe('A Local agent needs a model.')
  })
  it('passes a clean agent', async () => {
    expect(await agentSaveChecks(fieldsOf(''), deps)).toBeNull()
    expect(await agentSaveChecks(fieldsOf('provider: codex\ndailySpendCap: 5\n'), deps)).toBeNull()
  })

  it('refuses an ACP argument that skips approval, naming the flag', async () => {
    const args = ['--acp', '--yolo']
    const f = fieldsOf('provider: acp\nacp:\n  command: gemini\n  args: ["--acp", "--yolo"]\n')
    expect(await agentSaveChecks(f, deps)).toBe(ACP_TEXT.refusedArg(refusedArg(args)!))
  })

  it('refuses a daily cap on an engine that reports no cost', async () => {
    const f = fieldsOf('provider: acp\nacp:\n  command: gemini\n  args: ["--acp"]\ndailySpendCap: 5\n')
    expect(await agentSaveChecks(f, deps)).toBe(spendCapRefusal('acp', 'gem'))
  })

  it('reads the caps it is given, not the engine', async () => {
    const f = fieldsOf('dailySpendCap: 5\n')
    expect(await agentSaveChecks(f, { caps: (e) => ({ ...engineCaps(e), cost: false }) })).toBe(spendCapRefusal('claude', 'gem'))
  })

  describe('a remote agent', () => {
    const remote = (endpoint: string) => fieldsOf(`provider: ag-ui\nagui:\n  endpoint: ${endpoint}\n`)
    const lookup = (addresses: string[]) => async () => addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))

    it('passes a public address', async () => {
      const aguiEndpoint = { allowLocal: false, lookup: lookup(['93.184.216.34']) }
      expect(await agentSaveChecks(remote('https://agents.example.com/run'), { ...deps, aguiEndpoint })).toBeNull()
    })

    it('refuses a private, loopback or mixed answer with the sentence', async () => {
      for (const a of [['10.0.0.5'], ['127.0.0.1'], ['93.184.216.34', '192.168.1.2']]) {
        const aguiEndpoint = { allowLocal: false, lookup: lookup(a) }
        expect(await agentSaveChecks(remote('https://agents.example.com/run'), { ...deps, aguiEndpoint })).toBe(
          AGUI_TEXT.notPublic('agents.example.com')
        )
      }
    })

    it('refuses plain http and a private literal address, and without a lookup option still checks', async () => {
      expect(await agentSaveChecks(remote('http://127.0.0.1:9/run'), deps)).toBe(AGUI_TEXT.endpointInvalid)
      expect(await agentSaveChecks(remote('https://10.1.2.3/run'), deps)).toBe(AGUI_TEXT.notPublic('10.1.2.3'))
    })

    it('resolve: false skips the lookup of the host but keeps the shape check', async () => {
      const calls: string[] = []
      const aguiEndpoint = {
        allowLocal: false,
        lookup: async (h: string) => {
          calls.push(h)
          return [{ address: '10.0.0.5', family: 4 }]
        }
      }
      expect(await agentSaveChecks(remote('https://agents.example.com/run'), { ...deps, aguiEndpoint }, { resolve: false })).toBeNull()
      expect(calls).toEqual([])
      expect(await agentSaveChecks(remote('http://agents.example.com/run'), { ...deps, aguiEndpoint }, { resolve: false })).toBe(
        AGUI_TEXT.endpointInvalid
      )
      // With the lookup (the default) the same endpoint is refused.
      expect(await agentSaveChecks(remote('https://agents.example.com/run'), { ...deps, aguiEndpoint })).toBe(
        AGUI_TEXT.notPublic('agents.example.com')
      )
      expect(calls).toEqual(['agents.example.com'])
    })

    it('allows a loopback endpoint under the dev hook', async () => {
      expect(await agentSaveChecks(remote('http://127.0.0.1:9/run'), { ...deps, aguiEndpoint: { allowLocal: true } })).toBeNull()
    })
  })
})
