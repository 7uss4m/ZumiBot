/**
 * Whiteboard mode (docs/architecture/whiteboard.md): a per-chat canvas of shapes and arrows the user sketches and
 * sends, and an agent draws back through a ```whiteboard block. Pure: parsing, limits, the text the agent reads.
 */

export type ShapeKind = 'box' | 'ellipse' | 'diamond' | 'note' | 'text' | 'ui'
export const SHAPE_KINDS: readonly ShapeKind[] = ['box', 'ellipse', 'diamond', 'note', 'text', 'ui']

/** The palette: index into `--wb-1`..`--wb-6` (light and dark in CSS). */
export type ShapeColor = 1 | 2 | 3 | 4 | 5 | 6

export interface Shape {
  id: string
  kind: ShapeKind
  x: number
  y: number
  w: number
  h: number
  label: string
  color: ShapeColor
  /** A `ui` shape sitting inside another `ui` shape (a button in a screen): set on read, from geometry. Never stored. */
}

export interface Arrow {
  id: string
  from: string
  to: string
  label: string
}

export interface Board {
  v: 1
  shapes: Shape[]
  arrows: Arrow[]
  /** Who drew last: 'user' or the agent's name. */
  by: string
  updatedAt: number
}

export const WB_SHAPES_MAX = 300
export const WB_ARROWS_MAX = 500
export const WB_LABEL_MAX = 500
export const WB_SIZE_MIN = 20
export const WB_SIZE_MAX = 5000
export const WB_COORD_MAX = 100_000
export const WB_ID_MAX = 40
/** Gap placed between the current board's bounding box and auto-laid-out incoming shapes on Apply. */
export const WB_LAYOUT_GAP = 80
/** A ```whiteboard block or a saved board's JSON over this is refused (UTF-16 length is close enough for a cap). */
export const WB_JSON_MAX = 256 * 1024

export const emptyBoard = (): Board => ({ v: 1, shapes: [], arrows: [], by: 'user', updatedAt: 0 })

const DEFAULT_SIZE: Record<ShapeKind, [number, number]> = {
  box: [160, 70],
  ellipse: [140, 80],
  diamond: [140, 90],
  note: [180, 120],
  text: [160, 40],
  ui: [320, 220]
}
export const defaultSize = (kind: ShapeKind): [number, number] => DEFAULT_SIZE[kind]

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const num = (v: unknown, fallback: number): number => (isNum(v) ? v : fallback)
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n))
const ID_RE = /^[A-Za-z0-9_-]+$/

const idOf = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 && v.length <= WB_ID_MAX && ID_RE.test(v) ? v : null)
const labelOf = (v: unknown): string => (typeof v === 'string' ? v.slice(0, WB_LABEL_MAX) : '')
const colorOf = (v: unknown): ShapeColor => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 6 ? (v as ShapeColor) : 1)
const kindOf = (v: unknown): ShapeKind | null => {
  if (typeof v !== 'string') return null
  // Agents say these; they mean ours.
  const k = v.toLowerCase()
  const alias: Record<string, ShapeKind> = {
    rect: 'box',
    rectangle: 'box',
    circle: 'ellipse',
    oval: 'ellipse',
    sticky: 'note',
    label: 'text',
    screen: 'ui',
    frame: 'ui',
    decision: 'diamond'
  }
  if ((SHAPE_KINDS as readonly string[]).includes(k)) return k as ShapeKind
  return alias[k] ?? null
}

/** One shape, rebuilt key by key; null when it has no usable id or kind. Missing geometry gets a default size at 0,0. */
export function parseShape(v: unknown): Shape | null {
  if (!isObj(v)) return null
  const id = idOf(v.id)
  const kind = kindOf(v.kind ?? v.type)
  if (!id || !kind) return null
  const [dw, dh] = DEFAULT_SIZE[kind]
  return {
    id,
    kind,
    x: Math.round(clamp(num(v.x, 0), -WB_COORD_MAX, WB_COORD_MAX)),
    y: Math.round(clamp(num(v.y, 0), -WB_COORD_MAX, WB_COORD_MAX)),
    w: Math.round(clamp(num(v.w ?? v.width, dw), WB_SIZE_MIN, WB_SIZE_MAX)),
    h: Math.round(clamp(num(v.h ?? v.height, dh), WB_SIZE_MIN, WB_SIZE_MAX)),
    label: labelOf(v.label ?? v.text),
    color: colorOf(v.color)
  }
}

export function parseArrow(v: unknown): Arrow | null {
  if (!isObj(v)) return null
  const id = idOf(v.id)
  const from = idOf(v.from)
  const to = idOf(v.to)
  if (!id || !from || !to || from === to) return null
  return { id, from, to, label: labelOf(v.label) }
}

/**
 * A board from untrusted JSON (a saved file, an RPC arg, an agent's block). Bad entries drop; duplicate ids keep the
 * first; an arrow to a missing shape drops; caps cut the rest. Null when the top level is not a board at all.
 */
export function parseBoard(v: unknown, by = 'user', updatedAt = 0): Board | null {
  if (!isObj(v) || !Array.isArray(v.shapes)) return null
  const ids = new Set<string>()
  const shapes: Shape[] = []
  for (const raw of v.shapes) {
    if (shapes.length >= WB_SHAPES_MAX) break
    const s = parseShape(raw)
    if (!s || ids.has(s.id)) continue
    ids.add(s.id)
    shapes.push(s)
  }
  const arrows: Arrow[] = []
  const arrowIds = new Set<string>()
  for (const raw of Array.isArray(v.arrows) ? v.arrows : []) {
    if (arrows.length >= WB_ARROWS_MAX) break
    const a = parseArrow(raw)
    if (!a || arrowIds.has(a.id) || ids.has(a.id) || !ids.has(a.from) || !ids.has(a.to)) continue
    arrowIds.add(a.id)
    arrows.push(a)
  }
  return {
    v: 1,
    shapes,
    arrows,
    by: typeof v.by === 'string' && v.by.length > 0 ? v.by.slice(0, 100) : by,
    updatedAt: typeof v.updatedAt === 'number' && Number.isFinite(v.updatedAt) ? v.updatedAt : updatedAt
  }
}

interface RawShapeFlags {
  hasX: boolean
  hasY: boolean
  hasW: boolean
  hasH: boolean
}

/** Records which geometry fields were explicitly provided in raw JSON, matching `parseBoard`'s first-valid-id rules. */
function rawShapeFlags(raw: unknown): Map<string, RawShapeFlags> {
  const out = new Map<string, RawShapeFlags>()
  if (!isObj(raw) || !Array.isArray(raw.shapes)) return out
  for (const r of raw.shapes) {
    if (out.size >= WB_SHAPES_MAX) break
    const parsed = parseShape(r)
    if (!parsed || out.has(parsed.id)) continue
    const obj = r as Record<string, unknown>
    out.set(parsed.id, {
      hasX: isNum(obj.x),
      hasY: isNum(obj.y),
      hasW: isNum(obj.w ?? obj.width),
      hasH: isNum(obj.h ?? obj.height)
    })
  }
  return out
}

/** The text of a ```whiteboard fence as a board (plus its raw JSON object for Apply), or an error line to show in its place. */
export function parseBoardBlock(code: string): { ok: true; board: Board; raw: Record<string, unknown> } | { ok: false; error: string } {
  if (code.length > WB_JSON_MAX) return { ok: false, error: 'Whiteboard block is too big.' }
  let json: unknown
  try {
    json = JSON.parse(code)
  } catch {
    return { ok: false, error: 'Whiteboard block is not valid JSON.' }
  }
  const board = parseBoard(json, 'agent')
  if (!board) return { ok: false, error: 'Whiteboard block needs a "shapes" list.' }
  if (board.shapes.length === 0) return { ok: false, error: 'Whiteboard block has no shapes.' }
  return { ok: true, board: layoutMissing(board, json), raw: json as Record<string, unknown> }
}

/** A board where every shape has a place: an agent that gave no x/y gets its shapes laid in rows, left to right. */
export function layoutMissing(
  board: Board,
  raw: unknown,
  opts?: { origin?: { x: number; y: number }; skipIds?: ReadonlySet<string> }
): Board {
  const flags = rawShapeFlags(raw)
  const origin = opts?.origin ?? { x: 0, y: 0 }
  const skipIds = opts?.skipIds
  const autoIds = new Set<string>()
  for (const s of board.shapes) {
    if (skipIds?.has(s.id)) continue
    const f = flags.get(s.id)
    if (!(f && f.hasX && f.hasY)) autoIds.add(s.id)
  }
  if (autoIds.size === 0) return board
  // Order by arrows: a shape comes after what points at it, so a flow reads left to right.
  const depth = new Map<string, number>(board.shapes.map((s) => [s.id, 0]))
  for (let pass = 0; pass < board.shapes.length; pass++) {
    let moved = false
    for (const a of board.arrows) {
      const d = (depth.get(a.from) ?? 0) + 1
      if (d > (depth.get(a.to) ?? 0) && d < board.shapes.length) {
        depth.set(a.to, d)
        moved = true
      }
    }
    if (!moved) break
  }
  let minCol = Infinity
  for (const id of autoIds) {
    const col = depth.get(id) ?? 0
    if (col < minCol) minCol = col
  }
  if (!Number.isFinite(minCol)) minCol = 0
  const rowsByCol = new Map<number, number>()
  const shapes = board.shapes.map((s) => {
    if (!autoIds.has(s.id)) return s
    const col = (depth.get(s.id) ?? 0) - minCol
    const row = rowsByCol.get(col) ?? 0
    rowsByCol.set(col, row + 1)
    return {
      ...s,
      x: Math.round(clamp(origin.x + col * 240, -WB_COORD_MAX, WB_COORD_MAX)),
      y: Math.round(clamp(origin.y + row * 140, -WB_COORD_MAX, WB_COORD_MAX))
    }
  })
  return { ...board, shapes }
}

/** The shapes inside `outer` (fully, by bounds), outer itself left out. */
export function shapesInside(board: Board, outerId: string): Shape[] {
  const o = board.shapes.find((s) => s.id === outerId)
  if (!o) return []
  return board.shapes.filter((s) => s.id !== o.id && s.x >= o.x && s.y >= o.y && s.x + s.w <= o.x + o.w && s.y + s.h <= o.y + o.h)
}

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim()
const named = (s: Shape): string => (s.label ? `"${oneLine(s.label)}"` : `(unlabelled ${s.kind})`)

/**
 * What the agent reads when the user sends the board: a plain outline (what's connected to what, what sits in which
 * screen) followed by the exact JSON, so it can both understand it and draw back with the same ids.
 */
export function boardPrompt(board: Board, note: string): string {
  const byId = new Map(board.shapes.map((s) => [s.id, s]))
  const lines: string[] = []
  const nested = new Set<string>()
  const screens = board.shapes.filter((s) => s.kind === 'ui')
  for (const sc of screens) {
    const inner = shapesInside(board, sc.id)
    for (const i of inner) nested.add(i.id)
    lines.push(
      `- UI screen ${named(sc)} [${sc.id}] containing: ${inner.length ? inner.map((i) => `${i.kind} ${named(i)}`).join(', ') : 'nothing yet'}`
    )
  }
  for (const s of board.shapes) if (s.kind !== 'ui' && !nested.has(s.id)) lines.push(`- ${s.kind} ${named(s)} [${s.id}]`)
  for (const a of board.arrows) {
    const f = byId.get(a.from)
    const t = byId.get(a.to)
    if (f && t) lines.push(`- ${named(f)} → ${named(t)}${a.label ? ` (${oneLine(a.label)})` : ''}`)
  }
  const json = JSON.stringify({ shapes: board.shapes, arrows: board.arrows })
  const ask = note.trim() || 'Here is my whiteboard sketch. Read it as a diagram and tell me what you see.'
  return [ask, '', '<whiteboard>', lines.length ? lines.join('\n') : '(empty board)', '', json, '</whiteboard>'].join('\n')
}

const BOARD_OPEN = '<whiteboard>\n'
const BOARD_CLOSE = '\n</whiteboard>'

/** A message `boardPrompt` made, taken apart: the chat shows the note as text and the board as an attachment. */
export interface BoardMessage {
  note: string
  /** The `<whiteboard>` block as sent. */
  block: string
  board: Board
}

/** Null for any text that does not end in a readable whiteboard block, which then shows as typed. */
export function splitBoardPrompt(text: string): BoardMessage | null {
  if (!text.endsWith(BOARD_CLOSE)) return null
  // The last one that starts a line is the block's own: its labels are on one line, and only the note comes before it.
  const nl = text.lastIndexOf(`\n${BOARD_OPEN}`)
  const at = nl >= 0 ? nl + 1 : text.startsWith(BOARD_OPEN) ? 0 : -1
  if (at < 0) return null
  const block = text.slice(at)
  const body = block.slice(0, -BOARD_CLOSE.length)
  const json = body.slice(body.lastIndexOf('\n') + 1)
  if (json.length > WB_JSON_MAX) return null
  try {
    const board = parseBoard(JSON.parse(json))
    return board && { note: text.slice(0, at).trim(), block, board }
  } catch {
    return null
  }
}

/** A message's words for a title, label or copy, without the whiteboard text only the agent reads. */
export function withoutBoard(text: string): string {
  const sent = splitBoardPrompt(text)
  return sent ? sent.note || 'Whiteboard' : text
}

/** An edited note with the board of the original message back under it. */
export function withBoardOf(original: string, note: string): string {
  const sent = splitBoardPrompt(original)
  if (!sent) return note
  return note.trim() === '' ? sent.block : `${note}\n\n${sent.block}`
}

/** Asks the agent to build the picked UI shape as a Mini-App. */
export function miniAppPrompt(board: Board, shapeId: string): string | null {
  const s = board.shapes.find((x) => x.id === shapeId)
  if (!s || s.kind !== 'ui') return null
  const sub: Board = { ...board, shapes: [s, ...shapesInside(board, s.id)], arrows: [] }
  const ids = new Set(sub.shapes.map((x) => x.id))
  sub.arrows = board.arrows.filter((a) => ids.has(a.from) && ids.has(a.to))
  return boardPrompt(
    sub,
    `Build the UI screen ${named(s)} from my whiteboard wireframe as a working Mini-App with miniapps_create. ` +
      'Keep the layout of the boxes inside it (positions are pixels on the board), use their labels as the real controls and text, and make it interactive with sample data.'
  )
}

/**
 * Merges an agent's board into the current one: same id replaces, new ids add. When `raw` is given, new shapes with
 * omitted `x`/`y` are auto-laid-out to the right of `current`'s bounding box (`maxX + WB_LAYOUT_GAP`, aligned to
 * `minY`), while reused ids keep their existing position and size for any geometry fields omitted in `raw`.
 */
export function mergeBoards(current: Board, incoming: Board, by: string, at: number, raw?: unknown): Board {
  const shapes = new Map(current.shapes.map((s) => [s.id, s]))
  let prepared = incoming
  if (raw !== undefined) {
    let origin = { x: 0, y: 0 }
    if (current.shapes.length > 0) {
      let minY = Infinity
      let maxX = -Infinity
      for (const s of current.shapes) {
        if (s.y < minY) minY = s.y
        if (s.x + s.w > maxX) maxX = s.x + s.w
      }
      origin = { x: maxX + WB_LAYOUT_GAP, y: minY }
    }
    const flags = rawShapeFlags(raw)
    const laid = layoutMissing(incoming, raw, { origin, skipIds: new Set(shapes.keys()) })
    prepared = {
      ...laid,
      shapes: laid.shapes.map((s) => {
        const existing = shapes.get(s.id)
        const f = flags.get(s.id)
        if (!existing || !f) return s
        return {
          ...s,
          x: f.hasX ? s.x : existing.x,
          y: f.hasY ? s.y : existing.y,
          w: f.hasW ? s.w : existing.w,
          h: f.hasH ? s.h : existing.h
        }
      })
    }
  }
  for (const s of prepared.shapes) shapes.set(s.id, s)
  const arrows = new Map(current.arrows.map((a) => [a.id, a]))
  for (const a of prepared.arrows) arrows.set(a.id, a)
  return parseBoard({ shapes: [...shapes.values()], arrows: [...arrows.values()] }, by, at) ?? current
}

/** Appended to the system prompt so agents know the fence exists. Short: every turn pays for it. */
export const WHITEBOARD_SYSTEM =
  'Whiteboard: the user may send a sketch inside <whiteboard>…</whiteboard> (an outline, then JSON). To draw on their board, reply with a fenced ```whiteboard block holding JSON ' +
  '{"shapes":[{"id","kind":"box|ellipse|diamond|note|text|ui","x","y","w","h","label","color":1-6}],"arrows":[{"id","from","to","label"}]}. ' +
  'Reuse an id to change that shape; new ids add shapes. x/y may be left out for automatic layout. A "ui" shape is a screen; shapes inside its bounds are its parts. The user clicks Apply to put it on the board.'
