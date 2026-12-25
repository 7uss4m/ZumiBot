import { describe, expect, it } from 'vitest'
import type { TodoItem } from '@zumibot/shared/todos'
import type { TodoProof, ProofStep } from '@zumibot/shared/proof'
import {
  activeStep,
  momentText,
  pictureBox,
  pointerAt,
  proofView,
  seekTime,
  sendText,
  pictureStops,
  pictureStep,
  proofHint,
  proofUrls
} from '../../src/state/proof'

const steps: ProofStep[] = [
  { title: 'Open board', state: 'done', atMs: 1000 },
  { title: 'Add filter', state: 'failed', atMs: 12000 }
]
const proof: TodoProof = { id: 'p', at: 1, chatId: 'c', host: 'h', state: 'ready', kind: 'clip', durationMs: 15000, steps }
const item = (patch: Partial<TodoItem> = {}) => ({ done: null, removed: null, ...patch }) as TodoItem
const options = { host: 'h', canRecord: true }
describe('proof view', () => {
  it('covers every view and recording eligibility', () => {
    expect(proofView(item(), options)).toEqual({ kind: 'off' })
    expect(proofView(item({ status: 'review' }), options)).toEqual({ kind: 'offer' })
    expect(proofView(item({ status: 'review' }), { ...options, canRecord: false })).toEqual({ kind: 'off' })
    expect(proofView(item({ proof: { ...proof, state: 'recording' } }), options)).toEqual({ kind: 'recording' })
    expect(proofView(item({ proof: { ...proof, host: 'remote' } }), options)).toEqual({ kind: 'elsewhere' })
    expect(proofView(item({ proof: { ...proof, state: 'none', reason: 'noUi' } }), options)).toEqual({
      kind: 'none',
      text: 'This change has no screen to show.'
    })
    expect(proofView(item({ proof: { ...proof, state: 'failed', kind: null, reason: 'stopped' } }), options)).toEqual({
      kind: 'none',
      text: 'The recording was stopped.'
    })
    expect(proofView(item({ proof: { ...proof, stale: true, filesChanged: true } }), options)).toEqual({
      kind: 'show',
      failed: true,
      notes: ['From before the latest changes.', 'The agent changed files while recording, so the check ran again.']
    })
    expect(proofView(item({ proof: { ...proof, steps: [] } }), options)).toEqual({ kind: 'show', failed: false, notes: [] })
  })
})
describe('proof timeline', () => {
  it('selects the last reached step, ignoring unfilmed steps', () => {
    expect(activeStep(steps, 0)).toBeNull()
    expect(activeStep(steps, 11000)).toBe(0)
    expect(activeStep([...steps, { title: 'Later', state: 'notReached', atMs: null }], 14000)).toBe(1)
    expect(momentText(steps, 12400)).toBe('0:12, step 2 (Add filter)')
  })
  it('holds across a 20 s gap, then moves straight during the last 400 ms', () => {
    const events = [
      { atMs: 0, x: 0, y: 0, kind: 'move' as const },
      { atMs: 20000, x: 1, y: 1, kind: 'move' as const }
    ]
    expect(pointerAt(events, -1)).toBeNull()
    expect(pointerAt(events, 19000)?.x).toBe(0)
    expect(pointerAt(events, 19800)?.x).toBe(0.5)
    expect(pointerAt(events, 19800)?.y).toBe(0.5)
    expect(pointerAt(events, 21000)?.x).toBe(1)
  })
  it('keeps the click ring at the click while the pointer moves, expiring after 450 ms', () => {
    const events = [
      { atMs: 0, x: 0, y: 0, kind: 'click' as const },
      { atMs: 400, x: 1, y: 1, kind: 'move' as const }
    ]
    expect(pointerAt(events, 200)?.x).toBe(0.5)
    expect(pointerAt(events, 200)?.ring).toEqual({ x: 0, y: 0, t: 200 / 450 })
    expect(pointerAt(events, 450)?.ring).toBeNull()
  })
  it('gives the picture scrubber one stop per filmed step', () => {
    expect(pictureStops([...steps, { title: 'Skipped', state: 'notReached', atMs: null }])).toEqual([1000, 12000])
  })
})

describe('files and marks', () => {
  it('names the clip or one picture per step', () => {
    expect(proofUrls('t', proof)).toEqual({
      manifest: '/api/proofs/t/p/manifest.json',
      src: '/api/proofs/t/p/clip.mp4',
      poster: '/api/proofs/t/p/poster.jpg'
    })
    expect(proofUrls('t', { ...proof, kind: 'pictures' }).pictures).toEqual(['/api/proofs/t/p/step-1.jpg', '/api/proofs/t/p/step-2.jpg'])
  })
  it('shows the first picture there is before the first moment', () => {
    expect(pictureStep([{ title: 'x', state: 'notReached', atMs: null }, ...steps], 0)).toBe(1)
    expect(pictureStep(steps, 13000)).toBe(1)
  })
  it('marks a board card only when there is something to watch', () => {
    expect(proofHint({})).toBeNull()
    expect(proofHint({ proof: { ...proof, state: 'none', kind: null } })).toBeNull()
    expect(proofHint({ proof: { ...proof, state: 'recording', kind: null } })).toBe('Recording proof')
    expect(proofHint({ proof })).toBe('Proof ready')
    expect(proofHint({ proof: { ...proof, state: 'failed' } })).toBe('Proof: a step failed')
  })
})

describe('review controls', () => {
  it('keeps annotations inside horizontal and vertical letterboxing', () => {
    expect(pictureBox(400, 400, 1600, 900)).toEqual({ left: 0, top: 87.5, width: 400, height: 225 })
    expect(pictureBox(400, 200, 100, 100)).toEqual({ left: 100, top: 0, width: 200, height: 200 })
  })
  it('clamps seeks and requires meaningful send-back text', () => {
    expect(seekTime(-10, 1000)).toBe(0)
    expect(seekTime(2000, 1000)).toBe(1000)
    expect(seekTime(NaN, 1000)).toBe(0)
    expect(sendText('  \n ')).toBeNull()
    expect(sendText('  Change this  ')).toBe('Change this')
    expect(momentText(steps, 0)).toBe('0:00')
    expect(pointerAt([], 0)).toBeNull()
  })
})
