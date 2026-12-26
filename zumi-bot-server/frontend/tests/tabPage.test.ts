import { describe, expect, it } from 'vitest'
import { BROWSER_CUTS, SCRUB_MARGIN } from '@zumibot/shared/pageLimits'
import { parseTabResult } from '@zumibot/shared/webTab'
import {
  ELEMENTS_MAX,
  PATH_CAP,
  TITLE_CAP,
  fitPage,
  hideMasked,
  passiveRole,
  protectedField,
  sameElement,
  settled,
  tabOrigin
} from '../src/state/tabPage'
import { clickPicks } from '../src/state/webPick'

describe('protectedField', () => {
  it('takes passwords, codes and cards', () => {
    for (const [type, auto] of [
      ['password', ''],
      ['PASSWORD', 'off'],
      ['text', 'one-time-code'],
      ['text', 'section-pay billing CC-Number'],
      ['tel', 'cc-csc'],
      ['text', 'current-password'],
      ['', 'new-password webauthn']
    ] as const)
      expect(protectedField(type, auto), `${type} ${auto}`).toBe(true)
  })
  it('leaves other fields', () => {
    for (const auto of ['', 'tel', 'email', 'off', 'account', 'section-cc']) expect(protectedField('text', auto), auto).toBe(false)
  })
})

it('offers only ordinary pages Chrome lets us see, and never ZumiBot itself', () => {
  const server = 'https://bot.example.com'
  expect(tabOrigin('https://app.example.com:8443/a?token=1', server)).toBe('https://app.example.com:8443')
  for (const url of [undefined, '', 'about:blank', 'chrome://settings', 'file:///etc/passwd', 'https://bot.example.com/chat/1'])
    expect(tabOrigin(url, server), String(url)).toBeNull()
})

it('a toolbar click picks only in a tab that was open to us, or after a Pick that asked for it', () => {
  const c = { now: false, opening: false, offered: false, wanted: false }
  expect(clickPicks(c)).toBe(false)
  expect(clickPicks({ ...c, offered: true })).toBe(true)
  expect(clickPicks({ ...c, wanted: true })).toBe(true)
  expect(clickPicks({ ...c, offered: true, opening: true })).toBe(false)
  expect(clickPicks({ ...c, now: true, opening: true })).toBe(true)
})

describe('fitPage', () => {
  const el = (n: number) => ({ role: 'button', name: 'n'.repeat(n), text: '' })
  it('keeps a small page whole', () => {
    const r = fitPage('Hello', [el(3), el(5)], (e) => e)
    expect(r.text).toBe('Hello')
    expect(r.elements.map((e) => e.name)).toEqual(['nnn', 'nnnnn'])
  })
  it('keeps room for elements on a long page, and a margin past every limit', () => {
    const r = fitPage('x'.repeat(100_000), [el(20_000)], (e) => e)
    expect(r.elements[0]!.name).toHaveLength(BROWSER_CUTS.name + SCRUB_MARGIN)
    expect(r.text).toHaveLength(BROWSER_CUTS.pageText - 'button'.length - BROWSER_CUTS.name + SCRUB_MARGIN)
  })
  it('never makes a result the server refuses, whatever the page holds', () => {
    const huge = { role: 'r'.repeat(20_000), name: 'n'.repeat(20_000), text: 't'.repeat(20_000) }
    const { text, elements } = fitPage(
      'x'.repeat(8000),
      Array.from({ length: 5000 }, (_, i) => (i % 2 ? huge : el(40))),
      (e) => e
    )
    expect(elements.length).toBeLessThanOrEqual(ELEMENTS_MAX)
    const id = '11111111-1111-4111-8111-111111111111'
    const page = {
      title: 't'.repeat(TITLE_CAP),
      path: 'p'.repeat(PATH_CAP),
      text,
      elements: elements.map(({ role, name, text }) => ({ ref: id, role, name, text }))
    }
    expect(parseTabResult({ ok: true, page })).not.toBeNull()
  })
})

it('takes what the page draws as dots out of its text', () => {
  expect(hideMasked('Key abc123 and abc', ['abc', 'abc123', ' '])).toBe('Key (hidden) and (hidden)')
})

it('leaves out roles that only describe, and keeps what a table lets one press', () => {
  for (const role of ['presentation', 'IMG', 'heading', 'row']) expect(passiveRole(role), role).toBe(true)
  for (const role of ['button', 'gridcell', 'columnheader', 'menuitem', 'option', 'tab', 'div']) expect(passiveRole(role), role).toBe(false)
})

it('knows an element that now stands for something else', () => {
  const was = { role: 'button', name: 'Delete', near: 'Row 5 Delete' }
  expect(sameElement(was, { ...was })).toBe(true)
  for (const now of [{ near: 'Row 6 Delete' }, { name: 'Restore' }, { role: 'link' }])
    expect(sameElement(was, { ...was, ...now })).toBe(false)
})

it('waits for the page to rest, for a first change, and never past the cap', () => {
  const how = { quiet: 300, first: 700, cap: 3000 }
  const q = { ms: 400, changed: true, busy: false }
  expect(settled(q, 500, how)).toBe(true)
  expect(settled({ ...q, ms: 100 }, 500, how)).toBe(false)
  expect(settled({ ...q, busy: true }, 500, how)).toBe(false)
  expect(settled({ ...q, changed: false }, 500, how)).toBe(false)
  expect(settled({ ...q, changed: false }, 700, how)).toBe(true)
  expect(settled({ ms: 0, changed: true, busy: true }, 3000, how)).toBe(true)
})
