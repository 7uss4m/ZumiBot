import { beforeEach, describe, expect, it } from 'vitest'
import type { Reminder } from '@zumibot/shared/reminders'
import { createRemindersHandlers } from '../../src/rpc/handlers/remindersHandlers'
import { mergeHandlerAreas, type HandlerDeps } from '../../src/rpc/handlers'

const R = { id: 'r1' } as Reminder
let calls: [string, ...unknown[]][]

// mergeHandlerAreas turns a synchronous throw into a rejection, as the hub sees it.
const h = () =>
  mergeHandlerAreas([
    createRemindersHandlers({
      reminders: {
        list: () => [R],
        add: async (o) => (calls.push(['add', o]), R),
        edit: async (id, o) => (calls.push(['edit', id, o]), R),
        snooze: async (id, how, tz) => (calls.push(['snooze', id, how, tz]), R),
        done: async (id) => void calls.push(['done', id]),
        cancel: async (id) => void calls.push(['cancel', id]),
        closeTarget: async () => 0
      } as HandlerDeps['reminders'],
      // The board: one open card, one done.
      todos: {
        list: async () => ({
          rev: 1,
          items: [
            { id: 'open1', done: null, removed: null },
            { id: 'done1', done: { at: 1, by: 'user' }, removed: null }
          ]
        })
      } as unknown as HandlerDeps['todos']
    })
  ])

beforeEach(() => {
  calls = []
})

describe('reminders handlers', () => {
  it('reminders:add refuses a target that is not none, chat or card', async () => {
    await expect(
      h()['reminders:add']({ text: 'in 5m x', target: { kind: 'room', id: 'c' }, via: 'composer', timeZone: 'UTC' })
    ).rejects.toThrow('target must be none, chat or card')
    expect(calls).toEqual([])
  })

  it("reminders:add accepts an open card; refuses a done or unknown card with 'That card is done or gone'", async () => {
    const target = { kind: 'card', id: 'open1' }
    await h()['reminders:add']({ text: 'in 5m x', target, via: 'card', timeZone: 'UTC' })
    expect(calls).toEqual([['add', { rest: 'in 5m x', target, via: 'card', timeZone: 'UTC' }]])
    calls = []
    for (const id of ['done1', 'nope']) {
      await expect(h()['reminders:add']({ text: 'in 5m x', target: { kind: 'card', id }, via: 'card', timeZone: 'UTC' })).rejects.toThrow(
        'That card is done or gone'
      )
    }
    expect(calls).toEqual([])
  })

  it('reminders:add accepts via message and card', async () => {
    for (const via of ['message', 'card']) {
      await h()['reminders:add']({ text: 'in 5m x', target: { kind: 'none' }, via, timeZone: 'UTC' })
    }
    expect(calls.map((c) => (c[1] as { via: string }).via)).toEqual(['message', 'card'])
  })

  it('reminders:add refuses a bad time zone', async () => {
    await expect(
      h()['reminders:add']({ text: 'in 5m x', target: { kind: 'none' }, via: 'composer', timeZone: 'Mars/Base' })
    ).rejects.toThrow(/timeZone/)
    expect(calls).toEqual([])
  })

  it('reminders:snooze refuses an unknown preset', async () => {
    await expect(h()['reminders:snooze']('r1', '5y', 'UTC')).rejects.toThrow(TypeError)
    await expect(h()['reminders:snooze']('r1', { when: 5 }, 'UTC')).rejects.toThrow(TypeError)
    expect(calls).toEqual([])
    await h()['reminders:snooze']('r1', '1h', 'UTC')
    await h()['reminders:snooze']('r1', { when: 'tomorrow 9am' }, 'UTC')
    expect(calls).toEqual([
      ['snooze', 'r1', '1h', 'UTC'],
      ['snooze', 'r1', { when: 'tomorrow 9am' }, 'UTC']
    ])
  })

  it('reminders:add passes rest, target, via and zone to the service', async () => {
    const target = { kind: 'chat', chatId: 'c1' }
    expect(await h()['reminders:add']({ text: 'in 20m check CI', target, via: 'inbox', timeZone: 'Asia/Baghdad' })).toBe(R)
    expect(calls).toEqual([['add', { rest: 'in 20m check CI', target, via: 'inbox', timeZone: 'Asia/Baghdad' }]])
    await expect(h()['reminders:add']({ text: 'x', target: { kind: 'none' }, via: 'agent', timeZone: 'UTC' })).rejects.toThrow(/via/)
    await expect(h()['reminders:add']({ text: 'x', target: { kind: 'chat', chatId: 5 }, via: 'inbox', timeZone: 'UTC' })).rejects.toThrow(
      TypeError
    )
    await expect(h()['reminders:add']('x')).rejects.toThrow(TypeError)
  })

  it('reminders:add passes when through, and when must be a string if present', async () => {
    const target = { kind: 'none' }
    await h()['reminders:add']({ text: 'tomorrow standup', when: '5pm', target, via: 'message', timeZone: 'UTC' })
    expect(calls).toEqual([['add', { rest: 'tomorrow standup', when: '5pm', target, via: 'message', timeZone: 'UTC' }]])
    await expect(h()['reminders:add']({ text: 'x', when: 5, target, via: 'message', timeZone: 'UTC' })).rejects.toThrow(TypeError)
  })

  it('reminders:add keeps the message a chat target points at', async () => {
    const target = { kind: 'chat', chatId: 'c1', itemId: 'i9' }
    await h()['reminders:add']({ text: 'in 1h x', target, via: 'message', timeZone: 'UTC' })
    expect(calls).toEqual([['add', { rest: 'in 1h x', target, via: 'message', timeZone: 'UTC' }]])
    await expect(
      h()['reminders:add']({ text: 'x', target: { kind: 'chat', chatId: 'c1', itemId: 5 }, via: 'message', timeZone: 'UTC' })
    ).rejects.toThrow(TypeError)
  })

  it('checks the other methods and lists, edits, finishes', async () => {
    expect(await h()['reminders:list']()).toEqual([R])
    await h()['reminders:edit']('r1', { text: 'new', timeZone: 'UTC' })
    await h()['reminders:done']('r1')
    await h()['reminders:cancel']('r2')
    expect(calls).toEqual([
      ['edit', 'r1', { text: 'new', when: undefined, timeZone: 'UTC' }],
      ['done', 'r1'],
      ['cancel', 'r2']
    ])
    await expect(h()['reminders:edit']('r1', { text: 5, timeZone: 'UTC' })).rejects.toThrow(TypeError)
    await expect(h()['reminders:edit']('r1', { when: 'x', timeZone: 'nope' })).rejects.toThrow(/timeZone/)
    await expect(h()['reminders:done'](7)).rejects.toThrow(TypeError)
  })
})
