import { describe, expect, it } from 'vitest'
import { TELEGRAM } from '@zumibot/shared/channelText'
import type { TodoItem } from '@zumibot/shared/todos'
import type { ButtonPress, ChannelAdapter } from '../../../src/core/channels/adapter'
import { ChannelShift, type ShiftDeps } from '../../../src/core/channels/shiftReport'

const item = (over: Partial<TodoItem> = {}): TodoItem =>
  ({
    id: 'a',
    text: 'card a',
    group: null,
    from: { chatId: null, turn: '', itemId: null, label: '', at: 0 },
    addedBy: 'user',
    done: null,
    removed: null,
    last: { action: 'added', by: 'user', at: 0 },
    rev: 1,
    updatedAt: 1,
    status: 'review',
    ...over
  }) as TodoItem

function setup(o: { approve?: () => Promise<void>; retry?: () => Promise<void> } = {}) {
  const log: string[] = []
  const adapter = {
    send: async (_c: string, t: { plain: string }) => (log.push(`send ${t.plain}`), 'm1'),
    ackPress: async (_p: ButtonPress, n?: string) => void log.push(`ack ${n ?? ''}`),
    clearButtons: async (_c: string, m: string) => void log.push(`clear ${m}`),
    edit: async (_c: string, m: string) => void log.push(`edit ${m}`)
  } as unknown as ChannelAdapter
  const deps: ShiftDeps = {
    adapter: () => adapter,
    dialect: TELEGRAM,
    buttons: {} as never,
    cards: {
      card: async () => item(),
      approve: o.approve ?? (async () => {}),
      retry: o.retry ?? (async () => {}),
      reply: async () => {}
    },
    remember: async () => {},
    scrub: (t) => t,
    log: () => {}
  }
  const press: ButtonPress = { pressId: 'p', conv: 'c', from: {} as never, direct: true, msg: 'm1', token: 't' }
  return { cs: new ChannelShift(deps), log, press }
}

describe('ChannelShift press', () => {
  it('after a refused press (the action threw) the line loses its buttons, since the tokens are burned', async () => {
    const { cs, log, press } = setup({
      retry: async () => {
        throw new Error('Waiting to resume')
      }
    })
    await cs.press(press, { kind: 'shift', todoId: 'a', act: 'retry' })
    expect(log).toContain('send Waiting to resume')
    expect(log).toContain('clear m1')
    // not marked as done
    expect(log.some((l) => l.startsWith('edit'))).toBe(false)
  })

  it('a press that works edits the line and does not clear', async () => {
    const { cs, log, press } = setup()
    await cs.press(press, { kind: 'shift', todoId: 'a', act: 'approve' })
    expect(log.some((l) => l.startsWith('edit'))).toBe(true)
    expect(log.some((l) => l.startsWith('clear'))).toBe(false)
  })
})
