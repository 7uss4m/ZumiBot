import { describe, expect, it } from 'vitest'
import { browserToolCommand, browserTools } from '../../src/core/browser/browserTools'

describe('agent browser tools and the replay-only ops', () => {
  it('offers no tool for find, press or grab', () => {
    const names = browserTools.map((t) => t.name)
    for (const op of ['find', 'settle', 'press', 'grab']) expect(names).not.toContain(`browser_${op}`)
  })

  it('refuses them by name and by a smuggled op', () => {
    for (const name of ['browser_find', 'browser_settle', 'browser_press', 'browser_grab'])
      expect(() => browserToolCommand(name, {})).toThrow()
    expect(() => browserToolCommand('browser_click', { op: 'find', target: { role: 'button', name: 'x', nth: 0 } })).toThrow()
  })
})
