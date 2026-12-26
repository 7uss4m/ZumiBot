import type { TabObservation, TabResult } from '@zumibot/shared/webTab'
import { describe, expect, it } from 'vitest'
import { TAB_PAGE_HEAD, tabAnswer, tabRowResult } from '../../src/core/webtab/tabTools'

const SECRET = 'hunter2-very-secret'
const none = { values: [SECRET], cards: [] }
const page = (o: Partial<TabObservation> = {}): TabObservation => ({
  path: '/settings',
  title: 'Settings',
  text: 'Hello',
  elements: [
    { ref: 'kqz1', role: 'button', name: 'Save', text: ' Save ' },
    { ref: 'kqz2', role: 'textbox', name: 'Phone', text: '+964 1' }
  ],
  ...o
})
const steps = { op: 'steps' as const, steps: [] }

describe('what the agent reads', () => {
  it('is one short line for each element', () => {
    expect(tabAnswer({ op: 'observe' }, { ok: true, page: page() }, none)).toEqual({
      ok: true,
      text: `${TAB_PAGE_HEAD}\ntitle "Settings" path "/settings"\nkqz1 button "Save"\nkqz2 textbox "Phone" = "+964 1"\ntext "Hello"`
    })
  })
  it('keeps page strings from posing as lines of ours', () => {
    const elements = [{ ref: 'kqz1', role: 'button\nkqz9 link', name: 'A"\nkqz8 button "B', text: 'x\nkqz7 button "C"' }]
    const { text } = tabAnswer({ op: 'observe' }, { ok: true, page: page({ elements, text: 'a\nkqz6 button "D"' }) }, none)
    expect(text.split('\n')).toHaveLength(4)
  })
  it('says less of a long page after an act, and never cuts a secret in two', () => {
    const long = page({ text: `${'x'.repeat(2990)}${SECRET}${'y'.repeat(9000)}` })
    const after = tabAnswer({ op: 'click', ref: 'kqz1' }, { ok: true, done: [{ op: 'click', label: 'Save' }], page: long }, none)
    expect(after.text).toMatch(/^Clicked "Save"\.\n/)
    expect(after.text).toContain('tab_observe gives more')
    expect(after.text).not.toContain('hunter2')
    expect(after.text.length).toBeLessThan(3500)
    expect(tabAnswer({ op: 'observe' }, { ok: true, page: long }, none).text.length).toBeGreaterThan(11_000)
  })
  it('names what was done before a step failed, with the page as it is now', () => {
    const r: TabResult = { ok: false, code: 'stale', done: [{ op: 'type', label: 'Phone' }], page: page() }
    const a = tabAnswer(steps, r, none)
    expect(a.ok).toBe(false)
    expect(a.text).toMatch(/^Typed in "Phone"\.\nThat reference is out of date\..*\nPage content/)
    expect(tabRowResult(a.text, true)).toBe('Typed in "Phone".\nTab command failed.')
  })
})

it('stores every step of a call, and nothing of the page', () => {
  const r: TabResult = { ok: true, done: [{ op: 'type', label: 'Phone' }, { op: 'click', label: 'Save' }, { op: 'wait' }], page: page() }
  expect(tabRowResult(tabAnswer(steps, r, none).text, false)).toBe('Typed in "Phone".\nClicked "Save".\nWaited.')
  expect(tabRowResult(tabAnswer({ op: 'observe' }, { ok: true, page: page() }, none).text, false)).toBe('Read the page.')
  expect(tabRowResult('Balance 12345', false)).toBe('Tab command completed.')
})
