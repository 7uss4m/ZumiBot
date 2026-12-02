import { describe, expect, it } from 'vitest'
import type { BrowserAction, RecTarget } from '@zumibot/shared/browserRecording'
import { RECORDING_STEPS_MAX } from '@zumibot/shared/browserRecording'
import { classifyText, classifyValue, cleanTarget, cleanText, holdsSecret, RecordingFold } from '../../src/core/browser/recordingSession'
import { SCRUB_MARGIN } from '../../src/core/browser/browserLimits'

const T = (name: string, nth = 0): RecTarget => ({ role: 'textbox', name, nth })
const granted = [
  { item: 'i1', field: 'username' as const, value: 'ada@example.com', secret: false },
  { item: 'i1', field: 'password' as const, value: 'hunter22', secret: true },
  { item: 'i2', field: 'cvc' as const, value: '123', secret: true }
]
// Every secret the vault holds, granted to this agent or not.
const secrets = { values: ['hunter22', 'other-agents-pw', 'sk-live-0123456789'], cards: ['4242424242424242'] }
const classify = (value: string, password = false) => classifyValue({ value, password, target: T('Field') }, granted, secrets)

describe('classifyValue (spec 1: secrets)', () => {
  it('a value equal to a granted password or username becomes a fill of that item and field', () => {
    expect(classify('hunter22', true)).toEqual({ op: 'fill', target: T('Field'), item: 'i1', field: 'password' })
    expect(classify('ada@example.com')).toEqual({ op: 'fill', target: T('Field'), item: 'i1', field: 'username' })
    // The same password typed into a plain text field (a "show password" toggle) is still the item's password.
    expect(classify('hunter22', false)).toMatchObject({ op: 'fill', item: 'i1', field: 'password' })
    // A granted secret that is not in the scrub list (a cvc) still maps.
    expect(classify('123')).toMatchObject({ op: 'fill', item: 'i2', field: 'cvc' })
  })
  it('a password field value no granted item holds is an unmapped password fill', () => {
    expect(classify('not-in-the-vault', true)).toEqual({ op: 'fill', target: T('Field'), item: null, field: 'password' })
  })
  it('a value that contains any item secret, granted or not, is an unmapped fill', () => {
    expect(classify('my pw is hunter22')).toEqual({ op: 'fill', target: T('Field'), item: null, field: 'password' })
    expect(classify('x other-agents-pw y')).toMatchObject({ op: 'fill', item: null, field: 'password' })
    expect(classify('key=sk-live-0123456789')).toMatchObject({ op: 'fill', item: null, field: 'password' })
    // A hand-typed card number (with the separators a person types) maps to the card number field.
    expect(classify('4242 4242 4242 4242')).toMatchObject({ op: 'fill', item: null, field: 'number' })
    expect(classify('pay 4242-4242-4242-4242 now')).toMatchObject({ op: 'fill', item: null, field: 'number' })
  })
  it('a granted secret the scrub list does not hold (a code) typed inside other text is an unmapped fill of its field', () => {
    const withCode = [...granted, { item: 'i3', field: 'code' as const, value: '482913', secret: true }]
    const step = classifyValue({ value: 'code 482913 here', password: false, target: T('Field') }, withCode, secrets)
    expect(step).toEqual({ op: 'fill', target: T('Field'), item: null, field: 'code' })
    expect(JSON.stringify(step)).not.toContain('482913')
    // A granted value that is not a secret (a username) inside other text is still literal.
    expect(classify('write to ada@example.com now')).toEqual({ op: 'type', target: T('Field'), text: 'write to ada@example.com now' })
  })
  it('holdsSecret: a scrubbed value, a card number run or a granted secret, anywhere in the text', () => {
    const withCode = [...granted, { item: 'i3', field: 'code' as const, value: '482913', secret: true }]
    expect(holdsSecret('https://x.test/?k=hunter22', withCode, secrets)).toBe(true)
    expect(holdsSecret('x 482913 y', withCode, secrets)).toBe(true)
    expect(holdsSecret('pay 4242-4242-4242-4242', withCode, secrets)).toBe(true)
    expect(holdsSecret('https://x.test/cart', withCode, secrets)).toBe(false)
    expect(holdsSecret('ada@example.com', withCode, secrets)).toBe(false)
  })
  it('anything else stays literal text, even in a password field if it is empty', () => {
    expect(classify('March')).toEqual({ op: 'type', target: T('Field'), text: 'March' })
    expect(classifyValue({ value: '', password: true, target: T('Field') }, granted, secrets)).toEqual({
      op: 'type',
      target: T('Field'),
      text: ''
    })
  })
  it('never holds the secret in the step it returns', () => {
    const inputs: [string, boolean][] = [
      ['hunter22', true],
      ['hunter22', false],
      ['my pw is hunter22', false],
      ['other-agents-pw', true],
      ['4242 4242 4242 4242', false],
      ['sk-live-0123456789', false],
      ['123', false]
    ]
    for (const [value, password] of inputs) {
      const json = JSON.stringify(classify(value, password))
      for (const s of [...secrets.values, '4242', '123']) expect(json).not.toContain(s)
      expect(json).not.toContain('"value"')
      expect(json).not.toContain('"text"')
    }
  })
  it('classifies a prompt answer the same way, so a dialog never carries a secret', () => {
    expect(classifyText('hello', granted, secrets)).toBe('literal')
    expect(classifyText('hunter22', granted, secrets)).toBe('secret')
    expect(classifyText('a hunter22 b', granted, secrets)).toBe('secret')
    expect(classifyText('ada@example.com', granted, secrets)).toBe('secret')
  })
})

describe('scrub then cut (a page string the recorder hands over longer than its limit)', () => {
  it('hides a secret in a target name and cuts after the scrub', () => {
    const t = cleanTarget({ role: 'button', name: 'Pay with hunter22 now', nth: 2 }, secrets)
    expect(t).toEqual({ role: 'button', name: 'Pay with [hidden by vault] now', nth: 2 })
    expect(JSON.stringify(t)).not.toContain('hunter22')
  })
  it('keeps the match count', () => {
    expect(cleanTarget({ role: 'button', name: 'Delete', nth: 1, of: 3 }, secrets)).toEqual({
      role: 'button',
      name: 'Delete',
      nth: 1,
      of: 3
    })
  })
  it('cuts role, name and frame to their final lengths', () => {
    const t = cleanTarget({ role: 'r'.repeat(80 + 500), name: 'n'.repeat(256 + 500), frame: 'f'.repeat(253), nth: 0 }, secrets)
    expect(t.role).toHaveLength(80)
    expect(t.name).toHaveLength(256)
    expect(t.frame).toHaveLength(253)
  })
  it('never leaves the start of a secret a limit falls inside', () => {
    // The secret begins 3 characters before the limit; the scrub sees it whole (the worker hands over SCRUB_MARGIN more).
    const name = 'a'.repeat(253) + 'sk-live-0123456789' + 'b'.repeat(SCRUB_MARGIN)
    const out = cleanText(name, 256, secrets)
    expect(out).toHaveLength(256)
    expect(out).not.toContain('sk-')
    expect(out).not.toContain('sk')
  })
})

describe('RecordingFold', () => {
  const click = (name: string, nth = 0): BrowserAction => ({ op: 'click', target: T(name, nth) })
  const type = (name: string, text: string): BrowserAction => ({ op: 'type', target: T(name), text })
  const fill = (name: string): BrowserAction => ({ op: 'fill', target: T(name), item: 'i1', field: 'password' })
  const press = (name: string): BrowserAction => ({ op: 'press', target: T(name), key: 'Enter' })

  it('drops a click right before a type or fill on the same target', () => {
    const f = new RecordingFold()
    f.push(click('Email'))
    f.push(type('Email', 'a'))
    f.push(click('Pass'))
    f.push(fill('Pass'))
    expect(f.steps).toEqual([type('Email', 'a'), fill('Pass')])
  })
  it('drops every click on that field before the typing (two clicks, then typing)', () => {
    const f = new RecordingFold()
    f.push(click('Email'))
    f.push(click('Email'))
    f.push(type('Email', 'a'))
    expect(f.steps).toEqual([type('Email', 'a')])
  })
  it('keeps a click on another target, and clicks that are not followed by typing', () => {
    const f = new RecordingFold()
    f.push(click('Email'))
    f.push(click('Other'))
    f.push(type('Email', 'a'))
    expect(f.steps).toEqual([click('Email'), click('Other'), type('Email', 'a')])
    const g = new RecordingFold()
    g.push(click('Plus'))
    g.push(click('Plus'))
    expect(g.steps).toHaveLength(2)
  })
  it('does not treat the same name with another nth as the same target', () => {
    const f = new RecordingFold()
    f.push(click('Email', 1))
    f.push(type('Email', 'a'))
    expect(f.steps).toEqual([click('Email', 1), type('Email', 'a')])
  })
  it('keeps the last of two type steps on the same target, and a type then press stays two steps', () => {
    const f = new RecordingFold()
    f.push(type('Email', 'a'))
    f.push(type('Email', 'ab'))
    expect(f.steps).toEqual([type('Email', 'ab')])
    f.push(press('Email'))
    f.push(type('Email', 'c'))
    expect(f.steps).toEqual([type('Email', 'ab'), press('Email'), type('Email', 'c')])
  })
  it('stops accepting at 200 steps', () => {
    const f = new RecordingFold()
    for (let i = 0; i < RECORDING_STEPS_MAX + 5; i++) f.push(click(`b${i}`))
    expect(f.steps).toHaveLength(RECORDING_STEPS_MAX)
    expect(f.full).toBe(true)
    expect(f.steps.at(-1)).toEqual(click(`b${RECORDING_STEPS_MAX - 1}`))
  })
  it('a full list still takes a fold that does not grow it', () => {
    const f = new RecordingFold()
    for (let i = 0; i < RECORDING_STEPS_MAX - 1; i++) f.push(click(`b${i}`))
    f.push(click('Email'))
    f.push(type('Email', 'a'))
    expect(f.steps).toHaveLength(RECORDING_STEPS_MAX)
    expect(f.steps.at(-1)).toEqual(type('Email', 'a'))
  })
  it('hands out a copy of the steps', () => {
    const f = new RecordingFold()
    f.push(click('a'))
    f.steps.length = 0
    expect(f.steps).toHaveLength(1)
  })
})
