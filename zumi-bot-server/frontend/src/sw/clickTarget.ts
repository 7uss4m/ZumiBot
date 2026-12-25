import { inboxPath, settingsPath, todosPath } from '../state/route'

/**
 * Where a notification click goes when it is not a chat: a Notify message's, a Night Shift report's or a quiet summary's report Inbox page (its `message`), the Inbox for a to-do card's
 * question (answered there), a card reminder's card, Settings › Your twin for its report, else its workflow run, else null.
 */
export function clickUrl(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null
  if ((data as { kind?: unknown }).kind === 'twin-report') return settingsPath('twin')
  const { message, run, inbox, card } = data as {
    message?: unknown
    run?: { workflowId?: unknown; runId?: unknown } | null
    inbox?: unknown
    card?: unknown
  }
  if (typeof message === 'string') return inboxPath(message)
  if (inbox === true) return inboxPath()
  if (typeof card === 'string' && card !== '') return todosPath(card)
  if (run && typeof run.workflowId === 'string' && typeof run.runId === 'string') {
    return `/workflows/${encodeURIComponent(run.workflowId)}/runs/${encodeURIComponent(run.runId)}`
  }
  return null
}
