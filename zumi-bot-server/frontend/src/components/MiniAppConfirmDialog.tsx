import { useEffect, useState } from 'react'
import { visibleLines, visibleText } from '@zumibot/shared/visibleText'

export type MiniAppConfirmRequest =
  | {
      kind: 'sendPrompt'
      appTitle: string
      pinned: boolean
      chatId: string
      targetLabel: string
      prompt: string
    }
  | {
      kind: 'ask'
      appTitle: string
      pinned: boolean
      chatId: string
      targetLabel: string
      prompt: string
    }
  | {
      kind: 'runWorkflow'
      appTitle: string
      pinned: boolean
      workflowLabel: string
      canTrust: boolean
      input?: string
    }

export interface MiniAppConfirmResolution {
  confirmed: boolean
  trust: boolean
}

interface Props {
  request: MiniAppConfirmRequest
  onResolve: (result: MiniAppConfirmResolution) => void
}

/** Confirmation modal for `zumi.sendPrompt` and `zumi.runWorkflow` bridge requests with optional scoped pin trust. */
export function MiniAppConfirmDialog({ request, onResolve }: Props) {
  const [remember, setRemember] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      onResolve({ confirmed: false, trust: false })
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onResolve])

  const appLabel = visibleText(request.appTitle || 'Mini-App')
  const showTrust = request.pinned && (request.kind === 'sendPrompt' || request.kind === 'ask' || request.canTrust)
  const heading =
    request.kind === 'sendPrompt'
      ? 'Send prompt from Mini-App?'
      : request.kind === 'ask'
        ? 'Ask agent from Mini-App?'
        : 'Run workflow from Mini-App?'
  const summary =
    request.kind === 'sendPrompt'
      ? `"${appLabel}" wants to send a prompt to ${visibleText(request.targetLabel)}.`
      : request.kind === 'ask'
        ? `"${appLabel}" wants to ask ${visibleText(request.targetLabel)} a read-only question (no tools).`
        : `"${appLabel}" wants to run workflow ${visibleText(request.workflowLabel)}.`
  const detailText =
    request.kind === 'sendPrompt' || request.kind === 'ask'
      ? visibleLines(request.prompt)
      : request.input !== undefined && request.input !== ''
        ? visibleLines(request.input)
        : null
  const trustLabel =
    request.kind === 'sendPrompt'
      ? `Always allow "${appLabel}" to send prompts to this chat`
      : request.kind === 'ask'
        ? `Always allow "${appLabel}" to ask this chat`
        : `Always allow "${appLabel}" to run "${visibleText(request.workflowLabel)}"`
  const confirmLabel = request.kind === 'sendPrompt' ? 'Send prompt' : request.kind === 'ask' ? 'Ask' : 'Run workflow'

  return (
    <div
      className="modal-backdrop"
      data-testid="miniapp-confirm-backdrop"
      onMouseDown={(e) => e.target === e.currentTarget && onResolve({ confirmed: false, trust: false })}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="miniapp-confirm-title">
        <h2 id="miniapp-confirm-title" className="modal-title">
          {heading}
        </h2>
        <p className="modal-message">{summary}</p>
        {detailText !== null && (
          <pre className="confirm-detail" data-testid="miniapp-confirm-detail">
            {detailText}
          </pre>
        )}
        {showTrust && (
          <label className="modal-message" style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
            <input type="checkbox" data-testid="miniapp-confirm-trust" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            <span>{trustLabel}</span>
          </label>
        )}
        <div className="modal-buttons">
          <button
            type="button"
            className="btn"
            data-testid="miniapp-confirm-cancel"
            autoFocus
            onClick={() => onResolve({ confirmed: false, trust: false })}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn primary"
            data-testid="miniapp-confirm-submit"
            onClick={() => onResolve({ confirmed: true, trust: showTrust && remember })}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
