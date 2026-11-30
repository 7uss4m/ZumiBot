import { describe, expect, it } from 'vitest'
import { ZUMI_BOT_BLURB, ZUMI_BOT_NAME, agentBlurb } from '../src/zumiBot'

describe('agentBlurb', () => {
  it("shows people Zumi Bot's own line, not its description written for Claude", () => {
    expect(agentBlurb({ name: ZUMI_BOT_NAME, description: 'never delegate to it as a subagent', builtIn: true })).toBe(ZUMI_BOT_BLURB)
  })
  it("keeps any other agent's description, even one named zumi-bot that is not built in", () => {
    expect(agentBlurb({ name: 'reviewer', description: 'Reviews code', builtIn: false })).toBe('Reviews code')
    expect(agentBlurb({ name: ZUMI_BOT_NAME, description: 'mine', builtIn: false })).toBe('mine')
  })
})
