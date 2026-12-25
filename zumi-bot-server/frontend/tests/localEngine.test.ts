import { describe, expect, it } from 'vitest'
import { engineChoices, engineTag, cliMissing } from '../src/state/agentEngine'
import { modePicker, effortPicker } from '../src/state/runPickers'
import { studioCards } from '../src/state/acpCard'

describe('Local engine display', () => {
  it('is offered and tagged', () => {
    expect(engineChoices(null, { found: true, models: [] }).find((c) => c.value === 'local')).toMatchObject({
      disabled: false,
      provider: 'local'
    })
    expect(engineTag({ provider: 'local' })).toBe('Local')
  })
  it('shows Ask permissions and no hosted controls', () => {
    expect(modePicker('local', {}).options.map((o) => o.value)).toEqual(['manual'])
    expect(effortPicker('local', {})).toBeNull()
    expect(studioCards('local')).toMatchObject({ loadout: false, browser: false, recall: false, coach: false })
    // It runs through the claude CLI; the model server is checked when a send runs.
    expect(cliMissing('local', true, undefined)).toBeNull()
    expect(cliMissing('local', false, undefined)).toBe('Claude CLI not found')
  })
})
