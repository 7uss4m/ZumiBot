import { describe, expect, it } from 'vitest'
import { PICK_HTML_MAX, PICK_SELECTOR_MAX } from '@zumibot/shared/picks'
import { cleanHover, cleanPick, validPickRequest } from '../../src/core/browser/browserPick'
import { SCRUB_MARGIN } from '../../src/core/browser/browserLimits'

const box = { x: 10, y: 20, width: 100, height: 40, scrollX: 0, scrollY: 400, viewportWidth: 1280, viewportHeight: 800 }
const good = {
  tag: 'BUTTON',
  className: 'btn primary',
  selectors: ['#save', 'body > button'],
  box,
  html: '<button>Save</button>',
  style: { color: 'rgb(0, 0, 0)' },
  url: 'http://127.0.0.1/pick',
  title: 'Pick',
  base64: 'AAAA',
  width: 100,
  height: 40
}

describe('cleanPick', () => {
  it('drops unknown fields and non-string selectors', () => {
    const clean = cleanPick({
      ...good,
      evil: 'x',
      selectors: ['#save', 5, {}, null, '', '[data-x="y"]'],
      style: { color: 'red', 'not-a-prop': 'x' },
      box: { ...box, extra: 1 }
    })
    expect(clean).toEqual({
      label: 'button.btn 100×40',
      selectors: ['#save', '[data-x="y"]'],
      box,
      html: '<button>Save</button>',
      style: { color: 'red' },
      url: 'http://127.0.0.1/pick',
      title: 'Pick',
      base64: 'AAAA',
      width: 100,
      height: 40
    })
  })

  it('cuts html to PICK_HTML_MAX + SCRUB_MARGIN and selectors to PICK_SELECTOR_MAX, and keeps five selectors', () => {
    const clean = cleanPick({
      ...good,
      html: 'h'.repeat(PICK_HTML_MAX + SCRUB_MARGIN + 50),
      selectors: Array.from({ length: 8 }, (_, k) => String(k).repeat(PICK_SELECTOR_MAX + 20))
    })!
    expect(clean.html).toHaveLength(PICK_HTML_MAX + SCRUB_MARGIN)
    expect(clean.selectors).toHaveLength(5)
    expect(clean.selectors.every((s) => s.length === PICK_SELECTOR_MAX)).toBe(true)
  })

  it('refuses NaN box values', () => {
    expect(cleanPick({ ...good, box: { ...box, y: NaN } })).toBeNull()
    expect(cleanPick({ ...good, box: { ...box, scrollY: Infinity } })).toBeNull()
    expect(cleanPick({ ...good, box: { ...box, width: '100' } })).toBeNull()
    expect(cleanPick({ ...good, base64: '' })).toBeNull()
    expect(cleanPick(null)).toBeNull()
  })
})

describe('cleanHover', () => {
  it('builds the label from tag, first class and size', () => {
    expect(cleanHover({ rect: { x: 1, y: 2, width: 100.4, height: 39.6 }, tag: 'BUTTON', className: 'btn primary' })).toEqual({
      rect: { x: 1, y: 2, width: 100.4, height: 39.6 },
      label: 'button.btn 100×40'
    })
    expect(cleanHover({ rect: { x: 1, y: 2, width: 5, height: 5 }, tag: 'div', className: 7 })!.label).toBe('div 5×5')
  })
  it('refuses a rect that is not finite numbers', () => {
    expect(cleanHover({ rect: { x: NaN, y: 2, width: 5, height: 5 }, tag: 'div', className: '' })).toBeNull()
    expect(cleanHover({ rect: { x: 1, y: 2, width: 5, height: 5 }, tag: 5, className: '' })).toBeNull()
  })
})

describe('validPickRequest', () => {
  it('needs finite x and y and a boolean hover', () => {
    expect(validPickRequest({ x: 1, y: 2, hover: false })).toBe(true)
    expect(validPickRequest({ x: NaN, y: 2, hover: false })).toBe(false)
    expect(validPickRequest({ x: 1, y: 2 })).toBe(false)
    expect(validPickRequest(null)).toBe(false)
  })
})
