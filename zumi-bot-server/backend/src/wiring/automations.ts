import { serveAutomationIpc } from '../core/automations/automationIpc'
import type { AutomationService } from '../core/automations/automationService'
import type { WiringContext } from './context'

/**
 * Zumi Bot's routine and workflow tools (docs/architecture/zumi-bot-automations.md). Their service saves through the editing
 * code the editors' RPCs use, which needs the schedulers and the workflow runner built much later, so it is set then
 * (setAutomations). Nothing calls before: only a Zumi Bot turn holds a capability, and none runs before the server listens.
 */
export async function wireAutomationIpc(ctx: Pick<WiringContext, 'undo' | 'bridgeHttp'>) {
  let automations: AutomationService | undefined
  const automationIpc = await serveAutomationIpc({
    service: {
      run: (owner, call) => (automations ? automations.run(owner, call) : Promise.reject(new Error('Routines and workflows unavailable')))
    },
    http: ctx.bridgeHttp
  })
  ctx.undo.push('automationIpc', () => automationIpc.close())
  return { automationIpc, setAutomations: (a: AutomationService) => void (automations = a) }
}
