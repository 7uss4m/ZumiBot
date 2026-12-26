import { useId, useMemo } from 'react'
import type { Board, Shape } from '@zumibot/shared/whiteboard'
import { previewGeometry } from '../state/whiteboard'

function shapeLabel(s: Shape): string {
  const line = s.label.replace(/\s+/g, ' ').trim()
  return line.length > 26 ? `${line.slice(0, 25)}…` : line
}

/** A board as a still picture: an agent's block in a reply, and a sent sketch in the viewer. */
export function StaticBoardPreview({ board }: { board: Board }) {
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
