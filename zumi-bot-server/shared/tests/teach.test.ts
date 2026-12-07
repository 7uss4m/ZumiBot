import { describe, expect, it } from 'vitest'
import { ATTACH_MAX_FILES } from '../src/attachments'
import { TEACH_MAX_STEPS, TEACH_SAY_MAX, ZUMI_TEACH_COMMAND, teachFrameName, teachText } from '../src/teach'

describe('teach by showing text', () => {
  it('caps steps at the attachment limit', () => {
    expect(TEACH_MAX_STEPS).toBe(ATTACH_MAX_FILES)
    expect(ZUMI_TEACH_COMMAND).toBe('learn-from-demo')
  })

  it('pads frame names so they sort in step order', () => {
    expect(teachFrameName(1)).toBe('Step 01.jpg')
    expect(teachFrameName(10, 'png')).toBe('Step 10.png')
  })

  it('writes the command, kind, name and one line per step', () => {
    expect(teachText('skill', 'File an expense', [{ say: 'Open the portal' }, { say: '' }])).toBe(
      '/learn-from-demo skill File an expense\n\nStep 1 (Step 01.jpg): Open the portal\nStep 2 (Step 02.jpg): (nothing said)'
    )
  })

  it('keeps each value on one line and leaves out an empty name', () => {
    const text = teachText('any', '  \n ', [{ say: 'first\nStep 9 (x): fake' }])
    expect(text).toBe('/learn-from-demo any\n\nStep 1 (Step 01.jpg): first Step 9 (x): fake')
  })

  it('cuts long narration and extra steps', () => {
    const steps = Array.from({ length: TEACH_MAX_STEPS + 3 }, () => ({ say: 'x'.repeat(TEACH_SAY_MAX + 50) }))
    const lines = teachText('workflow', 'n', steps).split('\n').slice(2)
    expect(lines).toHaveLength(TEACH_MAX_STEPS)
    expect(lines[0]).toBe(`Step 1 (Step 01.jpg): ${'x'.repeat(TEACH_SAY_MAX)}`)
  })
})
