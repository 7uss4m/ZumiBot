import { expect, test, vi } from 'vitest'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import { CatchUps } from '../../src/core/chat/catchUpService'
import { Rewrites } from '../../src/core/chat/rewriteService'
import { ReplyOptions } from '../../src/core/chat/replyOptionsService'

const meta = (id: string): ChatMeta => ({
  id,
  agentName: 'helper',
  cwd: '/tmp',
  sessionId: null,
  title: id,
  createdAt: 0,
  updatedAt: 0,
  inFlight: false,
  ...(id === 'secret' ? { private: true } : {})
})
const items = (id: string): ChatItem[] => [
  { type: 'user', id: 'u', text: `${id}-unique-reader`, ts: 1 },
  ...Array.from({ length: 8 }, (_, n): ChatItem => ({ type: 'assistant', id: String(n), text: `${id}-unique-reader Which one?`, ts: 2 }))
]
const store = { get: async (id: string) => meta(id), loadItems: async (id: string) => items(id), patchInPlace: async () => null }
const provesReader = async (reader: 'catchUp' | 'rewrite' | 'replyOptions') => {
  const read = vi.fn(async () => null)
  if (reader === 'catchUp') {
    const service = new CatchUps({ store, read })
    await service.get('secret', 0)
    await service.get('ordinary', 0)
  } else if (reader === 'rewrite') {
    const service = new Rewrites({ store, read, description: async () => '' })
    await service.rewrite('secret', 'draft')
    await service.rewrite('ordinary', 'draft')
  } else {
    const service = new ReplyOptions({ store, read, push: () => {}, enabled: async () => true, running: () => false })
    await service.idle('secret')
    await service.idle('ordinary')
  }
  expect(JSON.stringify(read.mock.calls)).not.toContain('secret-unique-reader')
  expect(JSON.stringify(read.mock.calls)).toContain('ordinary-unique-reader')
}
test('private catchUp omits private text and sends ordinary text', () => provesReader('catchUp'))
test('private rewrite omits private text and sends ordinary text', () => provesReader('rewrite'))
test('private replyOptions omits private text and sends ordinary text', () => provesReader('replyOptions'))
