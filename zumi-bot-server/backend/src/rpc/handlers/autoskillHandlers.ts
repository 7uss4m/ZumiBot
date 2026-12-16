import { str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type AutoskillHandlerDeps = Pick<HandlerDeps, 'autoskill'>

/** The autoskill:* RPC methods: repeated requests offered as a skill or /command (docs/architecture/autoskill.md). */
export function createAutoskillHandlers(d: AutoskillHandlerDeps): AreaHandlers {
  return {
    'autoskill:list': () => d.autoskill.list(),
    'autoskill:accept': (id) => d.autoskill.accept(str(id, 'id')),
    'autoskill:dismiss': (id) => d.autoskill.dismiss(str(id, 'id'))
  }
}
