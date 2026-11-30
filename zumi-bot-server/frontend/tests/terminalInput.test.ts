import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@zumibot/shared/types'
import type { InputRequest } from '@zumibot/shared/terminalInput'
import { inputCardView, inputPending } from '../src/state/terminalInput'

const req = (o: Partial<InputRequest>): InputRequest => ({
  id: 'r',
  chatId: 'c',
  turnId: 't',
  agent: 'a',
  kind: 'secret',
  program: 'sudo',
  prompt: '[sudo] password for sam:',
  createdAt: 1,
  status: 'pending',
  ...o
})

describe('terminal input card', () => {
  it('says who asks and hides a password', () => {
    expect(inputCardView(req({}))).toEqual({ title: 'sudo needs a password', outcome: null, masked: true })
    expect(inputCardView(req({ kind: 'text', program: 'git' }))).toMatchObject({ title: 'git needs an answer', masked: false })
  })

  it('outcomes never hold the answer', () => {
    expect(inputCardView(req({ status: 'answered' })).outcome).toBe('Sent to sudo.')
    expect(inputCardView(req({ status: 'cancelled' })).outcome).toMatch(/Cancelled/)
    expect(inputCardView(req({ status: 'expired' })).outcome).toMatch(/in time/)
    expect(inputCardView(req({ status: 'interrupted' })).outcome).toMatch(/ended/)
  })

  it('only pending prompts wait; a link never does', () => {
    const items = [
      { type: 'input-request', id: '1', ts: 1, agent: 'a', request: req({ id: '1' }) },
      { type: 'input-request', id: '2', ts: 1, agent: 'a', request: req({ id: '2', status: 'answered' }) },
      { type: 'input-request', id: '3', ts: 1, agent: 'a', request: req({ id: '3', kind: 'link', status: 'link', url: 'https://x.test/' }) }
    ] as ChatItem[]
    expect(inputPending(items).map((i) => i.id)).toEqual(['1'])
  })
})
