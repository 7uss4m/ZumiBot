import { describe, expect, it } from 'vitest'
import { agentLook } from '../src/galleryAgent.ts'

describe('agentLook', () => {
  const file = (extra: string) => `---\nname: helper\ndescription: x\n${extra}---\nbody\n`

  it('falls back', () => {
    expect(agentLook('helper', file(''))).toEqual({ name: 'helper', shape: 'robot', color: null })
    expect(agentLook('helper', file('icon: banana\n'))).toEqual({ name: 'helper', shape: 'robot', color: null })
    expect(agentLook('helper', file('color: teal\n'))).toEqual({ name: 'helper', shape: 'robot', color: null })
    expect(agentLook('helper', 'not an agent')).toEqual({ name: 'helper', shape: 'robot', color: null })
  })

  it('keeps a known icon and color', () => {
    expect(agentLook('helper', file('icon: cat\ncolor: red\n'))).toEqual({ name: 'helper', shape: 'cat', color: 'red' })
  })
})
