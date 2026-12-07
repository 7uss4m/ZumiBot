import { describe, expect, it } from 'vitest'
import { ASK_MAX_HOPS, ASK_MESSAGE_MAX, ASK_SIDE_QUESTION_MAX } from '@zumibot/shared/agentAsk'
import {
  PEER_CAPS,
  PEER_V,
  checkPeerAskBody,
  checkPeerAgentsAnswer,
  checkPeerPairAnswer,
  checkPeerPairBody,
  checkPeerPoll,
  checkPeerSideBody,
  isPeerLabel,
  parsePairCode,
  parsePeerHandle
} from '@zumibot/shared/peers'

const key = 'a'.repeat(32)
const secret = 'A'.repeat(43)
const ask = { v: PEER_V, askId: 'ask-1', agent: 'reviewer', message: 'hi', from: { agent: 'coder', chatKey: key }, chain: ['coder@abcd'] }
const side = { v: PEER_V, sideId: 'side-1', agent: 'reviewer', question: 'why?', from: { agent: 'coder', chatKey: key } }
const poll = { v: PEER_V, bootId: 'boot-1', state: 'working', pending: 0, chatId: 'c1' }
const pairBody = { v: PEER_V, code: secret, serverId: 'f'.repeat(16), label: 'My VPS' }
const agent = { name: 'reviewer', description: 'Reviews code', color: null, icon: null }
const pairAnswer = { v: PEER_V, serverId: 'e'.repeat(16), token: 'T'.repeat(43), agents: [agent] }

describe('peer constants', () => {
  it('has the agreed caps and version', () => {
    expect(PEER_V).toBe(1)
    expect(PEER_CAPS).toMatchObject({
      peers: 9,
      invites: 3,
      inviteMs: 600_000,
      bodyBytes: 160_000,
      waitS: 25,
      idleMs: 600_000,
      retryMaxMs: 30_000,
      giveUpMs: 600_000,
      dailyAsks: 20
    })
  })
})

describe('parsePeerHandle', () => {
  it('splits on the last @, drops a leading @ and lowercases the label', () => {
    expect(parsePeerHandle('@reviewer@Mac')).toEqual({ name: 'reviewer', label: 'mac' })
    expect(parsePeerHandle('reviewer@mac')).toEqual({ name: 'reviewer', label: 'mac' })
    expect(parsePeerHandle(' @Reviewer@Mac ')).toEqual({ name: 'Reviewer', label: 'mac' })
  })
  it('is local without a label', () => {
    expect(parsePeerHandle('reviewer')).toEqual({ name: 'reviewer', label: null })
    expect(parsePeerHandle('@reviewer')).toEqual({ name: 'reviewer', label: null })
  })
  it('keeps an empty label so it matches nothing instead of turning local', () => {
    expect(parsePeerHandle('reviewer@')).toEqual({ name: 'reviewer', label: '' })
  })
})

describe('isPeerLabel', () => {
  it('takes 1 to 24 of a-z, 0-9 and -', () => {
    expect(isPeerLabel('mac')).toBe(true)
    expect(isPeerLabel('vps-2')).toBe(true)
    expect(isPeerLabel('a'.repeat(24))).toBe(true)
    expect(isPeerLabel('a'.repeat(25))).toBe(false)
    expect(isPeerLabel('')).toBe(false)
    expect(isPeerLabel('Mac')).toBe(false)
    expect(isPeerLabel('a b')).toBe(false)
    expect(isPeerLabel('a@b')).toBe(false)
  })
})

describe('checkPeerAskBody', () => {
  it('accepts a minimal and a full body', () => {
    expect(checkPeerAskBody(ask)).toEqual(ask)
    const full = { ...ask, from: { ...ask.from, chatId: 'c1', chatTitle: 'T' }, auto: true as const }
    expect(checkPeerAskBody(full)).toEqual(full)
  })
  it('refuses extra and missing keys', () => {
    expect(checkPeerAskBody({ ...ask, extra: 1 })).toBeNull()
    expect(checkPeerAskBody({ ...ask, from: { ...ask.from, x: 1 } })).toBeNull()
    const { chain: _c, ...noChain } = ask
    expect(checkPeerAskBody(noChain)).toBeNull()
    expect(checkPeerAskBody(null)).toBeNull()
    expect(checkPeerAskBody([])).toBeNull()
    expect(checkPeerAskBody('x')).toBeNull()
  })
  it('refuses a message over the cap or empty', () => {
    expect(ASK_MESSAGE_MAX).toBe(20_000)
    expect(checkPeerAskBody({ ...ask, message: 'x'.repeat(20_001) })).toBeNull()
    expect(checkPeerAskBody({ ...ask, message: 'x'.repeat(20_000) })).not.toBeNull()
    expect(checkPeerAskBody({ ...ask, message: '' })).toBeNull()
  })
  it('refuses a bad chain', () => {
    expect(checkPeerAskBody({ ...ask, chain: [1] })).toBeNull()
    expect(checkPeerAskBody({ ...ask, chain: [''] })).toBeNull()
    expect(checkPeerAskBody({ ...ask, chain: 'a' })).toBeNull()
    const ok = Array.from({ length: ASK_MAX_HOPS }, (_, i) => `a${i}@x`)
    expect(checkPeerAskBody({ ...ask, chain: ok })).not.toBeNull()
    expect(checkPeerAskBody({ ...ask, chain: [...ok, 'b@x'] })).toBeNull()
  })
  it('refuses a chatKey that is not 32 hex', () => {
    for (const chatKey of ['a'.repeat(31), 'a'.repeat(33), 'g'.repeat(32), 'A'.repeat(32), 5]) {
      expect(checkPeerAskBody({ ...ask, from: { ...ask.from, chatKey } })).toBeNull()
    }
  })
  it('refuses a wrong type, a bad auto and a non-integer version', () => {
    expect(checkPeerAskBody({ ...ask, v: 1.5 })).toBeNull()
    expect(checkPeerAskBody({ ...ask, v: '1' })).toBeNull()
    expect(checkPeerAskBody({ ...ask, auto: false })).toBeNull()
    expect(checkPeerAskBody({ ...ask, askId: '' })).toBeNull()
    expect(checkPeerAskBody({ ...ask, agent: 3 })).toBeNull()
    expect(checkPeerAskBody({ ...ask, from: { ...ask.from, chatId: 4 } })).toBeNull()
  })
  it('refuses control characters in ids and names', () => {
    expect(checkPeerAskBody({ ...ask, agent: 'a\nb' })).toBeNull()
    expect(checkPeerAskBody({ ...ask, askId: 'a b' })).toBeNull()
  })
})

describe('checkPeerSideBody', () => {
  it('accepts a body and refuses extras, a long question and a bad key', () => {
    expect(checkPeerSideBody(side)).toEqual(side)
    expect(checkPeerSideBody({ ...side, extra: 1 })).toBeNull()
    expect(ASK_SIDE_QUESTION_MAX).toBe(4000)
    expect(checkPeerSideBody({ ...side, question: 'x'.repeat(4001) })).toBeNull()
    expect(checkPeerSideBody({ ...side, question: 'x'.repeat(4000) })).not.toBeNull()
    expect(checkPeerSideBody({ ...side, question: '' })).toBeNull()
    expect(checkPeerSideBody({ ...side, from: { agent: 'coder', chatKey: 'zz' } })).toBeNull()
    expect(checkPeerSideBody({ ...side, from: { ...side.from, chatId: 'c' } })).toBeNull()
    expect(checkPeerSideBody(null)).toBeNull()
  })
})

describe('checkPeerPoll', () => {
  it('accepts a minimal and a full poll', () => {
    expect(checkPeerPoll(poll)).toEqual(poll)
    expect(checkPeerPoll({ ...poll, chatId: '' })).toEqual({ ...poll, chatId: '' })
    const full = { ...poll, state: 'failed', reply: 'no', resetsAt: 1_700_000_000, refusal: 'restarted' }
    expect(checkPeerPoll(full)).toEqual(full)
  })
  it('refuses an unknown state or refusal, extras and bad numbers', () => {
    expect(checkPeerPoll({ ...poll, state: 'nope' })).toBeNull()
    expect(checkPeerPoll({ ...poll, refusal: 'nope' })).toBeNull()
    expect(checkPeerPoll({ ...poll, extra: 1 })).toBeNull()
    expect(checkPeerPoll({ ...poll, pending: -1 })).toBeNull()
    expect(checkPeerPoll({ ...poll, pending: 1.5 })).toBeNull()
    expect(checkPeerPoll({ ...poll, resetsAt: Number.NaN })).toBeNull()
    expect(checkPeerPoll({ ...poll, reply: 3 })).toBeNull()
    expect(checkPeerPoll({ ...poll, reply: 'x'.repeat(50_001) })).toBeNull()
    expect(checkPeerPoll({ ...poll, bootId: '' })).toBeNull()
  })
  it('takes every state', () => {
    for (const state of ['working', 'waiting', 'done', 'stopped', 'failed', 'limited', 'busy']) {
      expect(checkPeerPoll({ ...poll, state })).not.toBeNull()
    }
  })
})

describe('checkPeerPairBody', () => {
  it('accepts a body and refuses extras and a bad code, serverId or label', () => {
    expect(checkPeerPairBody(pairBody)).toEqual(pairBody)
    expect(checkPeerPairBody({ ...pairBody, extra: 1 })).toBeNull()
    expect(checkPeerPairBody({ ...pairBody, code: 'short' })).toBeNull()
    expect(checkPeerPairBody({ ...pairBody, serverId: 'xyz' })).toBeNull()
    expect(checkPeerPairBody({ ...pairBody, label: '' })).toBeNull()
    expect(checkPeerPairBody({ ...pairBody, label: 'a'.repeat(61) })).toBeNull()
    expect(checkPeerPairBody({ ...pairBody, label: 'a\nb' })).toBeNull()
  })
})

describe('checkPeerPairAnswer', () => {
  it('accepts an answer and refuses extras, a bad token and a bad agent', () => {
    expect(checkPeerPairAnswer(pairAnswer)).toEqual(pairAnswer)
    expect(checkPeerPairAnswer({ ...pairAnswer, extra: 1 })).toBeNull()
    expect(checkPeerPairAnswer({ ...pairAnswer, token: 'a b' })).toBeNull()
    expect(checkPeerPairAnswer({ ...pairAnswer, token: 'T'.repeat(16) })).toBeNull()
    expect(checkPeerPairAnswer({ ...pairAnswer, serverId: 'nope' })).toBeNull()
    expect(checkPeerPairAnswer({ ...pairAnswer, agents: [{ ...agent, extra: 1 }] })).toBeNull()
    expect(checkPeerPairAnswer({ ...pairAnswer, agents: [{ ...agent, color: 3 }] })).toBeNull()
    expect(checkPeerPairAnswer({ ...pairAnswer, agents: 'x' })).toBeNull()
    expect(checkPeerPairAnswer({ ...pairAnswer, agents: [{ ...agent, color: '#fff', icon: 'bot' }] })).not.toBeNull()
  })
})

describe('checkPeerAgentsAnswer', () => {
  it('accepts the list answer and refuses extras and a bad agent', () => {
    const a = { v: PEER_V, serverId: 'a'.repeat(16), agents: pairAnswer.agents }
    expect(checkPeerAgentsAnswer(a)).toEqual(a)
    expect(checkPeerAgentsAnswer({ ...a, token: 'x' })).toBeNull()
    expect(checkPeerAgentsAnswer({ ...a, agents: [{ ...agent, color: 3 }] })).toBeNull()
    expect(checkPeerAgentsAnswer({ ...a, serverId: 'nope' })).toBeNull()
  })

  it('refuses a description with a control character other than a newline or tab, in both answers', () => {
    const list = (description: string) => ({ v: PEER_V, serverId: 'a'.repeat(16), agents: [{ ...agent, description }] })
    expect(checkPeerAgentsAnswer(list('one\nTwo\tthree'))).not.toBeNull()
    for (const bad of ['a\rb', 'a\u0000b', 'a\u001bb', 'a\u007fb']) {
      expect(checkPeerAgentsAnswer(list(bad))).toBeNull()
      expect(checkPeerPairAnswer({ ...pairAnswer, agents: [{ ...agent, description: bad }] })).toBeNull()
    }
  })
})

describe('parsePairCode', () => {
  it('splits an https origin and a 43-char secret', () => {
    expect(parsePairCode(`https://mac.example.com#${secret}`)).toEqual({ origin: 'https://mac.example.com', secret })
    expect(parsePairCode(`https://mac.example.com:8443#${secret}`)).toEqual({ origin: 'https://mac.example.com:8443', secret })
  })
  it('refuses http, a path, a short or long secret and junk', () => {
    expect(parsePairCode(`http://mac.example.com#${secret}`)).toBeNull()
    expect(parsePairCode(`https://mac.example.com/x#${secret}`)).toBeNull()
    expect(parsePairCode(`https://mac.example.com/#${secret}`)).toBeNull()
    expect(parsePairCode(`https://user@mac.example.com#${secret}`)).toBeNull()
    expect(parsePairCode(`https://mac.example.com?a=1#${secret}`)).toBeNull()
    expect(parsePairCode(`https://mac.example.com#${'A'.repeat(42)}`)).toBeNull()
    expect(parsePairCode(`https://mac.example.com#${'A'.repeat(44)}`)).toBeNull()
    expect(parsePairCode(`https://mac.example.com#${'A'.repeat(42)}+`)).toBeNull()
    expect(parsePairCode(secret)).toBeNull()
    expect(parsePairCode('')).toBeNull()
    expect(parsePairCode(`https://a#b#${secret}`)).toBeNull()
  })
})
