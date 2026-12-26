import { describe, expect, it } from 'vitest'
import { OUTLINE_TEXT_MAX, OUTLINE_QUERY_MAX, outlineRows, type OutlineChat } from '@zumibot/shared/outline'
import type { Attachment, ChatItem } from '@zumibot/shared/types'
import { boardPrompt, emptyBoard } from '@zumibot/shared/whiteboard'

type User = Extract<ChatItem, { type: 'user' }>
const chat: OutlineChat = { agentName: 'dev' }
const u = (id: string, text: string, extra: Partial<User> = {}): ChatItem => ({ type: 'user', id, text, ts: 5, ...extra })
const a = (id: string): ChatItem => ({ type: 'assistant', id, text: 'ok', ts: 6 })
const file = (id: string, name: string): Attachment => ({ id, name, mime: 'image/png', size: 1, kind: 'image' })
const ids = (items: ChatItem[], c: OutlineChat = chat, o = {}): string[] => outlineRows(items, c, o).map((r) => r.id)
const text = (t: string, extra: Partial<User> = {}): string => outlineRows([u('x', t, extra)], chat)[0].text

describe('outlineRows: whose messages', () => {
  it('lists my messages oldest first, with their place in the chat', () => {
    expect(outlineRows([u('u1', 'one'), a('a1'), u('u2', 'two')], chat)).toEqual([
      { id: 'u1', at: 0, ts: 5, text: 'one' },
      { id: 'u2', at: 2, ts: 5, text: 'two' }
    ])
  })

  it('keeps commands, /todo, /later and messages sent into a running reply', () => {
    const command = { agent: 'dev', name: 'ship', prompt: 'long prompt' }
    expect(
      ids([u('c', '/ship now', { command }), u('t', '/todo x', { todo: true }), u('l', 'x', { later: 9 }), u('s', 'x', { steered: true })])
    ).toEqual(['c', 't', 'l', 's'])
  })

  it('leaves out hidden Run, check, goal and remembered messages', () => {
    expect(ids([u('r', 'x', { run: { processId: 'p' } }), u('g', 'x', { run: { processId: 'p', goal: true } })])).toEqual([])
  })

  it('leaves out automatic, workflow, asking-agent, guest and support messages', () => {
    const workflowSent = { workflowId: 'w', runId: 'r', stepId: 's', name: 'W', step: 'S' }
    const items = [
      u('1', 'x', { auto: true }),
      u('2', 'x', { workflowSent }),
      u('3', 'x', { from: 'other' }),
      u('4', 'x', { guest: { name: 'Sam' } }),
      u('5', 'x', { by: 'support' })
    ]
    expect(ids(items)).toEqual([])
  })

  it("leaves out a workflow chat's own first message and its later step messages, not what I typed after", () => {
    const wf: OutlineChat = { agentName: 'dev', workflowTest: 'W' }
    const items = [u('1', 'Do the step'), a('a'), u('2', 'and this?'), u('3', 'Again\n<input from="S">\nv\n</input>')]
    expect(ids(items, wf)).toEqual(['2'])
  })

  it('does not take the first loaded message of a longer workflow chat for its first', () => {
    const wf: OutlineChat = { agentName: 'dev', workflowTest: 'W' }
    expect(outlineRows([u('9', 'typed')], wf, { start: 40 })).toEqual([{ id: '9', at: 40, ts: 5, text: 'typed' }])
  })

  it('names the card of a card comment and drops its opening handle', () => {
    const cardAsk = { todoId: 't', title: 'Fix login', before: '', after: '' }
    expect(outlineRows([u('1', '@dev please check', { cardAsk })], chat)[0]).toMatchObject({ text: 'please check', card: 'Fix login' })
  })
})

describe('outlineRows: the text', () => {
  it('is the first line with words, without Markdown', () => {
    expect(text('\n\n## **Fix** the [login](http://x.y) `page`\nmore')).toBe('Fix the login page')
    expect(text('```ts\nconst a = 1\n```')).toBe('const a = 1')
  })
  it('shows a command as typed', () => {
    expect(text('/run __init__ **x**', { command: { agent: 'dev', name: 'run', prompt: 'p' } })).toBe('/run __init__ **x**')
  })
  it('is never empty when Markdown is all there is', () => {
    expect(text('```\n```')).toBe('```')
  })
  it('names the files, or the picked elements, of a message with no text', () => {
    expect(text('  ', { attachments: [file('1', 'shot.png'), file('2', 'log.txt')] })).toBe('shot.png, log.txt')
    const picks = [{ id: 'p', role: 'target', label: 'button.save', page: '/', attachmentId: '1' }] as unknown as User['picks']
    expect(text('', { attachments: [file('1', 'crop.png')], picks })).toBe('button.save')
    expect(text('')).not.toBe('')
  })
  it('cuts by code points: emoji and Arabic stay whole', () => {
    const emoji = text('😀'.repeat(OUTLINE_TEXT_MAX + 50))
    expect([...emoji]).toHaveLength(OUTLINE_TEXT_MAX)
    expect(emoji).not.toMatch(/\p{Cs}/u)
    expect(emoji.endsWith('😀…')).toBe(true)
    const arabic = 'مرحبا بالعالم '.repeat(40)
    const cut = text(arabic)
    expect(arabic.startsWith(cut.slice(0, -1))).toBe(true)
    expect([...cut].length).toBeLessThanOrEqual(OUTLINE_TEXT_MAX)
  })
  it('does not end a cut on half a joined emoji', () => {
    expect(text('a'.repeat(OUTLINE_TEXT_MAX - 3) + '👩‍👩‍👧‍👦' + 'b'.repeat(9))).not.toMatch(/\u200d…$/)
  })
})

describe('outlineRows: the filter', () => {
  const items = [u('1', 'Fix it\n\nthe Café login is broken'), u('2', 'other'), u('3', '', { attachments: [file('f', 'Login.png')] })]
  it('matches the whole message, every word, ignoring case and accents', () => {
    expect(ids(items, chat, { query: 'CAFE log' })).toEqual(['1'])
    expect(ids(items, chat, { query: 'login' })).toEqual(['1', '3'])
    expect(ids(items, chat, { query: 'login nope' })).toEqual([])
  })
  it('keeps every row for a blank query, and their places', () => {
    expect(ids(items, chat, { query: '  ' })).toEqual(['1', '2', '3'])
    expect(outlineRows(items, chat, { query: 'login' }).map((r) => r.at)).toEqual([0, 2])
  })
  it('folds Arabic as search does, and bounds the query', () => {
    expect(ids([u('1', 'أهلاً بالمدرسة'), u('2', 'أهلاً')], chat, { query: 'المدرسه' })).toEqual(['1'])
    expect(OUTLINE_QUERY_MAX).toBeGreaterThan(50)
  })
})

describe('outlineRows: a sent whiteboard', () => {
  it('shows my note, not the diagram text under it', () => {
    expect(text(boardPrompt(emptyBoard(), 'Build this'))).toBe('Build this')
    expect(text(boardPrompt(emptyBoard(), '- '))).not.toContain('<whiteboard>')
  })
})
