import { useId, useMemo, useState, type ComponentProps } from 'react'
import type { ExtraProps } from 'react-markdown'
import { parseBoardBlock, type Board, type Shape } from '@zumibot/shared/whiteboard'
import { api } from '../api'
import { errorMessage } from '../errors'
import { previewGeometry, type WhiteboardScopeValue } from '../state/whiteboard'
import { CodeBlock } from './CodeBlock'

export interface WhiteboardBlockCardProps {
  code: string
  scope: WhiteboardScopeValue
  preProps: ComponentProps<'pre'> & ExtraProps
}

function shapeLabel(s: Shape): string {
  const line = s.label.replace(/\s+/g, ' ').trim()
  return line.length > 26 ? `${line.slice(0, 25)}…` : line
}

function StaticBoardPreview({ board }: { board: Board }) {
  const markerId = useId()
  const geo = useMemo(() => previewGeometry(board, 24), [board])
  // Draw `ui` screen frames first so shapes inside them paint on top.
  const ordered = useMemo(() => [...board.shapes].sort((a, b) => (a.kind === 'ui' ? 0 : 1) - (b.kind === 'ui' ? 0 : 1)), [board.shapes])

  return (
    <svg className="wb-preview" viewBox={geo.viewBox} role="img" aria-label={`Whiteboard preview with ${board.shapes.length} shapes`}>
      <defs>
        <marker id={markerId} markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
          <path d="M0,1 L7,4 L0,7 Z" className="wb-preview-arrowhead" />
        </marker>
      </defs>
      {geo.arrows.map((a) => (
        <g key={a.id}>
          <line x1={a.x1} y1={a.y1} x2={a.x2} y2={a.y2} className="wb-preview-arrow" markerEnd={`url(#${markerId})`} />
          {a.label && (
            <text x={a.mx} y={a.my - 4} textAnchor="middle" className="wb-preview-edge-label">
              {a.label.slice(0, 24)}
            </text>
          )}
        </g>
      ))}
      {ordered.map((s) => {
        const fill = s.kind === 'text' ? 'none' : `var(--wb-${s.color})`
        const stroke = s.kind === 'text' ? 'none' : `var(--wb-${s.color}-border)`
        const cx = s.x + s.w / 2
        const cy = s.y + s.h / 2
        const text = shapeLabel(s)
        return (
          <g key={s.id}>
            {s.kind === 'ellipse' ? (
              <ellipse cx={cx} cy={cy} rx={s.w / 2} ry={s.h / 2} fill={fill} stroke={stroke} strokeWidth="2" />
            ) : s.kind === 'diamond' ? (
              <polygon
                points={`${cx},${s.y} ${s.x + s.w},${cy} ${cx},${s.y + s.h} ${s.x},${cy}`}
                fill={fill}
                stroke={stroke}
                strokeWidth="2"
              />
            ) : s.kind === 'ui' ? (
              <>
                <rect x={s.x} y={s.y} width={s.w} height={s.h} rx="8" fill={fill} stroke={stroke} strokeWidth="2" />
                <line x1={s.x} y1={s.y + 24} x2={s.x + s.w} y2={s.y + 24} stroke={stroke} strokeWidth="1.5" />
              </>
            ) : s.kind === 'text' ? null : (
              <rect x={s.x} y={s.y} width={s.w} height={s.h} rx={s.kind === 'note' ? 3 : 8} fill={fill} stroke={stroke} strokeWidth="2" />
            )}
            {text && (
              <text
                x={s.kind === 'ui' ? s.x + 12 : cx}
                y={s.kind === 'ui' ? s.y + 16 : cy + 4}
                textAnchor={s.kind === 'ui' ? 'start' : 'middle'}
                className="wb-preview-text"
              >
                {text}
              </text>
            )}
          </g>
        )
      })}
    </svg>
  )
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
