import { describe, expect, it } from 'vitest'
import { clickUrl } from '../src/sw/clickTarget'

const run = { workflowId: 'w 1', runId: 'r1' }

describe('clickUrl', () => {
  it('message wins over run', () => {
    expect(clickUrl({ message: 'v1', run })).toBe('/inbox/v1')
  })

  it('clickUrl of a reminder with inbox opens /inbox', () => {
    expect(clickUrl({ kind: 'reminder', chatId: null, inbox: true })).toBe('/inbox')
  })

  it('clickUrl of a card reminder opens /todos/<id>', () => {
    expect(clickUrl({ kind: 'reminder', chatId: null, card: 'k 1' })).toBe('/todos/k%201')
  })

  it('a reminder with a chat has no url here, so the click opens the chat', () => {
    expect(clickUrl({ kind: 'reminder', chatId: 'c1' })).toBeNull()
  })

  it('run only gives the run URL', () => {
    expect(clickUrl({ run })).toBe('/workflows/w%201/runs/r1')
  })

  it('non-string message is ignored', () => {
    expect(clickUrl({ message: 5, run })).toBe('/workflows/w%201/runs/r1')
    expect(clickUrl({ message: 5 })).toBeNull()
  })

  it('nothing gives null', () => {
    expect(clickUrl(null)).toBeNull()
    expect(clickUrl(undefined)).toBeNull()
    expect(clickUrl({ chatId: 'c1' })).toBeNull()
    expect(clickUrl({ run: { workflowId: 'w1' } })).toBeNull()
  })
})

describe('clickUrl for a to-do card question', () => {
  it('opens the Inbox, where the card is answered', () => {
    expect(clickUrl({ chatId: 'c1', inbox: true })).toBe('/inbox')
    expect(clickUrl({ chatId: 'c1', inbox: false })).toBeNull()
  })
})

describe('clickUrl for a shift payload', () => {
  it('clickUrl for a shift payload is /inbox/<id>', () => {
    expect(clickUrl({ kind: 'shift', message: 'shift-1', run: null, inbox: false })).toBe('/inbox/shift-1')
  })
})

describe('clickUrl for the quiet-hours summary', () => {
  it('opens the report in the Inbox when the summary points at it', () => {
    expect(clickUrl({ kind: 'quiet', chatId: null, message: 's 1' })).toBe('/inbox/s%201')
  })
  it('has no url for a chat target, so the click opens the chat', () => {
    expect(clickUrl({ kind: 'quiet', chatId: 'c1' })).toBeNull()
  })
})

describe('clickUrl for a twin report', () => {
  it('opens Settings › Your twin, where the answers are checked', () => {
    expect(clickUrl({ kind: 'twin-report', chatId: null })).toBe('/settings/twin')
  })
})
