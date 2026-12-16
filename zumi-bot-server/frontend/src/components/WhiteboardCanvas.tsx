// Lazy-loaded chunk: React Flow and its stylesheet load only when the Whiteboard panel opens.
import '@xyflow/react/dist/style.css'
import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type TouchEvent as ReactTouchEvent
} from 'react'
import {
  Background,
  BackgroundVariant,
  BaseEdge,
  ConnectionMode,
  EdgeLabelRenderer,
  getBezierPath,
  Handle,
  MarkerType,
  NodeResizer,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useStore,
  type Connection,
  type Edge as RFEdge,
  type EdgeChange,
  type EdgeProps,
  type Node as RFNode,
  type NodeChange,
  type NodeProps,
  type OnResize,
  type OnResizeEnd
} from '@xyflow/react'
import { WB_LABEL_MAX, WB_SIZE_MAX, WB_SIZE_MIN, type Arrow, type Board, type Shape } from '@zumibot/shared/whiteboard'
import { applySelectionChanges, boardToFlow, pickArrowHandles, shapesOutsideViewport, WB_GRID } from '../state/whiteboard'

export interface WhiteboardCanvasHandle {
  fit(): void
  viewCentre(): { x: number; y: number }
}

export interface WhiteboardCanvasProps {
  board: Board
  selectedShapes: readonly string[]
  selectedArrows: readonly string[]
  autoFitCheck?: { seq: number; added: readonly Shape[] } | null
  onSelectionChange: (shapeIds: string[], arrowIds: string[]) => void
  onMoveShapes: (moves: { id: string; x: number; y: number }[]) => void
  onResizeShape: (id: string, box: { x: number; y: number; w: number; h: number }) => void
  onLabelShape: (id: string, label: string) => void
  onConnectArrow: (from: string, to: string) => void
  onLabelArrow: (id: string, label: string) => void
}

type WbNodeData = { shape: Shape; editing: boolean }
type WbCanvasNode = RFNode<WbNodeData, 'wbShape'>
type WbEdgeData = { arrow: Arrow; editing: boolean }
type WbCanvasEdge = RFEdge<WbEdgeData, 'wbArrow'>

interface CanvasActions {
  startEditShape(id: string): void
  finishEditShape(id: string, label: string): void
  startEditArrow(id: string): void
  finishEditArrow(id: string, label: string): void
  sizing(id: string, box: { x: number; y: number; w: number; h: number } | null): void
  commitResize(id: string, box: { x: number; y: number; w: number; h: number }): void
}

const CanvasActionsContext = createContext<CanvasActions | null>(null)

const SNAP_GRID: [number, number] = [WB_GRID, WB_GRID]
const MIN_ZOOM = 0.1
const MAX_ZOOM = 2
const FIT_OPTS = { padding: 0.12, minZoom: MIN_ZOOM, maxZoom: 1.2, duration: 150 }
const LONG_PRESS_MS = 450
const LONG_PRESS_MOVE_PX = 8

function InlineLabelEditor({
  value,
  multiline,
  ariaLabel,
  onDone
}: {
  value: string
  multiline: boolean
  ariaLabel: string
  onDone: (next: string) => void
}) {
  const [text, setText] = useState(value)
  const doneRef = useRef(false)
  const ref = useRef<HTMLTextAreaElement & HTMLInputElement>(null)

  const commit = useCallback(
    (v: string) => {
      if (doneRef.current) return
      doneRef.current = true
      onDone(v)
    },
    [onDone]
  )

  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.focus({ preventScroll: true })
    el.select()
  }, [])

  const onKeyDown = (e: React.KeyboardEvent): void => {
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      commit(value)
    } else if (e.key === 'Enter' && (!multiline || !e.shiftKey)) {
      e.preventDefault()
      commit(text)
    }
  }

  if (multiline) {
    return (
      <textarea
        ref={ref as React.RefObject<HTMLTextAreaElement>}
        className="wb-inline-input nodrag nopan nowheel"
        data-testid="wb-label-input"
        aria-label={ariaLabel}
        maxLength={WB_LABEL_MAX}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => commit(text)}
        onKeyDown={onKeyDown}
        onMouseDown={(e) => e.stopPropagation()}
      />
    )
  }
  return (
    <input
      ref={ref as React.RefObject<HTMLInputElement>}
      type="text"
      className="wb-inline-input single nodrag nopan nowheel"
      data-testid="wb-label-input"
      aria-label={ariaLabel}
      maxLength={WB_LABEL_MAX}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => commit(text)}
      onKeyDown={onKeyDown}
      onMouseDown={(e) => e.stopPropagation()}
    />
  )
}

/** Long-press recognizer for touch devices so phone users can open inline label editing without a double-click. */
function useLongPress(onTrigger: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const origin = useRef<{ x: number; y: number } | null>(null)

  const clear = useCallback(() => {
    if (timer.current !== null) {
      clearTimeout(timer.current)
      timer.current = null
    }
    origin.current = null
  }, [])

  useEffect(() => clear, [clear])

  const onTouchStart = useCallback(
    (e: ReactTouchEvent) => {
      if (e.touches.length !== 1) return clear()
      const t = e.touches[0]!
      origin.current = { x: t.clientX, y: t.clientY }
      timer.current = setTimeout(() => {
        timer.current = null
        onTrigger()
      }, LONG_PRESS_MS)
    },
    [clear, onTrigger]
  )

  const onTouchMove = useCallback(
    (e: ReactTouchEvent) => {
      if (!origin.current || e.touches.length !== 1) return clear()
      const t = e.touches[0]!
      if (Math.hypot(t.clientX - origin.current.x, t.clientY - origin.current.y) > LONG_PRESS_MOVE_PX) clear()
    },
    [clear]
  )

  return { onTouchStart, onTouchMove, onTouchEnd: clear, onTouchCancel: clear }
}

function WbShapeNode({ id, data, selected }: NodeProps<WbCanvasNode>) {
  const actions = useContext(CanvasActionsContext)
  const { shape, editing } = data
  const onResize = useCallback<OnResize>((_e, p) => actions?.sizing(id, { x: p.x, y: p.y, w: p.width, h: p.height }), [actions, id])
  const onResizeEnd = useCallback<OnResizeEnd>(
    (_e, p) => actions?.commitResize(id, { x: p.x, y: p.y, w: p.width, h: p.height }),
    [actions, id]
  )
  const triggerEdit = useCallback(() => actions?.startEditShape(id), [actions, id])
  const touchProps = useLongPress(triggerEdit)

  const labelView = editing ? (
    <InlineLabelEditor
      value={shape.label}
      multiline={shape.kind !== 'ui'}
      ariaLabel={`Label for ${shape.kind}`}
      onDone={(next) => actions?.finishEditShape(id, next)}
    />
  ) : (
    <span className="wb-shape-label" dir="auto">
      {shape.label || (shape.kind === 'text' ? 'Text' : shape.kind === 'ui' ? 'Screen' : '')}
    </span>
  )

  return (
    <>
      <div
        className={`wb-shape wb-kind-${shape.kind} wb-c-${shape.color}${selected ? ' selected' : ''}`}
        data-testid="wb-shape"
        data-shape-id={shape.id}
        data-kind={shape.kind}
        onDoubleClick={(e: ReactMouseEvent) => {
          e.stopPropagation()
          triggerEdit()
        }}
        {...touchProps}
      >
        {shape.kind === 'diamond' && (
          <svg className="wb-diamond-bg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <polygon points="50,2 98,50 50,98 2,50" vectorEffect="non-scaling-stroke" />
          </svg>
        )}
        {shape.kind === 'ui' ? (
          <>
            <div className="wb-ui-bar">
              <span className="wb-ui-dots" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              <div className="wb-ui-title">{labelView}</div>
            </div>
            <div className="wb-ui-body" />
          </>
        ) : (
          <div className="wb-shape-content">{labelView}</div>
        )}
      </div>
      <Handle type="source" position={Position.Top} id="t" className="wb-handle" />
      <Handle type="source" position={Position.Right} id="r" className="wb-handle" />
      <Handle type="source" position={Position.Bottom} id="b" className="wb-handle" />
      <Handle type="source" position={Position.Left} id="l" className="wb-handle" />
      <NodeResizer
        isVisible={selected && !editing}
        minWidth={WB_SIZE_MIN}
        minHeight={WB_SIZE_MIN}
        maxWidth={WB_SIZE_MAX}
        maxHeight={WB_SIZE_MAX}
        handleClassName="wb-resize-handle"
        lineClassName="wb-resize-line"
        onResize={onResize}
        onResizeEnd={onResizeEnd}
      />
    </>
  )
}

function WbArrowEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  markerEnd,
  selected,
  data
}: EdgeProps<WbCanvasEdge>) {
  const actions = useContext(CanvasActionsContext)
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition })
  const label = data?.arrow.label ?? ''
  const editing = data?.editing === true
  const triggerEdit = useCallback(() => actions?.startEditArrow(id), [actions, id])
  const touchProps = useLongPress(triggerEdit)

  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} className={`wb-edge-line${selected ? ' selected' : ''}`} />
      {(editing || label !== '') && (
        <EdgeLabelRenderer>
          <div
            className={`wb-edge-label nodrag nopan${editing ? ' editing' : ''}`}
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
            onDoubleClick={(e) => {
              e.stopPropagation()
              triggerEdit()
            }}
            {...touchProps}
          >
            {editing ? (
              <InlineLabelEditor
                value={label}
                multiline={false}
                ariaLabel="Arrow label"
                onDone={(next) => actions?.finishEditArrow(id, next)}
              />
            ) : (
              <span dir="auto">{label}</span>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  )
}

const NODE_TYPES = { wbShape: WbShapeNode }
const EDGE_TYPES = { wbArrow: WbArrowEdge }
const ARROW_MARKER = { type: MarkerType.ArrowClosed, width: 16, height: 16 }

const CanvasInner = forwardRef<WhiteboardCanvasHandle, WhiteboardCanvasProps>(function CanvasInner(p, ref) {
  const rf = useReactFlow()
  const wrap = useRef<HTMLDivElement>(null)
  const [touch] = useState(() => typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches)
  const [drag, setDrag] = useState<Record<string, { x: number; y: number }> | null>(null)
  const dragRef = useRef(drag)
  dragRef.current = drag
  const [sizing, setSizing] = useState<{ id: string; box: { x: number; y: number; w: number; h: number } } | null>(null)
  const [editingShape, setEditingShape] = useState<string | null>(null)
  const [editingArrow, setEditingArrow] = useState<string | null>(null)

  const latest = useRef(p)
  latest.current = p
  const selShapesRef = useRef<readonly string[]>(p.selectedShapes)
  selShapesRef.current = p.selectedShapes
  const selArrowsRef = useRef<readonly string[]>(p.selectedArrows)
  selArrowsRef.current = p.selectedArrows

  const fitSeqRef = useRef(1)
  const hasFittedRef = useRef(false)
  const [pendingFit, setPendingFit] = useState<{ seq: number; duration: number } | null>(() =>
    p.board.shapes.length > 0 ? { seq: 1, duration: 0 } : null
  )

  const requestFit = useCallback((duration: number = FIT_OPTS.duration) => {
    fitSeqRef.current += 1
    setPendingFit({ seq: fitSeqRef.current, duration })
  }, [])

  useImperativeHandle(
    ref,
    () => ({
      fit: () => requestFit(FIT_OPTS.duration),
      viewCentre: () => {
        const box = wrap.current?.getBoundingClientRect()
        if (!box || box.width === 0 || box.height === 0) return { x: 200, y: 150 }
        return rf.screenToFlowPosition({ x: box.left + box.width / 2, y: box.top + box.height / 2 })
      }
    }),
    [rf, requestFit]
  )

  const lastAutoFitSeqRef = useRef(0)
  useEffect(() => {
    const req = p.autoFitCheck
    if (!req || req.seq === lastAutoFitSeqRef.current) return
    lastAutoFitSeqRef.current = req.seq
    if (req.added.length === 0) return
    const box = wrap.current?.getBoundingClientRect()
    const size = box && box.width > 0 && box.height > 0 ? { width: box.width, height: box.height } : null
    if (!hasFittedRef.current || !size || shapesOutsideViewport(req.added, rf.getViewport(), size)) {
      requestFit(FIT_OPTS.duration)
    }
  }, [p.autoFitCheck, rf, requestFit])

  const shapeIds = useMemo(() => p.board.shapes.map((s) => s.id), [p.board.shapes])
  const allNodesReady = useStore(
    useCallback(
      (s) => {
        if (shapeIds.length === 0 || s.width <= 0 || s.height <= 0 || !s.nodesInitialized) return false
        for (const id of shapeIds) {
          const n = s.nodeLookup.get(id)
          if (!n || n.measured.width == null || n.measured.height == null || !n.internals.handleBounds) return false
        }
        return true
      },
      [shapeIds]
    )
  )

  useEffect(() => {
    if (pendingFit === null) return
    if (shapeIds.length === 0) {
      setPendingFit(null)
      return
    }
    if (!allNodesReady) return
    const { seq, duration } = pendingFit
    const frame = requestAnimationFrame(() => {
      hasFittedRef.current = true
      setPendingFit((cur) => (cur?.seq === seq ? null : cur))
      void rf.fitView({ ...FIT_OPTS, duration })
    })
    return () => cancelAnimationFrame(frame)
  }, [pendingFit, allNodesReady, shapeIds.length, rf])

  const selectedShapeSet = useMemo(() => new Set(p.selectedShapes), [p.selectedShapes])
  const selectedArrowSet = useMemo(() => new Set(p.selectedArrows), [p.selectedArrows])

  const flow = useMemo(() => boardToFlow(p.board), [p.board])

  const nodes: WbCanvasNode[] = useMemo(
    () =>
      flow.nodes.map((n) => {
        const box = sizing?.id === n.id ? sizing.box : null
        const pos = box ? { x: box.x, y: box.y } : (drag?.[n.id] ?? n.position)
        const width = box?.w ?? n.width
        const height = box?.h ?? n.height
        return {
          id: n.id,
          type: 'wbShape',
          position: pos,
          width,
          height,
          // Explicit measured dimensions prevent React Flow from hiding nodes or resetting resize starts.
          measured: { width, height },
          zIndex: n.zIndex,
          selected: selectedShapeSet.has(n.id),
          deletable: false,
          data: { shape: n.data.shape, editing: editingShape === n.id }
        }
      }),
    [flow.nodes, sizing, drag, selectedShapeSet, editingShape]
  )

  const nodeRects = useMemo(() => {
    const map = new Map<string, { x: number; y: number; w: number; h: number }>()
    for (const n of nodes) {
      map.set(n.id, { x: n.position.x, y: n.position.y, w: n.width ?? 0, h: n.height ?? 0 })
    }
    return map
  }, [nodes])

  const edges: WbCanvasEdge[] = useMemo(
    () =>
      flow.edges.map((e) => {
        const from = nodeRects.get(e.source)
        const to = nodeRects.get(e.target)
        const handles = from && to ? pickArrowHandles(from, to) : { sourceHandle: e.sourceHandle, targetHandle: e.targetHandle }
        return {
          id: e.id,
          type: 'wbArrow',
          source: e.source,
          target: e.target,
          sourceHandle: handles.sourceHandle,
          targetHandle: handles.targetHandle,
          markerEnd: ARROW_MARKER,
          selected: selectedArrowSet.has(e.id),
          deletable: false,
          data: { arrow: e.data.arrow, editing: editingArrow === e.id }
        }
      }),
    [flow.edges, nodeRects, selectedArrowSet, editingArrow]
  )

  const actions = useMemo<CanvasActions>(
    () => ({
      startEditShape: (id) => {
        setEditingArrow(null)
        setEditingShape(id)
      },
      finishEditShape: (id, label) => {
        setEditingShape((cur) => (cur === id ? null : cur))
        latest.current.onLabelShape(id, label)
      },
      startEditArrow: (id) => {
        setEditingShape(null)
        setEditingArrow(id)
      },
      finishEditArrow: (id, label) => {
        setEditingArrow((cur) => (cur === id ? null : cur))
        latest.current.onLabelArrow(id, label)
      },
      sizing: (id, box) => setSizing(box ? { id, box } : null),
      commitResize: (id, box) => {
        setSizing(null)
        latest.current.onResizeShape(id, box)
      }
    }),
    []
  )

  const onNodesChange = useCallback((changes: NodeChange<WbCanvasNode>[]) => {
    const selectChanges: { id: string; selected: boolean }[] = []
    const moving: Record<string, { x: number; y: number }> = {}
    let sawMove = false
    let dropped = false
    for (const c of changes) {
      if (c.type === 'select') {
        selectChanges.push({ id: c.id, selected: c.selected })
      } else if (c.type === 'position') {
        if (c.position) {
          moving[c.id] = c.position
          sawMove = true
        }
        if (c.dragging === false) dropped = true
      }
    }
    if (selectChanges.length > 0) {
      const nextShapes = applySelectionChanges(selShapesRef.current, selectChanges)
      if (nextShapes !== selShapesRef.current) {
        selShapesRef.current = nextShapes
        latest.current.onSelectionChange(nextShapes, [...selArrowsRef.current])
      }
    }
    if (sawMove) {
      setDrag((prev) => ({ ...(prev ?? {}), ...moving }))
    }
    if (dropped) {
      const merged = { ...(dragRef.current ?? {}), ...moving }
      setDrag(null)
      const moves = Object.entries(merged).map(([id, pos]) => ({ id, x: pos.x, y: pos.y }))
      if (moves.length > 0) latest.current.onMoveShapes(moves)
    }
  }, [])

  const onEdgesChange = useCallback((changes: EdgeChange<WbCanvasEdge>[]) => {
    const selectChanges: { id: string; selected: boolean }[] = []
    for (const c of changes) {
      if (c.type === 'select') selectChanges.push({ id: c.id, selected: c.selected })
    }
    if (selectChanges.length > 0) {
      const nextArrows = applySelectionChanges(selArrowsRef.current, selectChanges)
      if (nextArrows !== selArrowsRef.current) {
        selArrowsRef.current = nextArrows
        latest.current.onSelectionChange([...selShapesRef.current], nextArrows)
      }
    }
  }, [])

  const onConnect = useCallback((c: Connection) => {
    if (c.source && c.target) latest.current.onConnectArrow(c.source, c.target)
  }, [])

  const onEdgeDoubleClick = useCallback((_e: ReactMouseEvent, edge: WbCanvasEdge) => {
    setEditingShape(null)
    setEditingArrow(edge.id)
  }, [])

  return (
    <div ref={wrap} className="wb-canvas" data-testid="wb-canvas">
      <CanvasActionsContext.Provider value={actions}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          connectionMode={ConnectionMode.Loose}
          minZoom={MIN_ZOOM}
          maxZoom={MAX_ZOOM}
          snapToGrid
          snapGrid={SNAP_GRID}
          zoomOnDoubleClick={false}
          elevateNodesOnSelect={false}
          deleteKeyCode={null}
          panOnDrag={touch ? true : [1, 2]}
          selectionOnDrag={!touch}
          panActivationKeyCode="Space"
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onEdgeDoubleClick={onEdgeDoubleClick}
          proOptions={{ hideAttribution: true }}
        >
          <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} />
        </ReactFlow>
      </CanvasActionsContext.Provider>
    </div>
  )
})

export const WhiteboardCanvas = forwardRef<WhiteboardCanvasHandle, WhiteboardCanvasProps>(function WhiteboardCanvas(props, ref) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} ref={ref} />
    </ReactFlowProvider>
  )
})
