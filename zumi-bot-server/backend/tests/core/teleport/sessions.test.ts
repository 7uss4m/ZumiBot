import { describe, expect, it } from 'vitest'
import { sessionIdsOf } from '../../../src/core/teleport/sessions'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'

describe('sessionIdsOf', () => {
  it('includes stamps and hidden versions and excludes unsafe names', () => {
    const item = {
      type: 'assistant',
      id: 'a',
      text: '',
      ts: 1,
      end: { session: 'end', at: 'a' },
      cut: { session: 'cut', at: 'a' },
      sent: { session: 'sent', at: 'a' }
    } satisfies ChatItem
    expect(
      sessionIdsOf({ sessionId: '../bad' } as ChatMeta, [item], {
        u: {
          current: 0,
          list: [{ user: { type: 'user', id: 'u', text: '', ts: 1 }, tail: [{ ...item, end: { session: 'hidden', at: 'a' } }] }]
        }
      })
    ).toEqual(['end', 'cut', 'sent', 'hidden'])
  })
})

import { mkdtemp, mkdir, writeFile, readFile, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findSessions, installSessions } from '../../../src/core/teleport/sessions'
import { projectDirName } from '../../../src/core/isolation/containerRunner'

it('finds the newest copy and installs over an existing session', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'teleport-sessions-'))
  try {
    for (const p of ['one', 'two']) await mkdir(join(dir, 'projects', p), { recursive: true })
    const one = join(dir, 'projects/one/s.jsonl')
    const two = join(dir, 'projects/two/s.jsonl')
    await writeFile(one, 'old')
    await writeFile(two, 'new')
    await utimes(one, 1, 1)
    expect((await findSessions(dir, ['s', '../bad'], '/work')).get('s')).toBe(two)
    await mkdir(join(dir, 'stage/sessions'), { recursive: true })
    await writeFile(join(dir, 'stage/sessions/s.jsonl'), 'incoming')
    const target = join(dir, 'projects', projectDirName('/work'))
    await mkdir(target, { recursive: true })
    await writeFile(join(target, 's.jsonl'), 'target')
    await installSessions(join(dir, 'stage'), dir, '/work')
    expect(await readFile(join(target, 's.jsonl'), 'utf8')).toBe('incoming')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
