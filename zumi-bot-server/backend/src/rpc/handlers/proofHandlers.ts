import { PROOF, PROOF_TEXT_MAX } from '@zumibot/shared/proof'
import { bool, strMax, todoId } from '../args'
import type { HandlerContext } from './context'
import type { AreaHandlers, HandlerDeps } from './deps'

export type ProofHandlerDeps = Pick<HandlerDeps, 'proof' | 'todos'>

const PROOF_ID_RE = /^[A-Za-z0-9-]{1,64}$/

function proofId(v: unknown): string {
  if (typeof v !== 'string' || !PROOF_ID_RE.test(v)) throw new TypeError('proofId must be a proof id')
  return v
}

/** A moment in the clip, in whole milliseconds. */
function moment(v: unknown): number {
  if (!Number.isInteger(v) || (v as number) < 0 || (v as number) > PROOF.maxMs) throw new TypeError('atMs must be a moment in the clip')
  return v as number
}

/** The proof:* RPC methods: filming a finished card, and sending it back from a moment of its clip. */
export function createProofHandlers(d: ProofHandlerDeps, ctx: Pick<HandlerContext, 'taskCards'>): AreaHandlers {
  const proof = () => {
    if (!d.proof) throw new Error('Proofs are not available')
    return d.proof
  }
  return {
    'proof:setRecord': (id, on) => proof().setRecord(todoId(id), bool(on, 'on')),
    'proof:record': (id) => proof().record(todoId(id)),
    'proof:canRecord': async (id) => {
      const card = todoId(id)
      return proof().canRecord(await d.todos.card(card))
    },
    'proof:sendBack': (id, proof_, atMs, text) => {
      const body = strMax(text, 'text', PROOF_TEXT_MAX)
      if (body.trim() === '') throw new TypeError('text must not be empty')
      return proof().sendBack(todoId(id), proofId(proof_), moment(atMs), body, (card, message, staged) =>
        ctx.taskCards.reply(card, message, staged)
      )
    }
  }
}
