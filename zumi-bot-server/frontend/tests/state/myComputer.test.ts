import { describe, expect, it } from 'vitest'
import { myComputerLine } from '../../src/state/myComputer'

describe('myComputerLine', () => {
  it('hides the line when the status is absent', () => {
    expect(myComputerLine(undefined)).toBeNull()
  })

  it('shows readiness when no prerequisites are missing', () => {
    expect(myComputerLine({ missing: [] })).toEqual({ text: 'My computer: ready', command: null, warning: null })
  })

  it('names a missing program', () => {
    expect(myComputerLine({ missing: ['cua-driver'] })).toEqual({
      text: 'My computer: unavailable (missing: cua-driver)',
      command: null,
      warning: null
    })
  })

  it('gives the extension command with a warning', () => {
    expect(myComputerLine({ missing: ['the GNOME helper extension'] })).toEqual({
      text: 'My computer: needs the GNOME helper extension. Run this, then sign out and in once.',
      command: '~/.cua-driver/packages/current/wayland-helper/install.sh',
      warning: 'This extension lets any program running as you take screenshots and switch windows without asking.'
    })
  })

  it('keeps other prerequisites visible alongside extension setup', () => {
    const line = myComputerLine({ missing: ['cua-driver', 'the GNOME helper extension', 'Python 3 with GObject (python3-gi)'] })
    expect(line?.text).toContain('Install cua-driver first.')
    expect(line?.text).toContain('Install the python3-gi package.')
    expect(line?.command).toBe('~/.cua-driver/packages/current/wayland-helper/install.sh')
    expect(line?.warning).toContain('without asking')
  })

  it.each([
    ['a desktop session', 'Sign in to your Linux desktop'],
    ['GNOME 45 to 49', 'Ubuntu on Xorg']
  ])('says what to do when missing %s', (reason, fix) => {
    const line = myComputerLine({ missing: [reason] })
    expect(line?.text).toContain(reason)
    expect(line?.text).toContain(fix)
    expect(line?.command).toBeNull()
  })
})
