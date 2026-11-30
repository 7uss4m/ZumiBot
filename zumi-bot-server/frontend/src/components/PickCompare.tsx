import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { beforeWidthPct, nudge, slidePos } from '../state/pickCards'

interface Props {
  /** The before or reference shot, shown on the left of the divider. */
  left: string
  /** The after-shot; null while there is none, and then the left one is shown alone. */
  right: string | null
  leftLabel: string
}

/** Two shots stacked at the after-shot's scale, the top one clipped by a draggable divider. */
export function PickCompare({ left, right, leftLabel }: Props) {
  const [pos, setPos] = useState(0.5)
  const [sizes, setSizes] = useState<{ left: number; right: number }>({ left: 0, right: 0 })
  const box = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)
  const move = (e: PointerEvent): void => {
    const r = box.current?.getBoundingClientRect()
    if (dragging.current && r) setPos(slidePos(e.clientX, r.left, r.width))
  }
  const key = (e: KeyboardEvent): void => {
    const next = nudge(pos, e.key)
    if (next === pos && !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
    e.preventDefault()
    setPos(next)
  }
  if (right === null)
    return (
      <div className="pick-compare" data-testid="pick-compare">
        <img className="pick-shot" src={left} alt={leftLabel} draggable={false} />
        <span className="pick-tag pick-tag-left">{leftLabel}</span>
      </div>
    )
  return (
    <div
      className="pick-compare pick-compare-slide"
      data-testid="pick-compare"
      ref={box}
      onPointerDown={(e) => {
        dragging.current = true
        e.currentTarget.setPointerCapture(e.pointerId)
        move(e)
      }}
      onPointerMove={move}
      onPointerUp={() => {
        dragging.current = false
      }}
      onPointerCancel={() => {
        dragging.current = false
      }}
    >
      <img
        className="pick-shot"
        src={right}
        alt="After"
        draggable={false}
        onLoad={(e) => {
          // Read here: the updater runs later, when the event's currentTarget is already null.
          const width = e.currentTarget.naturalWidth
          setSizes((s) => ({ ...s, right: width }))
        }}
      />
      <div className="pick-clip" style={{ clipPath: `inset(0 ${(1 - pos) * 100}% 0 0)` }}>
        <img
          className="pick-shot pick-shot-top"
          src={left}
          alt={leftLabel}
          draggable={false}
          style={{ width: `${beforeWidthPct(sizes.left, sizes.right)}%` }}
          onLoad={(e) => {
            const width = e.currentTarget.naturalWidth
            setSizes((s) => ({ ...s, left: width }))
          }}
        />
      </div>
      <span className="pick-tag pick-tag-left">{leftLabel}</span>
      <span className="pick-tag pick-tag-right">After</span>
      <div
        className="pick-divider"
        role="slider"
        tabIndex={0}
        aria-label={`${leftLabel} and After`}
        aria-orientation="horizontal"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pos * 100)}
        style={{ left: `${pos * 100}%` }}
        onKeyDown={key}
      />
    </div>
  )
}
