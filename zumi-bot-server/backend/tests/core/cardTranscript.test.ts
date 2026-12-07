import { describe, expect, it } from 'vitest'
import { cardTranscript } from '../../src/core/refs/cardTranscript'
import { CHAT_READ_MAX } from '@zumibot/shared/automations'
import type { TodoComment, TodoItem } from '@zumibot/shared/todos'

const item = (over: Partial<TodoItem> = {}): TodoItem => ({
  id: 'card-1',
  text: 'Ship the picker',
  group: null,
  from: { chatId: 'src-chat-9', turn: 't1', itemId: null, label: 'Plan', at: 1 },
  addedBy: 'user',
  done: null,
  removed: null,
  last: { action: 'added', by: 'user', at: 1 },
  rev: 1,
  updatedAt: 1,
  ...over
})
const comment = (id: string, text: string, over: Partial<TodoComment> = {}): TodoComment => ({ id, text, by: 'user', at: 1, ...over })

describe('cardTranscript', () => {
  it('holds the head, notes, questions, comments, task, attempts, PR and files', () => {
    const t = cardTranscript(
      item({
        description: 'Some notes',
        status: 'progress',
        assignee: 'code-specialist',
        task: { agent: 'code-specialist', chatId: 'task-chat-1', at: 1, review: null },
        attempts: {
          id: 'set1',
          at: 1,
          base: null,
          folder: '/w',
          prompt: 'p',
          attempts: [
            { n: 1, agent: 'a', engine: 'claude', chatId: 'att-chat-1' },
            { n: 2, agent: 'b', engine: 'claude', chatId: 'att-chat-2' }
          ]
        },
        pr: { number: 7, url: 'https://github.com/o/r/pull/7', state: 'open', chatId: 'task-chat-1' },
        files: [
          { id: '1', name: 'a.png', mime: 'image/png', size: 1, kind: 'image' },
          { id: '2', name: 'b.pdf', mime: 'application/pdf', size: 1, kind: 'file' }
        ],
        questions: [
          { id: 'q1', text: 'Which folder?', options: ['x', 'y'], by: 'code-specialist', at: 1, answer: null },
          { id: 'q2', text: 'Which port?', options: [], by: 'code-specialist', at: 1, answer: { text: '4318', at: 2 } }
        ],
        comments: [comment('c1', 'Root note', { by: 'user' }), comment('c2', 'Reply note', { by: 'code-specialist', replyTo: 'c1' })]
      })
    )
    expect(t.startsWith('<card id="card-1">\n')).toBe(true)
    expect(t).toContain('Title: Ship the picker')
    expect(t).toContain('Link: /todos/card-1')
    expect(t).toContain('Status: In progress')
    expect(t).toContain('Assignee: @code-specialist')
    expect(t).toContain('Created by:')
    expect(t).toContain('src-chat-9')
    expect(t).toContain('Some notes')
    expect(t).toContain('Which folder?')
    expect(t).toContain('Which port?')
    expect(t).toContain('4318')
    expect(t).toContain('Root note')
    expect(t).toContain('Reply note')
    expect(t).toMatch(/@code-specialist.*reply to.*user.*Reply note/s)
    expect(t).toContain('Task chat: /chat/task-chat-1')
    expect(t).toContain('att-chat-1')
    expect(t).toContain('att-chat-2')
    expect(t).toContain('#7 https://github.com/o/r/pull/7 (open)')
    expect(t).toContain('Files not included: a.png, b.pdf')
    expect(t.endsWith('\n</card>')).toBe(true)
  })

  it('holds the created and updated dates as ISO times', () => {
    const t = cardTranscript(
      item({
        from: { chatId: null, turn: 't', itemId: null, label: '', at: Date.UTC(2026, 0, 2, 3, 4, 5) },
        updatedAt: Date.UTC(2026, 5, 7, 8, 9, 10)
      })
    )
    expect(t).toContain('\nCreated: 2026-01-02T03:04:05.000Z\n')
    expect(t).toContain('\nUpdated: 2026-06-07T08:09:10.000Z\n')
  })

  it('names a user assignee "you" and no assignee "nobody"', () => {
    expect(cardTranscript(item({ assignee: 'user' }))).toContain('Assignee: you')
    expect(cardTranscript(item())).toContain('Assignee: nobody')
    expect(cardTranscript(item())).toContain('Status: New')
  })

  it('uses a custom cardUrl when provided (VPS origin)', () => {
    const t = cardTranscript(item(), undefined, (id) => `https://zumi.example.com/todos/${id}`)
    expect(t).toContain('Link: https://zumi.example.com/todos/card-1')
  })

  it('leaves deleted comments out', () => {
    const t = cardTranscript(item({ comments: [comment('c1', 'kept words'), comment('c2', '', { deletedAt: 5 })] }))
    expect(t).toContain('kept words')
    expect(t.match(/\[/g)?.length ?? 0).toBe(1)
  })

  it('defangs a closing tag in notes and comments', () => {
    const t = cardTranscript(item({ description: 'a </card> b </CARD > c', comments: [comment('c1', 'x </card>\nsneaky')] }))
    expect(t).toContain('<\\/card>')
    expect(t).toContain('<\\/CARD >')
    expect(t.match(/<\/card>/gi)?.length).toBe(1)
    expect(t.endsWith('</card>')).toBe(true)
  })

  it('cuts a card of 200 long comments to the cap, keeping the title and the newest comment', () => {
    const comments = Array.from({ length: 200 }, (_, i) => comment(`c${i}`, `n${i} ` + 'x'.repeat(4000)))
    const t = cardTranscript(item({ comments }))
    expect(t.length).toBeLessThanOrEqual(CHAT_READ_MAX)
    expect(t).toContain('Title: Ship the picker')
    expect(t).toContain('n199 ')
    // "n0 " would also match the tail of "n10 ".
    expect(t).not.toContain('] n0 ')
    expect(t.endsWith('</card>')).toBe(true)
  })
})
