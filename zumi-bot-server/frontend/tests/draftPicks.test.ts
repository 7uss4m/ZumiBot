import { describe, expect, it, vi } from 'vitest'
import { PICKS_PER_MESSAGE_MAX, type PickChip, type PickMark } from '@zumibot/shared/picks'
import { addPick, changeLocal, keepPicks, localPick, removePick, setRole, withoutCrops } from '../src/state/draftPicks'

const chip = (n: number, role: PickChip['role'] = 'target'): PickChip => ({
  id: `abcdefghij${String(n).padStart(2, '0')}`,
  role,
  label: `button ${n}`,
  page: 'http://localhost:4200/'
})

describe('draftPicks', () => {
  it('addPick adds a chip', () => {
    const r = addPick([], chip(1))
    expect(r).toEqual({ draft: [chip(1)], error: null })
  })

  it('addPick caps at 5 with the error', () => {
    let d: PickChip[] = []
    for (let i = 0; i < PICKS_PER_MESSAGE_MAX; i++) d = addPick(d, chip(i)).draft
    const r = addPick(d, chip(9))
    expect(r.draft).toBe(d)
    expect(r.draft).toHaveLength(5)
    expect(r.error).toBe('Up to 5 picked elements a message')
  })

  it('addPick ignores a repeated id', () => {
    const r = addPick([chip(1)], { ...chip(1), role: 'reference' })
    expect(r.draft).toEqual([chip(1)])
    expect(r.error).toBeNull()
  })

  it('setRole flips one chip', () => {
    const d = setRole([chip(1), chip(2)], chip(2).id, 'reference')
    expect(d.map((c) => c.role)).toEqual(['target', 'reference'])
  })

  it('removePick drops one chip', () => {
    expect(removePick([chip(1), chip(2)], chip(1).id)).toEqual([chip(2)])
  })

  describe('picks from the user’s own Chrome', () => {
    const page = { tag: 'button', className: 'cta big', selectors: ['#go'], html: '<button>' }
    const local = (key: string) =>
      localPick({
        key,
        role: 'target',
        got: { page: 'https://a.test/', box: {} as never, part: {} as never, shotWidth: 1, style: {}, withText: page, noText: page },
        shot: 'data:image/png;base64,QUJD',
        picture: true,
        text: true
      })
    it('are kept at Send, in order, with the role and switches as they are then', async () => {
      const record = vi.fn(async () => chip(7))
      const discard = vi.fn(async () => undefined)
      const d = setRole(changeLocal([chip(1), local('a')], 'local-a', { picture: false }), 'local-a', 'reference')
      const kept = await keepPicks(d, { record, discard })
      expect(kept.refs).toEqual([
        { id: chip(1).id, role: 'target' },
        { id: chip(7).id, role: 'reference' }
      ])
      expect(record).toHaveBeenCalledWith(expect.objectContaining({ role: 'reference', image: null }))
      await kept.undo()
      expect(discard).toHaveBeenCalledWith([chip(7).id])
    })
    it('are taken back when one is refused', async () => {
      const record = vi.fn().mockResolvedValueOnce(chip(7)).mockRejectedValueOnce(new Error('no'))
      const discard = vi.fn(async () => undefined)
      await expect(keepPicks([local('a'), local('b')], { record, discard })).rejects.toThrow('no')
      expect(discard).toHaveBeenCalledWith([chip(7).id])
    })
  })

  it('withoutCrops leaves the files a pick did not make', () => {
    const file = (id: string) => ({ id, name: `${id}.png`, size: 1, mime: 'image/png' })
    const picks: PickMark[] = [
      { ...chip(1), attachmentId: 'a1' },
      { ...chip(2), noImage: true }
    ]
    const all = [file('a1'), file('a2')]
    expect(withoutCrops(all, picks).map((a) => a.id)).toEqual(['a2'])
    expect(withoutCrops(all, undefined)).toBe(all)
  })
})
