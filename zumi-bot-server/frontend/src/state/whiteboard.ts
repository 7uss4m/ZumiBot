import type { Element } from 'hast'
import {
  defaultSize,
  emptyBoard,
  WB_ARROWS_MAX,
  WB_COORD_MAX,
  WB_LABEL_MAX,
  WB_SHAPES_MAX,
  WB_SIZE_MAX,
  WB_SIZE_MIN,
  type Arrow,
  type Board,
  type Shape,
  type ShapeColor,
  type ShapeKind
} from '@zumibot/shared/whiteboard'

export const WB_GRID = 10
export const WB_HISTORY_MAX = 100
export const WB_SAVE_DEBOUNCE_MS = 600
export const WB_COLORS: readonly ShapeColor[] = [1, 2, 3, 4, 5, 6]

export const SHAPE_KIND_LABELS: Record<ShapeKind, string> = {
  box: 'Box',
  ellipse: 'Ellipse',
  diamond: 'Diamond',
  note: 'Note',
  text: 'Text',
  ui: 'UI screen'
}

export const snap = (n: number): number => Math.round(n / WB_GRID) * WB_GRID
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n))
const clampCoord = (n: number): number => clamp(snap(n), -WB_COORD_MAX, WB_COORD_MAX)
const clampSize = (n: number): number => clamp(snap(n), WB_SIZE_MIN, WB_SIZE_MAX)

/** Next unused id (`s1`, `s2`, … or `a1`, `a2`, …) across both shapes and arrows. */
export function nextId(board: Board, prefix: 's' | 'a'): string {
  const used = new Set<string>()
  for (const s of board.shapes) used.add(s.id)
  for (const a of board.arrows) used.add(a.id)
  for (let i = 1; ; i++) {
    const id = `${prefix}${i}`
    if (!used.has(id)) return id
  }
}

export type HandleSide = 't' | 'r' | 'b' | 'l'

export interface RectLike {
  x: number
  y: number
  w: number
  h: number
}

/**
 * Picks facing handle sides for an arrow from `from` to `to` from their relative positions.
 * When separated along only one axis (non-overlapping), always routes along that axis;
 * otherwise routes along the axis with the larger centre-to-centre distance.
 */
export function pickArrowHandles(from: RectLike, to: RectLike): { sourceHandle: HandleSide; targetHandle: HandleSide } {
  const dx = to.x + to.w / 2 - (from.x + from.w / 2)
  const dy = to.y + to.h / 2 - (from.y + from.h / 2)
  const gapX = Math.abs(dx) - (from.w + to.w) / 2
  const gapY = Math.abs(dy) - (from.h + to.h) / 2
  const horizontal = gapX > 0 && gapY <= 0 ? true : gapY > 0 && gapX <= 0 ? false : Math.abs(dx) >= Math.abs(dy)
  if (horizontal) {
    return dx >= 0 ? { sourceHandle: 'r', targetHandle: 'l' } : { sourceHandle: 'l', targetHandle: 'r' }
  }
  return dy >= 0 ? { sourceHandle: 'b', targetHandle: 't' } : { sourceHandle: 't', targetHandle: 'b' }
}

/** Shapes present in `next` whose ids did not exist in `prev`. */
export function addedShapes(prev: Board, next: Board): Shape[] {
  const known = new Set(prev.shapes.map((s) => s.id))
  return next.shapes.filter((s) => !known.has(s.id))
}

/** True when at least one shape extends outside the visible flow rectangle for `viewport` and canvas `size`. */
export function shapesOutsideViewport(
  shapes: readonly Shape[],
  viewport: { x: number; y: number; zoom: number },
  size: { width: number; height: number }
): boolean {
  if (shapes.length === 0 || size.width <= 0 || size.height <= 0 || viewport.zoom <= 0) return false
  const minX = -viewport.x / viewport.zoom
  const minY = -viewport.y / viewport.zoom
  const maxX = (size.width - viewport.x) / viewport.zoom
  const maxY = (size.height - viewport.y) / viewport.zoom
  for (const s of shapes) {
    if (s.x < minX || s.y < minY || s.x + s.w > maxX || s.y + s.h > maxY) return true
  }
  return false
}

/** Applies React Flow `{ id, selected }` changes to a controlled selection id list. Returns `current` if unchanged. */
export function applySelectionChanges(current: readonly string[], changes: readonly { id: string; selected: boolean }[]): string[] {
  if (changes.length === 0) return current as string[]
  const next = new Set(current)
  let changed = false
  for (const c of changes) {
    if (c.selected) {
      if (!next.has(c.id)) {
        next.add(c.id)
        changed = true
      }
    } else if (next.delete(c.id)) {
      changed = true
    }
  }
  return changed ? [...next] : (current as string[])
}

export interface WbFlowNode {
  id: string
  type: 'wbShape'
  position: { x: number; y: number }
  width: number
  height: number
  zIndex: number
  data: { shape: Shape }
}

export interface WbFlowEdge {
  id: string
  type: 'wbArrow'
  source: string
  target: string
  sourceHandle: HandleSide
  targetHandle: HandleSide
  data: { arrow: Arrow }
}

/**
 * Converts a Board into React Flow nodes and edges. `ui` screen frames render behind edges and non-`ui` shapes
 * (and larger frames behind smaller ones) so nested controls remain selectable on top.
 */
export function boardToFlow(board: Board): { nodes: WbFlowNode[]; edges: WbFlowEdge[] } {
  const uiSorted = board.shapes.filter((s) => s.kind === 'ui').sort((a, b) => b.w * b.h - a.w * a.h)
  const uiRank = new Map(uiSorted.map((s, idx) => [s.id, idx]))
  const byId = new Map(board.shapes.map((s) => [s.id, s]))
  const nodes: WbFlowNode[] = board.shapes.map((shape) => ({
    id: shape.id,
    type: 'wbShape',
    position: { x: shape.x, y: shape.y },
    width: shape.w,
    height: shape.h,
    zIndex: shape.kind === 'ui' ? -WB_SHAPES_MAX - 10 + (uiRank.get(shape.id) ?? 0) : 10,
    data: { shape }
  }))
  const edges: WbFlowEdge[] = board.arrows.map((arrow) => {
    const from = byId.get(arrow.from)
    const to = byId.get(arrow.to)
    const handles = from && to ? pickArrowHandles(from, to) : { sourceHandle: 'r' as HandleSide, targetHandle: 'l' as HandleSide }
    return {
      id: arrow.id,
      type: 'wbArrow',
      source: arrow.from,
      target: arrow.to,
      sourceHandle: handles.sourceHandle,
      targetHandle: handles.targetHandle,
      data: { arrow }
    }
  })
  return { nodes, edges }
}

/** Adds a new shape centred at `center`, snapped to the 10 px grid. Null when at `WB_SHAPES_MAX`. */
export function addShape(
  board: Board,
  kind: ShapeKind,
  center: { x: number; y: number },
  color: ShapeColor = 1
): { board: Board; shape: Shape } | null {
  if (board.shapes.length >= WB_SHAPES_MAX) return null
  const [w, h] = defaultSize(kind)
  const shape: Shape = {
    id: nextId(board, 's'),
    kind,
    x: clampCoord(center.x - w / 2),
    y: clampCoord(center.y - h / 2),
    w,
    h,
    label: '',
    color
  }
  return { board: { ...board, shapes: [...board.shapes, shape], by: 'user' }, shape }
}

export function moveShapes(board: Board, moves: readonly { id: string; x: number; y: number }[]): Board {
  if (moves.length === 0) return board
  const byId = new Map(moves.map((m) => [m.id, m]))
  let changed = false
  const shapes = board.shapes.map((s) => {
    const m = byId.get(s.id)
    if (!m) return s
    const x = clampCoord(m.x)
    const y = clampCoord(m.y)
    if (x === s.x && y === s.y) return s
    changed = true
    return { ...s, x, y }
  })
  return changed ? { ...board, shapes, by: 'user' } : board
}

export function resizeShape(board: Board, id: string, box: { x: number; y: number; w: number; h: number }): Board {
  let changed = false
  const shapes = board.shapes.map((s) => {
    if (s.id !== id) return s
    const x = clampCoord(box.x)
    const y = clampCoord(box.y)
    const w = clampSize(box.w)
    const h = clampSize(box.h)
    if (x === s.x && y === s.y && w === s.w && h === s.h) return s
    changed = true
    return { ...s, x, y, w, h }
  })
  return changed ? { ...board, shapes, by: 'user' } : board
}

export function setShapeLabel(board: Board, id: string, label: string): Board {
  const next = label.slice(0, WB_LABEL_MAX)
  let changed = false
  const shapes = board.shapes.map((s) => {
    if (s.id !== id || s.label === next) return s
    changed = true
    return { ...s, label: next }
  })
  return changed ? { ...board, shapes, by: 'user' } : board
}

export function setShapesColor(board: Board, ids: ReadonlySet<string>, color: ShapeColor): Board {
  if (ids.size === 0) return board
  let changed = false
  const shapes = board.shapes.map((s) => {
    if (!ids.has(s.id) || s.color === color) return s
    changed = true
    return { ...s, color }
  })
  return changed ? { ...board, shapes, by: 'user' } : board
}

/** Connects two distinct existing shapes with a new arrow. Null when invalid or at `WB_ARROWS_MAX`. */
export function addArrow(board: Board, from: string, to: string, label = ''): { board: Board; arrow: Arrow } | null {
  if (from === to || board.arrows.length >= WB_ARROWS_MAX) return null
  const hasFrom = board.shapes.some((s) => s.id === from)
  const hasTo = board.shapes.some((s) => s.id === to)
  if (!hasFrom || !hasTo) return null
  const arrow: Arrow = { id: nextId(board, 'a'), from, to, label: label.slice(0, WB_LABEL_MAX) }
  return { board: { ...board, arrows: [...board.arrows, arrow], by: 'user' }, arrow }
}

export function setArrowLabel(board: Board, id: string, label: string): Board {
  const next = label.slice(0, WB_LABEL_MAX)
  let changed = false
  const arrows = board.arrows.map((a) => {
    if (a.id !== id || a.label === next) return a
    changed = true
    return { ...a, label: next }
  })
  return changed ? { ...board, arrows, by: 'user' } : board
}

/** Removes the picked shapes and arrows, plus any arrows connected to a removed shape. */
export function deleteSelection(board: Board, shapeIds: ReadonlySet<string>, arrowIds: ReadonlySet<string>): Board {
  if (shapeIds.size === 0 && arrowIds.size === 0) return board
  const shapes = board.shapes.filter((s) => !shapeIds.has(s.id))
  const arrows = board.arrows.filter((a) => !arrowIds.has(a.id) && !shapeIds.has(a.from) && !shapeIds.has(a.to))
  if (shapes.length === board.shapes.length && arrows.length === board.arrows.length) return board
  return { ...board, shapes, arrows, by: 'user' }
}

export const clearBoard = (): Board => emptyBoard()

/** Bounded undo/redo history for the board (at most `WB_HISTORY_MAX` past states). */
export interface BoardHistory {
  past: Board[]
  present: Board
  future: Board[]
}

export const createHistory = (initial: Board): BoardHistory => ({ past: [], present: initial, future: [] })

export function pushHistory(h: BoardHistory, next: Board, max = WB_HISTORY_MAX): BoardHistory {
  if (next === h.present) return h
  const past = [...h.past, h.present]
  if (past.length > max) past.splice(0, past.length - max)
  return { past, present: next, future: [] }
}

export function undoHistory(h: BoardHistory): BoardHistory {
  if (h.past.length === 0) return h
  const previous = h.past[h.past.length - 1]!
  return { past: h.past.slice(0, -1), present: previous, future: [h.present, ...h.future] }
}

export function redoHistory(h: BoardHistory): BoardHistory {
  if (h.future.length === 0) return h
  const next = h.future[0]!
  return { past: [...h.past, h.present], present: next, future: h.future.slice(1) }
}

export const canUndo = (h: BoardHistory): boolean => h.past.length > 0
export const canRedo = (h: BoardHistory): boolean => h.future.length > 0

/** Resets history when an external load or apply replaces the board. */
export const resetHistory = (board: Board): BoardHistory => ({ past: [], present: board, future: [] })

/** Whether a board change should schedule a debounced save (600 ms). */
export function saveDecision(localEdit: boolean, loaded: boolean): { schedule: boolean; delayMs: number } {
  return { schedule: localEdit && loaded, delayMs: WB_SAVE_DEBOUNCE_MS }
}

const sameShape = (a: Shape, b: Shape): boolean =>
  a.id === b.id &&
  a.kind === b.kind &&
  a.x === b.x &&
  a.y === b.y &&
  a.w === b.w &&
  a.h === b.h &&
  a.label === b.label &&
  a.color === b.color

const sameArrow = (a: Arrow, b: Arrow): boolean => a.id === b.id && a.from === b.from && a.to === b.to && a.label === b.label

/** True when two boards carry the exact same shapes and arrows in order (ignoring `by` and `updatedAt`). */
export function boardsEqual(a: Board, b: Board): boolean {
  if (a.shapes.length !== b.shapes.length || a.arrows.length !== b.arrows.length) return false
  for (let i = 0; i < a.shapes.length; i++) if (!sameShape(a.shapes[i]!, b.shapes[i]!)) return false
  for (let i = 0; i < a.arrows.length; i++) if (!sameArrow(a.arrows[i]!, b.arrows[i]!)) return false
  return true
}

/**
 * Three-way merge of a board against the last server snapshot (`base`):
 * - remote additions and remote edits to ids the user did not touch since `base` survive
 * - local additions and local edits win over remote edits or remote deletes of the same id
 * - local deletes since `base` stay deleted
 * - remote deletes of untouched ids are applied
 * Dangling arrows (or arrow ids colliding with shapes) are dropped and caps are enforced.
 */
export function rebaseBoard(base: Board, local: Board, remote: Board): Board {
  const baseShapes = new Map(base.shapes.map((s) => [s.id, s]))
  const localShapes = new Map(local.shapes.map((s) => [s.id, s]))
  const remoteShapes = new Map(remote.shapes.map((s) => [s.id, s]))

  const shapes: Shape[] = []
  for (const r of remote.shapes) {
    if (shapes.length >= WB_SHAPES_MAX) break
    const b = baseShapes.get(r.id)
    const l = localShapes.get(r.id)
    if (b && !l) continue
    if (l && (!b || !sameShape(b, l))) shapes.push(l)
    else shapes.push(r)
  }
  for (const l of local.shapes) {
    if (shapes.length >= WB_SHAPES_MAX) break
    if (remoteShapes.has(l.id)) continue
    const b = baseShapes.get(l.id)
    if (!b || !sameShape(b, l)) shapes.push(l)
  }

  const shapeIds = new Set(shapes.map((s) => s.id))
  const validArrow = (a: Arrow): boolean => !shapeIds.has(a.id) && shapeIds.has(a.from) && shapeIds.has(a.to) && a.from !== a.to

  const baseArrows = new Map(base.arrows.map((a) => [a.id, a]))
  const localArrows = new Map(local.arrows.map((a) => [a.id, a]))
  const remoteArrows = new Map(remote.arrows.map((a) => [a.id, a]))

  const arrows: Arrow[] = []
  for (const r of remote.arrows) {
    if (arrows.length >= WB_ARROWS_MAX) break
    const b = baseArrows.get(r.id)
    const l = localArrows.get(r.id)
    if (b && !l) continue
    const picked = l && (!b || !sameArrow(b, l)) ? l : r
    if (validArrow(picked)) arrows.push(picked)
  }
  for (const l of local.arrows) {
    if (arrows.length >= WB_ARROWS_MAX) break
    if (remoteArrows.has(l.id)) continue
    const b = baseArrows.get(l.id)
    if ((!b || !sameArrow(b, l)) && validArrow(l)) arrows.push(l)
  }

  const merged: Board = { v: 1, shapes, arrows, by: 'user', updatedAt: remote.updatedAt }
  return boardsEqual(merged, remote) ? remote : merged
}

export type ChangedAction = { kind: 'ignore-echo' | 'defer-sync' | 'sync-now'; ownEchoes: number }

/**
 * Decides what to do when `whiteboard:changed` arrives for the open chat:
 * absorbs the panel's own save echoes, defers a sync while a save or fetch is in flight,
 * and otherwise syncs immediately (never dropping remote changes while local edits are pending).
 */
export function changedAction(state: { saving: boolean; syncing: boolean; ownEchoes: number }): ChangedAction {
  if (state.ownEchoes > 0) return { kind: 'ignore-echo', ownEchoes: state.ownEchoes - 1 }
  if (state.saving || state.syncing) return { kind: 'defer-sync', ownEchoes: 0 }
  return { kind: 'sync-now', ownEchoes: 0 }
}

export type WhiteboardShortcut = 'delete' | 'undo' | 'redo' | null

export interface ShortcutEventLike {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  altKey: boolean
}

/** Resolves a whiteboard keyboard shortcut only when focus/target is inside the panel and not a typing control. */
export function resolveWhiteboardShortcut(
  e: ShortcutEventLike,
  opts: { inPanel: boolean; typingTarget: boolean; hasSelection: boolean }
): WhiteboardShortcut {
  if (!opts.inPanel || opts.typingTarget) return null
  if (e.key === 'Delete' || e.key === 'Backspace') return opts.hasSelection ? 'delete' : null
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    const k = e.key.toLowerCase()
    if (k === 'z' && !e.shiftKey) return 'undo'
    if ((k === 'z' && e.shiftKey) || k === 'y') return 'redo'
  }
  return null
}

export function canSendBoard(board: Board, running: boolean, canSend: boolean): boolean {
  return canSend && !running && board.shapes.length > 0
}

/** The picked `ui` shape id when exactly one shape is picked and it is a `ui` frame; null otherwise. */
export function pickedUiShapeId(board: Board, selectedShapeIds: readonly string[]): string | null {
  if (selectedShapeIds.length !== 1) return null
  const s = board.shapes.find((x) => x.id === selectedShapeIds[0])
  return s?.kind === 'ui' ? s.id : null
}

export function canMakeMiniApp(board: Board, selectedShapeIds: readonly string[], running: boolean, canSend: boolean): boolean {
  return canSend && !running && pickedUiShapeId(board, selectedShapeIds) !== null
}

/** Context for rendering ```whiteboard blocks inside finished, non-foreign, non-read-only chat replies. */
export interface WhiteboardScopeValue {
  chatId: string
  agent: string
  streaming: boolean
  readOnly: boolean
  onOpen: () => void
}

export function shouldRenderWhiteboard(scope: WhiteboardScopeValue | null | undefined, foreign: boolean): boolean {
  if (!scope || foreign) return false
  if (scope.streaming || scope.readOnly) return false
  return true
}

/** Extracts the raw JSON text of a ```whiteboard fence from a hast `<pre>` node, or null for any other block. */
export function whiteboardSourceFromNode(pre: Element | undefined): string | null {
  const codeEl = pre?.children[0]
  if (codeEl?.type !== 'element' || codeEl.tagName !== 'code') return null
  const classes = codeEl.properties?.className
  if (!Array.isArray(classes)) return null
  const isWb = classes.map(String).some((c) => c.toLowerCase() === 'language-whiteboard')
  if (!isWb) return null
  return codeEl.children
    .map((c) => (c.type === 'text' ? c.value : ''))
    .join('')
    .replace(/\n$/, '')
}

export interface PreviewArrow {
  id: string
  x1: number
  y1: number
  x2: number
  y2: number
  mx: number
  my: number
  label: string
}

export interface PreviewGeometry {
  viewBox: string
  minX: number
  minY: number
  width: number
  height: number
  arrows: PreviewArrow[]
}

/** Static SVG bounding box and centre-to-centre arrow coordinates for `WhiteboardBlockCard`. */
export function previewGeometry(board: Board, pad = 24): PreviewGeometry {
  if (board.shapes.length === 0) {
    return { viewBox: '0 0 200 100', minX: 0, minY: 0, width: 200, height: 100, arrows: [] }
  }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  const byId = new Map<string, Shape>()
  for (const s of board.shapes) {
    byId.set(s.id, s)
    if (s.x < minX) minX = s.x
    if (s.y < minY) minY = s.y
    if (s.x + s.w > maxX) maxX = s.x + s.w
    if (s.y + s.h > maxY) maxY = s.y + s.h
  }
  const vx = minX - pad
  const vy = minY - pad
  const width = Math.max(120, maxX - minX + pad * 2)
  const height = Math.max(80, maxY - minY + pad * 2)
  const arrows: PreviewArrow[] = []
  for (const a of board.arrows) {
    const f = byId.get(a.from)
    const t = byId.get(a.to)
    if (!f || !t) continue
    const x1 = f.x + f.w / 2
    const y1 = f.y + f.h / 2
    const x2 = t.x + t.w / 2
    const y2 = t.y + t.h / 2
    arrows.push({ id: a.id, x1, y1, x2, y2, mx: (x1 + x2) / 2, my: (y1 + y2) / 2, label: a.label })
  }
  return { viewBox: `${vx} ${vy} ${width} ${height}`, minX: vx, minY: vy, width, height, arrows }
}
