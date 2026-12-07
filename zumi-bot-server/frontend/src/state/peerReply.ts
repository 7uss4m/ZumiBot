import { ASK_REPLY_MAX } from '@zumibot/shared/agentAsk'
import { FLEET_CAPS, jsonBytes } from '@zumibot/shared/fleet'
import type { PeerReplyAnswer } from '@zumibot/shared/types'
import type { InboxAnswer } from './inbox'

/** What the owner pressed on a held reply, as the Inbox carries it. */
export type PeerReplyPress = InboxAnswer & { kind: 'peerReply' }

/** The RPC's argument for a press: the same answer without the Inbox's `kind`. */
export function rpcAnswer(a: PeerReplyPress): PeerReplyAnswer {
  return 'send' in a ? { send: true, ...(a.text === undefined ? {} : { text: a.text }) } : { decline: true }
}

/** Send: the held reply as it is, or with the owner's edit when the text differs (null: never opened for editing). */
export function sendOf(original: string, draft: string | null): PeerReplyPress {
  return draft === null || draft === original ? { kind: 'peerReply', send: true } : { kind: 'peerReply', send: true, text: draft }
}

/**
 * Why an edited reply cannot be sent (the server refuses the first two too); null: it can. `original`: the held text, which
 * goes unedited with no text at all, so it needs no check. The edit also travels as an answer from another server's Inbox,
 * where the shell takes at most FLEET_CAPS.answerBytes of JSON, so the cap is in bytes of that JSON, not characters.
 */
export function draftProblem(draft: string, original: string | null = null): string | null {
  if (draft === original) return null
  if (draft.trim() === '') return 'Write a reply to send.'
  if (draft.length > ASK_REPLY_MAX) return `A reply holds at most ${ASK_REPLY_MAX.toLocaleString('en-US')} characters.`
  const bytes = jsonBytes({ kind: 'peerReply', send: true, text: draft })
  if (bytes === null || bytes > FLEET_CAPS.answerBytes)
    return `An edited reply holds at most ${FLEET_CAPS.answerBytes.toLocaleString('en-US')} bytes.`
  return null
}
