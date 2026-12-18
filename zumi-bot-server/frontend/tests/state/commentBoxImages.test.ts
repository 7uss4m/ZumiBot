import { describe, expect, it } from 'vitest'
import { TODO_COMMENT_FILES_MAX } from '@zumibot/shared/todos'
import { COMMENT_TOO_MANY, canPostComment, commentImages } from '../../src/state/commentBox'
import { addStaging, emptyDraftFiles, settle } from '../../src/state/draftFiles'

const att = { id: 'a1', name: 'x.png', mime: 'image/png', size: 1, kind: 'image' as const }

describe('comment box images', () => {
  it('posts with text, images or both, never while an image uploads', () => {
    expect(canPostComment('  ', emptyDraftFiles)).toBe(false)
    expect(canPostComment('hi', emptyDraftFiles)).toBe(true)
    const staging = addStaging(emptyDraftFiles, [{ key: 'k', name: 'x.png' }]).draft
    expect(canPostComment('hi', staging)).toBe(false)
    const ready = settle(staging, 'k', { ok: true, attachment: att })
    expect(canPostComment('', ready)).toBe(true)
  })

  it('keeps only images, up to the comment cap', () => {
    expect(commentImages([{ type: 'image/png' }, { type: 'text/plain' }, { type: '' }])).toEqual([{ type: 'image/png' }])
    const incoming = Array.from({ length: TODO_COMMENT_FILES_MAX + 1 }, (_, i) => ({ key: `k${i}`, name: `${i}.png` }))
    const r = addStaging(emptyDraftFiles, incoming, TODO_COMMENT_FILES_MAX, COMMENT_TOO_MANY)
    expect(r.accepted).toHaveLength(TODO_COMMENT_FILES_MAX)
    expect(r.draft.error).toBe(COMMENT_TOO_MANY)
  })
})
