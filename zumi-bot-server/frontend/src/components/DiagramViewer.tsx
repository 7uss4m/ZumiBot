import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  MAX_SCALE,
  MIN_SCALE,
  diagramFileName,
  fitView,
  pngSize,
  standaloneSvg,
  svgSize,
  wheelFactor,
  zoomAt,
  type View
} from '../state/diagramView'

const STEP = 1.25

function save(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** The SVG drawn onto a canvas on the page's own background, so a transparent diagram stays readable in a viewer. */
function svgToPng(svg: string, background: string): Promise<Blob> {
  const size = svgSize(svg)
  if (!size) return Promise.reject(new Error('no size'))
  const out = pngSize(size)
  const img = new Image()
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(standaloneSvg(svg, size))}`
  return img.decode().then(
    () =>
      new Promise<Blob>((resolve, reject) => {
        const canvas = document.createElement('canvas')
        canvas.width = out.width
        canvas.height = out.height
        const ctx = canvas.getContext('2d')
        if (!ctx) return reject(new Error('no canvas'))
        ctx.fillStyle = background
        ctx.fillRect(0, 0, out.width, out.height)
        ctx.drawImage(img, 0, 0, out.width, out.height)
        // A tainted canvas (a browser that refuses foreignObject labels) throws here, not at draw time.
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('empty'))), 'image/png')
      })
  )
}

/** A diagram over the whole window: wheel or pinch zooms at the pointer, drag pans, Download saves SVG or PNG. */
export function DiagramViewer({ svg, code, onClose }: { svg: string; code: string; onClose: () => void }) {
  const stage = useRef<HTMLDivElement>(null)
  const size = svgSize(svg)
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Pointers down on the stage: one pans, two pinch.
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const pinch = useRef(0)

  const viewport = useCallback((): { width: number; height: number } => {
    const r = stage.current?.getBoundingClientRect()
    return { width: r?.width ?? 800, height: r?.height ?? 600 }
  }, [])
  const fit = useCallback((): void => {
    setView(fitView(size ?? { width: 0, height: 0 }, viewport()))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the size is read from the svg string
  }, [svg, viewport])
  useLayoutEffect(fit, [fit])

  // Pointer coordinates relative to the stage's center, which is the zoom's origin.
  const local = (clientX: number, clientY: number): { x: number; y: number } => {
    const r = stage.current!.getBoundingClientRect()
    return { x: clientX - r.left - r.width / 2, y: clientY - r.top - r.height / 2 }
  }
  const zoomBy = (factor: number, at?: { x: number; y: number }): void =>
    setView((v) => zoomAt(v, v.scale * factor, at?.x ?? 0, at?.y ?? 0))

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
      else if (
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        (e.target instanceof HTMLElement && e.target.closest('input, textarea, [contenteditable]'))
      )
        return
      else if (e.key === '+' || e.key === '=') zoomBy(STEP)
      else if (e.key === '-') zoomBy(1 / STEP)
      else if (e.key === '0') fit()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, fit])

  // A wheel listener must be non-passive to stop the page behind from scrolling, which React's onWheel cannot be.
  useEffect(() => {
    const el = stage.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault()
      zoomBy(wheelFactor(e.deltaY), local(e.clientX, e.clientY))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // The page behind stays put while the viewer is open.
  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prev
    }
  }, [])

  const spread = (): number => {
    const [a, b] = [...pointers.current.values()]
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0
  }
  const onPointerDown = (e: React.PointerEvent): void => {
    e.currentTarget.setPointerCapture(e.pointerId)
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    pinch.current = spread()
    setDragging(true)
  }
  const onPointerMove = (e: React.PointerEvent): void => {
    const prev = pointers.current.get(e.pointerId)
    if (!prev) return
    const next = { x: e.clientX, y: e.clientY }
    pointers.current.set(e.pointerId, next)
    if (pointers.current.size >= 2) {
      const now = spread()
      if (pinch.current > 0 && now > 0) {
        const [a, b] = [...pointers.current.values()] as [{ x: number; y: number }, { x: number; y: number }]
        zoomBy(now / pinch.current, local((a.x + b.x) / 2, (a.y + b.y) / 2))
      }
      pinch.current = now
    } else {
      const dx = next.x - prev.x
      const dy = next.y - prev.y
      setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }))
    }
  }
  const onPointerUp = (e: React.PointerEvent): void => {
    pointers.current.delete(e.pointerId)
    pinch.current = spread()
    if (pointers.current.size === 0) setDragging(false)
  }

  const downloadSvg = (): void => {
    setError(null)
    save(new Blob([size ? standaloneSvg(svg, size) : svg], { type: 'image/svg+xml' }), diagramFileName(code, 'svg'))
  }
  const downloadPng = (): void => {
    setError(null)
    const bg = getComputedStyle(document.body).backgroundColor
    svgToPng(svg, bg).then(
      (blob) => save(blob, diagramFileName(code, 'png')),
      () => setError("PNG export isn't available in this browser. Use SVG.")
    )
  }

  const percent = `${Math.round(view.scale * 100)}%`
  return createPortal(
    <div className="diagram-viewer" role="dialog" aria-modal="true" aria-label="Diagram" data-testid="diagram-viewer">
      <div className="diagram-viewer-bar">
        <div className="diagram-viewer-group">
          <button
            type="button"
            className="btn small"
            data-testid="diagram-zoom-out"
            aria-label="Zoom out"
            disabled={view.scale <= MIN_SCALE}
            onClick={() => zoomBy(1 / STEP)}
          >
            −
          </button>
          <button
            type="button"
            className="btn small diagram-viewer-percent"
            data-testid="diagram-fit"
            aria-label="Fit to window"
            onClick={fit}
          >
            {percent}
          </button>
          <button
            type="button"
            className="btn small"
            data-testid="diagram-zoom-in"
            aria-label="Zoom in"
            disabled={view.scale >= MAX_SCALE}
            onClick={() => zoomBy(STEP)}
          >
            +
          </button>
        </div>
        <div className="diagram-viewer-group">
          {error !== null && (
            <span className="diagram-viewer-error" role="alert" data-testid="diagram-download-error">
              {error}
            </span>
          )}
          <button type="button" className="btn small" data-testid="diagram-download-svg" onClick={downloadSvg}>
            Download SVG
          </button>
          <button type="button" className="btn small" data-testid="diagram-download-png" onClick={downloadPng}>
            Download PNG
          </button>
          <button type="button" className="btn small" data-testid="diagram-close" aria-label="Close" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
      <div
        ref={stage}
        className={`diagram-viewer-stage${dragging ? ' dragging' : ''}`}
        data-testid="diagram-stage"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={fit}
      >
        <div
          className="diagram-viewer-canvas"
          style={{
            width: size?.width,
            height: size?.height,
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`
          }}
          dangerouslySetInnerHTML={{ __html: size ? standaloneSvg(svg, size) : svg }}
        />
      </div>
    </div>,
    document.body
  )
}
