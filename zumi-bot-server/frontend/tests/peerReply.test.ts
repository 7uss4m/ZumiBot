import { describe, expect, it } from 'vitest'
import { ASK_REPLY_MAX } from '@zumibot/shared/agentAsk'
import { FLEET_CAPS, jsonBytes } from '@zumibot/shared/fleet'
import { draftProblem, rpcAnswer, sendOf } from '../src/state/peerReply'

describe('sendOf', () => {
  it('sends the reply as it is when nothing was edited', () => {
    expect(sendOf('The answer', null)).toEqual({ kind: 'peerReply', send: true })
    expect(sendOf('The answer', 'The answer')).toEqual({ kind: 'peerReply', send: true })
  })
  it('sends the edit when the text changed', () => {
    expect(sendOf('The answer', 'A better answer')).toEqual({ kind: 'peerReply', send: true, text: 'A better answer' })
  })
})

describe('draftProblem', () => {
  it('needs something to send', () => {
    expect(draftProblem('')).toBe('Write a reply to send.')
    expect(draftProblem('  \n ')).toBe('Write a reply to send.')
    expect(draftProblem('ok')).toBeNull()
  })
  it('stops at the reply cap', () => {
    expect(draftProblem('x'.repeat(ASK_REPLY_MAX))).toBeNull()
    expect(draftProblem('x'.repeat(ASK_REPLY_MAX + 1))).toBe(`A reply holds at most ${ASK_REPLY_MAX.toLocaleString('en-US')} characters.`)
  })
})

describe('rpcAnswer', () => {
  it('drops the Inbox kind and keeps exactly the RPC shapes', () => {
    expect(rpcAnswer({ kind: 'peerReply', send: true })).toEqual({ send: true })
    expect(rpcAnswer({ kind: 'peerReply', send: true, text: 'edited' })).toEqual({ send: true, text: 'edited' })
    expect(rpcAnswer({ kind: 'peerReply', decline: true })).toEqual({ decline: true })
  })
})

describe('draftProblem and the Fleet answer cap', () => {
  const bytesOf = (text: string) => jsonBytes({ kind: 'peerReply', send: true, text })!
  it('takes an edit whose answer JSON is exactly at the cap, and refuses one byte more', () => {
    // A quote is 2 bytes in JSON, so this stays under the character cap while the JSON reaches the byte cap.
    const room = (FLEET_CAPS.answerBytes - bytesOf('')) / 2
    expect(bytesOf('"'.repeat(room))).toBe(FLEET_CAPS.answerBytes)
    expect(draftProblem('"'.repeat(room))).toBeNull()
    expect(bytesOf('"'.repeat(room) + 'x')).toBe(FLEET_CAPS.answerBytes + 1)
    expect(draftProblem('"'.repeat(room) + 'x')).toBe(
      `An edited reply holds at most ${FLEET_CAPS.answerBytes.toLocaleString('en-US')} bytes.`
    )
  })
  it('counts UTF-8 bytes and escapes, not characters', () => {
    // 'é' is 2 bytes, so 40 000 of them are under the character cap and over the byte cap.
    expect('é'.repeat(40_000).length).toBeLessThan(ASK_REPLY_MAX)
    expect(draftProblem('é'.repeat(40_000))).toMatch(/bytes/)
    // A newline is two bytes in JSON.
    expect(draftProblem('a\n'.repeat(24_000))).toMatch(/bytes/)
    expect(draftProblem('a\n'.repeat(10_000))).toBeNull()
  })
  it('keeps the character cap too', () => {
    expect(draftProblem('x'.repeat(ASK_REPLY_MAX + 1))).toMatch(/characters/)
  })
  it('an unedited reply needs no check, however long, since it goes with no text', () => {
    const long = 'é'.repeat(40_000)
    expect(draftProblem(long, long)).toBeNull()
    expect(draftProblem(long + 'x', long)).toMatch(/bytes/)
  })
})
