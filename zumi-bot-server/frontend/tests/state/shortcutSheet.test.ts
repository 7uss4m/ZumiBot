import { describe, expect, it } from 'vitest'
import { agentCommandSection, BUILTIN_COMMAND_SECTION, chordLabel, filterSections, SHORTCUT_SECTIONS } from '../../src/state/shortcutSheet'
import { filterCommands } from '../../src/state/commandInput'

describe('shortcut sheet', () => {
  it('returns all entries for a blank query', () => {
    expect(filterSections(SHORTCUT_SECTIONS, '  ')).toEqual(SHORTCUT_SECTIONS)
  })
  it('matches every word across section, label and keys', () => {
    expect(filterSections(SHORTCUT_SECTIONS, 'workflow ctrl save')[0].entries[0].label).toBe('Save workflow')
    expect(filterSections(SHORTCUT_SECTIONS, 'WORKFLOW impossible')).toEqual([])
    expect(filterSections(SHORTCUT_SECTIONS, '⌘ save')).toHaveLength(1)
  })
  it('lists card drawer navigation in To-dos', () => {
    expect(SHORTCUT_SECTIONS.find((s) => s.name === 'To-dos')?.entries).toEqual([
      { label: 'Previous card (card drawer)', keys: [['K'], ['ArrowLeft']] },
      { label: 'Next card (card drawer)', keys: [['J'], ['ArrowRight']] }
    ])
  })
  it('formats platform modifiers', () => {
    expect(chordLabel(['Mod', 'Alt', 'Shift', 'K'], true)).toBe('⌘⌥⇧K')
    expect(chordLabel(['Mod', 'Alt', 'Shift', 'K'], false)).toBe('Ctrl+Alt+Shift+K')
  })
  it('covers every built-in offered by the command menu', () => {
    const commands = filterCommands('', [], { learn: true, remember: true, reachGoal: true, autopilot: true })
    expect(BUILTIN_COMMAND_SECTION.entries.map((e) => e.keys[0][0]).sort()).toEqual(
      commands.flatMap((c) => ('builtin' in c ? ['/' + c.builtin] : [])).sort()
    )
  })
  it('adds the current agent commands', () => {
    expect(agentCommandSection([{ name: 'review', description: 'Review changes', prompt: 'Review' }])).toEqual({
      name: "This agent's commands",
      entries: [{ keys: [['/review']], label: 'Review changes' }]
    })
    expect(filterSections([agentCommandSection([])], '')).toEqual([])
  })
})
