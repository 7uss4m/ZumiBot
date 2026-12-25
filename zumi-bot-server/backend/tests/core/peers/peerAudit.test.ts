import { describe, expect, it } from 'vitest'
import { PEER_V, type PeerAskBody, type PeerSideBody } from '@zumibot/shared/peers'
import { auditedPeerRuns, type PeerAuditEvent } from '../../../src/core/peers/peerAudit'
import type { InboundPeer } from '../../../src/core/peers/peerStore'

const peer: InboundPeer = {
  id: 'p1',
  label: 'laptop',
  mine: false,
  teleport: false,
  agents: ['bob'],
  auto: false,
  sendWithoutOk: false,
  dailyCap: 20,
  addedAt: 0,
  lastUsedAt: null,
  asks: null
}
const ask: PeerAskBody = {
  v: PEER_V,
  askId: 'a1',
  agent: 'bob',
  message: 'private words',
  from: { agent: 'Ann', chatKey: 'a'.repeat(32) },
  chain: []
}
const side: PeerSideBody = { v: PEER_V, sideId: 's1', agent: 'bob', question: 'private q', from: { agent: 'Ann', chatKey: 'a'.repeat(32) } }
const sig = new AbortController().signal

describe('auditedPeerRuns', () => {
  it('records an ask once, at its first state report, with the chat and no text', async () => {
    const rows: PeerAuditEvent[] = []
    const seen: string[] = []
    const runs = auditedPeerRuns(
      {
        runForPeer: async (_p, _b, _s, onState) => {
          onState({ state: 'working', pending: 0, chatId: 'c1' })
          onState({ state: 'waiting', pending: 1, chatId: 'c1' })
          return { state: 'done', reply: 'ok' }
        },
        sideForPeer: async () => ({ state: 'done', reply: 'x' })
      },
      (e) => rows.push(e)
    )
    expect(await runs.run(peer, ask, sig, (s) => seen.push(s.state))).toEqual({ state: 'done', reply: 'ok' })
    expect(rows).toEqual([{ peer, kind: 'ask', agent: 'bob', chatId: 'c1' }])
    // The registry still gets every state report.
    expect(seen).toEqual(['working', 'waiting'])
    expect(JSON.stringify(rows)).not.toContain('private')
  })

  it('records nothing for an ask that is refused before it runs', async () => {
    const rows: PeerAuditEvent[] = []
    const runs = auditedPeerRuns(
      { runForPeer: async () => ({ refusal: 'notExposed' }), sideForPeer: async () => ({ refusal: 'noConversation' }) },
      (e) => rows.push(e)
    )
    await runs.run(peer, ask, sig, () => undefined)
    await runs.side(peer, side, sig)
    expect(rows).toEqual([])
  })

  it('records a side ask when the service says it is accepted', async () => {
    const rows: PeerAuditEvent[] = []
    const runs = auditedPeerRuns(
      {
        runForPeer: async () => ({ state: 'failed' }),
        sideForPeer: async (_p, _b, _s, accepted) => {
          accepted?.('c9')
          return { state: 'done', reply: 'x' }
        }
      },
      (e) => rows.push(e)
    )
    await runs.side(peer, side, sig)
    expect(rows).toEqual([{ peer, kind: 'side', agent: 'bob', chatId: 'c9' }])
  })

  it('passes a side ask its state reports on', async () => {
    const seen: string[] = []
    const runs = auditedPeerRuns(
      {
        runForPeer: async () => ({ state: 'failed' }),
        sideForPeer: async (_p, _b, _s, _accepted, onState) => {
          onState?.({ state: 'waiting', pending: 1, chatId: 'c9' })
          return { state: 'done', reply: 'x' }
        }
      },
      () => undefined
    )
    await runs.side(peer, side, sig, (s) => seen.push(s.state))
    expect(seen).toEqual(['waiting'])
  })
})
