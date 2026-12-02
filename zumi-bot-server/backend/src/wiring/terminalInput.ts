import { createInputApplication } from '../core/terminalInput/inputApplication'
import type { WiringContext } from './context'

/**
 * Terminal input (docs/architecture/terminal-input.md): sudo, ssh and git prompts, login links. Null on Windows; a failure
 * costs the runs the cards, never the start.
 */
export async function wireTerminalInput(ctx: Pick<WiringContext, 'undo'>) {
  const inputs = await createInputApplication().catch((err: unknown) => {
    console.error('terminal input unavailable:', (err as { code?: unknown } | null)?.code ?? 'error')
    return null
  })
  if (inputs) ctx.undo.push('inputs', () => inputs.close())
  return { inputs }
}
