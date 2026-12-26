import { useMemo, useState, type ComponentProps } from 'react'
import type { ExtraProps } from 'react-markdown'
import { parseBoardBlock } from '@zumibot/shared/whiteboard'
import { api } from '../api'
import { errorMessage } from '../errors'
import type { WhiteboardScopeValue } from '../state/whiteboard'
import { CodeBlock } from './CodeBlock'
import { StaticBoardPreview } from './WhiteboardPreview'

export interface WhiteboardBlockCardProps {
  code: string
  scope: WhiteboardScopeValue
  preProps: ComponentProps<'pre'> & ExtraProps
}

/** Inline card for a ```whiteboard reply block: static SVG preview, Show JSON, and Apply to board (never silent). */
export function WhiteboardBlockCard({ code, scope, preProps }: WhiteboardBlockCardProps) {
  const parsed = useMemo(() => parseBoardBlock(code), [code])
  const [showJson, setShowJson] = useState(false)
  const [applying, setApplying] = useState(false)
  const [applied, setApplied] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!parsed.ok) {
    return (
      <div className="wb-card-bad" data-testid="whiteboard-block-error">
        <CodeBlock {...preProps} />
        <div className="wb-card-err" role="alert">
          {parsed.error}
        </div>
      </div>
    )
  }

  const shapeCount = parsed.board.shapes.length
  const countLabel = shapeCount === 1 ? '1 shape' : `${shapeCount} shapes`

  const handleApply = (): void => {
    if (applying) return
    setApplying(true)
    setError(null)
    api.whiteboard.apply(scope.chatId, parsed.raw, scope.agent).then(
      () => {
        setApplying(false)
        setApplied(true)
        scope.onOpen()
      },
      (err: unknown) => {
        setApplying(false)
        setError(errorMessage(err))
      }
    )
  }

  return (
    <div className="wb-card" data-testid="whiteboard-block-card">
      <div className="wb-card-head">
        <span className="wb-card-title">
          Whiteboard <span className="wb-card-count">{countLabel}</span>
        </span>
        <div className="wb-card-actions">
          <button type="button" className="btn small" data-testid="wb-card-json" onClick={() => setShowJson((s) => !s)}>
            {showJson ? 'Show preview' : 'Show JSON'}
          </button>
          <button type="button" className="btn small primary" data-testid="wb-card-apply" disabled={applying} onClick={handleApply}>
            {applying ? 'Applying…' : applied ? 'Apply again' : 'Apply to board'}
          </button>
        </div>
      </div>
      {error && (
        <div className="wb-card-err" role="alert">
          {error}
        </div>
      )}
      {showJson ? <CodeBlock {...preProps} /> : <StaticBoardPreview board={parsed.board} />}
    </div>
  )
}
