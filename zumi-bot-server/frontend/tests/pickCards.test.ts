import { describe, expect, it } from 'vitest'
import type { PickCard } from '@zumibot/shared/picks'
import { RECENT_MESSAGES, beforeWidthPct, compareImages, groupCards, nudge, slidePos, statusLine } from '../src/state/pickCards'

const CHAT = 'chat-1'
const card = (o: Partial<PickCard> = {}): PickCard => ({
  pickId: 'aaaaaaaaaaaa',
  messageId: 'm1',
  messageText: 'make it blue',
  label: 'button.cta 100×20',
  page: 'http://localhost:4200/x',
  references: [],
  before: `/api/browser-shots/${CHAT}/pick-aaaaaaaaaaaa.png`,
  after: `/api/browser-shots/${CHAT}/pick-aaaaaaaaaaaa-after.png`,
  state: 'done',
  notes: [],
  agent: 'dev',
  afterAt: 7,
  ts: 100,
  ...o
})

describe('groupCards', () => {
  it('folds past three messages', () => {
    const cards = [1, 2, 3, 4, 5].map((n) => card({ pickId: `p${n}`, messageId: `m${n}`, ts: n * 10 }))
    cards.push(card({ pickId: 'p5b', messageId: 'm5', ts: 50 }))
    const { recent, earlier } = groupCards(cards)
    expect(RECENT_MESSAGES).toBe(3)
    expect(recent.map((g) => g.map((c) => c.pickId))).toEqual([['p5', 'p5b'], ['p4'], ['p3']])
    expect(earlier.map((g) => g.map((c) => c.pickId))).toEqual([['p2'], ['p1']])
  })

  it('answers nothing for no cards', () => {
    expect(groupCards([])).toEqual({ recent: [], earlier: [] })
  })
})

describe('compareImages', () => {
  it('before mode puts the before-shot left and the after-shot right', () => {
    const c = card()
    const { left, right } = compareImages(CHAT, c, 'before')
    expect(left).toBe(c.before)
    expect(right).toBe(`${c.after}?v=7`)
  })

  it('in reference mode uses the chosen reference', () => {
    const c = card({
      references: [
        { pickId: 'rrrrrrrrrrr1', label: 'r1' },
        { pickId: 'rrrrrrrrrrr2', label: 'r2' }
      ]
    })
    expect(compareImages(CHAT, c, 'reference', 'rrrrrrrrrrr2').left).toBe(`/api/browser-shots/${CHAT}/pick-rrrrrrrrrrr2.png`)
    // No choice yet: the first reference. An id the card does not list is not trusted either.
    expect(compareImages(CHAT, c, 'reference').left).toBe(`/api/browser-shots/${CHAT}/pick-rrrrrrrrrrr1.png`)
    expect(compareImages(CHAT, c, 'reference', '../x').left).toBe(`/api/browser-shots/${CHAT}/pick-rrrrrrrrrrr1.png`)
  })

  it('without a reference, reference mode falls back to the before-shot', () => {
    const c = card()
    expect(compareImages(CHAT, c, 'reference').left).toBe(c.before)
  })

  it('without an after-shot has right null', () => {
    expect(compareImages(CHAT, card({ after: null, state: 'waiting' }), 'before').right).toBeNull()
  })

  it('busts the cache by the shot time, else the message time', () => {
    expect(compareImages(CHAT, card({ afterAt: undefined }), 'before').right).toMatch(/\?v=100$/)
    expect(compareImages(CHAT, card({ afterAt: 8 }), 'before').right).toMatch(/\?v=8$/)
  })
})

describe('nudge', () => {
  it('moves by 5 percent and jumps to the ends', () => {
    expect(nudge(0.5, 'ArrowRight')).toBeCloseTo(0.55)
    expect(nudge(0.5, 'ArrowLeft')).toBeCloseTo(0.45)
    expect(nudge(0.3, 'Home')).toBe(0)
    expect(nudge(0.3, 'End')).toBe(1)
    expect(nudge(0.3, 'a')).toBe(0.3)
  })

  it('clamps', () => {
    expect(nudge(0.98, 'ArrowRight')).toBe(1)
    expect(nudge(0.02, 'ArrowLeft')).toBe(0)
  })
})

describe('slidePos', () => {
  it('maps a pointer to 0..1 across the box and clamps', () => {
    expect(slidePos(150, 100, 200)).toBe(0.25)
    expect(slidePos(50, 100, 200)).toBe(0)
    expect(slidePos(900, 100, 200)).toBe(1)
    expect(slidePos(5, 0, 0)).toBe(0.5)
  })
})

describe('beforeWidthPct', () => {
  it('draws the before-shot at the after-shot scale, so a different size keeps its pixels', () => {
    expect(beforeWidthPct(200, 400)).toBe(50)
    expect(beforeWidthPct(400, 400)).toBe(100)
    expect(beforeWidthPct(800, 400)).toBe(200)
  })

  it('falls back to the full width until both sizes are known', () => {
    expect(beforeWidthPct(0, 400)).toBe(100)
    expect(beforeWidthPct(200, 0)).toBe(100)
  })
})

describe('statusLine', () => {
  it('for each note', () => {
    expect(statusLine(card({ state: 'waiting', after: null }))).toBe('Waiting for the rebuild…')
    expect(statusLine(card({ notes: ['byBox'] }))).toBe('Matched by box')
    expect(statusLine(card({ notes: ['noReload'] }))).toBe('No reload seen: the dev server may not serve this folder, or the build failed')
    expect(statusLine(card({ notes: ['noWrites'] }))).toBe('No file changes in this turn')
    expect(statusLine(card({ notes: ['laterTurn'] }))).toBe('Taken after a later message started')
    expect(statusLine(card({ notes: ['reopened'] }))).toBe('Page reopened')
    expect(statusLine(card({ notes: ['byBox', 'reopened'] }))).toBe('Matched by box · Page reopened')
    expect(statusLine(card())).toBe('')
  })

  it('shows the error of a failed card, and a shot in progress', () => {
    expect(statusLine(card({ state: 'failed', after: null, error: 'Browser busy' }))).toBe('Browser busy')
    expect(statusLine(card({ state: 'failed', after: null }))).toBe('The shot failed')
    expect(statusLine(card({ state: 'shooting', after: null }))).toBe('Taking the shot…')
  })
})
