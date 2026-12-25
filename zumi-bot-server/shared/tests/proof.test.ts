import { describe, expect, it } from 'vitest'
import { ProofClock, ProofTimeline, proofReasonText, type ProofReason } from '../src/proof'

describe('proof', () => {
  it('keeps action padding inclusively', () => {
    const t = new ProofTimeline()
    t.begin('a', 1000)
    t.end('a', 1200)
    for (const tick of [500, 1000, 2400]) expect(t.kept(tick, 10000)).toBe(true)
    for (const tick of [499, 2401]) expect(t.kept(tick, 10000)).toBe(false)
  })
  it('joins overlapping windows and leaves distant gaps cut', () => {
    const t = new ProofTimeline()
    t.begin('a', 1000)
    t.end('a', 1100)
    t.begin('b', 2500)
    t.end('b', 2600)
    t.begin('c', 9000)
    t.end('c', 9100)
    for (const tick of [2000, 2300]) expect(t.kept(tick, 20000)).toBe(true)
    expect(t.kept(5000, 20000)).toBe(false)
  })
  it('waits for future padding unless an open action holds the tick', () => {
    const t = new ProofTimeline()
    expect(t.kept(1000, 1499)).toBeNull()
    expect(t.kept(1000, 1500)).toBe(false)
    t.begin('a', 1000)
    expect(t.kept(1000, 1000)).toBe(true)
  })
  it('keeps an open action until ended', () => {
    const t = new ProofTimeline()
    t.begin('a', 1000)
    expect(t.kept(100000, 100000)).toBe(true)
    t.end('a', 1200)
    expect(t.kept(100000, 100500)).toBe(false)
  })
  it('maps cut moments forward to the next written tick', () => {
    const c = new ProofClock()
    for (const start of [500, 5000]) for (let i = 0; i <= 10; i++) c.wrote(start + i * 40)
    expect(c.clipMs(5000)).toBe(440)
    expect(c.clipMs(3000)).toBe(c.clipMs(5000))
    expect(c.clipMs(9999)).toBeNull()
    expect(c.durationMs()).toBe(880)
  })
  it('gives each reason its sentence and preserves the agent reason', () => {
    const sentences = {
      noUi: 'This change has no screen to show.',
      appNotStarted: 'The app did not start.',
      noBrowser: 'This server has no browser to film with.',
      browserBusy: "The agent's browser was in use.",
      vault: 'The Vault could not be read, so nothing was filmed.',
      approval: 'Nobody approved starting the app.',
      stopped: 'The recording was stopped.',
      timeLimit: 'The recording took longer than 10 minutes.',
      restarted: 'The server restarted during the recording.',
      noTools: "This agent's engine cannot record."
    }
    for (const [reason, sentence] of Object.entries(sentences)) expect(proofReasonText({ reason: reason as ProofReason })).toBe(sentence)
    expect(proofReasonText({ reason: 'other', said: 'No controls' })).toBe('No controls')
    expect(proofReasonText({ reason: 'other', said: '' })).toBe('The agent gave no reason.')
  })
})
