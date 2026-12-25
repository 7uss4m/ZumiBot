import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { TWIN_REPORT_DEFAULTS } from '@zumibot/shared/twinReport'
import { ChatStore } from '../../src/core/store/chatStore'
import { wireTwin } from '../../src/wiring/twin'
import { runTwin } from '../../src/core/twin/twinCall'
vi.mock('../../src/core/twin/twinCall', () => ({ runTwin: vi.fn(async () => null) }))
import type { ReplyRating } from '@zumibot/shared/ratings'

it('private rating notes remain excluded after deletion and ordinary notes reach the twin', async () => {
  const dir = await fs.mkdtemp(join(os.tmpdir(), 'private-twin-'))
  try {
    const chats = new ChatStore(dir)
    const open = await chats.create('coder', dir)
    const secret = await chats.create('coder', dir)
    await chats.patchInPlace(secret.id, () => ({ private: true }))
    const rating = (chatId: string, note: string, marked = false): ReplyRating => ({
      chatId,
      itemId: 'a',
      agent: 'coder',
      rating: 'up',
      note,
      reply: '',
      createdAt: 1,
      updatedAt: 1,
      ...(marked ? { private: true } : {})
    })
    const ratings = [rating('deleted-private', 'secret-deleted', true), rating(secret.id, 'secret-later'), rating(open.id, 'ordinary-note')]
    await fs.writeFile(
      join(dir, 'twin.json'),
      JSON.stringify({
        v: 1,
        settings: { enabled: true, threshold: 0.8, report: TWIN_REPORT_DEFAULTS },
        examples: [{ id: 'x', agent: 'coder', at: 1, question: 'Which runner?', options: ['Vitest'], answer: 'Vitest', source: 'card' }],
        entries: [],
        learnedAt: null
      })
    )
    const locate = vi.fn(async () => '/unused')
    const { twin } = await wireTwin(
      { dataDir: dir, home: dir, broadcast: () => {} },
      {
        chats,
        ratings: { read: async () => ({ v: 1, ratings }) },
        claude: { locate },
        runEnv: { ready: async () => {}, env: () => ({}) },
        usage: { recordModerator: () => {} },
        notify: { twinReport: async () => {} },
        timeZone: async () => 'UTC'
      }
    )
    await twin.consider(
      {
        chatId: open.id,
        agent: 'coder',
        where: 'card',
        context: '',
        questions: [{ text: 'Which runner?', options: ['Vitest'], multi: false, kind: 'choice' }]
      },
      new AbortController().signal
    )
    expect(JSON.stringify(vi.mocked(runTwin).mock.calls)).not.toContain('secret-deleted')
    expect(JSON.stringify(vi.mocked(runTwin).mock.calls)).not.toContain('secret-later')
    expect(JSON.stringify(vi.mocked(runTwin).mock.calls)).toContain('ordinary-note')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
