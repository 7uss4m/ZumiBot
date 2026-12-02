import { expect, test } from 'vitest'
import type { Attachment, ChatItem } from '@zumibot/shared/types'
import { runImages } from '../src/state/toolImages'

const img = (id: string): Attachment => ({ id, name: `${id}.png`, mime: 'image/png', size: 1, kind: 'image' })
const tool = (id: string, images?: Attachment[]): ChatItem => ({
  type: 'tool',
  id,
  name: 'Read',
  input: {},
  result: '',
  isError: false,
  blocked: false,
  ts: 1,
  ...(images ? { images } : {})
})

test("a run's images come in call order; thinking and calls without images add none", () => {
  const items: ChatItem[] = [
    tool('a', [img('1'), img('2')]),
    { type: 'thinking', id: 'th', text: 'hm', ts: 1 },
    tool('b'),
    tool('c', [img('3')])
  ]
  expect(runImages(items).map((a) => a.id)).toEqual(['1', '2', '3'])
  expect(runImages([])).toEqual([])
})
