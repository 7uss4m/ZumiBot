import { describe, expect, it } from 'vitest'
import {
  boardPrompt,
  defaultSize,
  emptyBoard,
  layoutMissing,
  mergeBoards,
  miniAppPrompt,
  parseArrow,
  parseBoard,
  parseBoardBlock,
  parseShape,
  SHAPE_KINDS,
  shapesInside,
  WB_ARROWS_MAX,
  WB_COORD_MAX,
  WB_ID_MAX,
  WB_JSON_MAX,
  WB_LABEL_MAX,
  WB_LAYOUT_GAP,
  WB_SHAPES_MAX,
  WB_SIZE_MAX,
  WB_SIZE_MIN,
  WHITEBOARD_SYSTEM,
  type Board,
  type Shape
} from '../src/whiteboard'

const shape = (id: string, o: Partial<Shape> = {}): Shape => ({
  id,
  kind: 'box',
  x: 0,
  y: 0,
  w: 160,
  h: 70,
  label: '',
  color: 1,
  ...o
})

describe('parseShape and parseArrow', () => {
  it('maps kind aliases and type/width/height/text shorthands', () => {
    const cases: [string, string][] = [
      ['rect', 'box'],
      ['RECTANGLE', 'box'],
      ['circle', 'ellipse'],
      ['oval', 'ellipse'],
      ['sticky', 'note'],
      ['label', 'text'],
      ['screen', 'ui'],
      ['frame', 'ui'],
      ['decision', 'diamond']
    ]
    for (const [alias, expected] of cases) {
      const s = parseShape({ id: 'a1', type: alias, width: 200, height: 100, text: 'Hi', color: 3 })
      expect(s).toEqual({ id: 'a1', kind: expected, x: 0, y: 0, w: 200, h: 100, label: 'Hi', color: 3 })
    }
  })

  it('drops shapes with invalid id, kind or container', () => {
    expect(parseShape(null)).toBeNull()
    expect(parseShape([])).toBeNull()
    expect(parseShape({ id: '', kind: 'box' })).toBeNull()
    expect(parseShape({ id: 'bad id', kind: 'box' })).toBeNull()
    expect(parseShape({ id: 'a'.repeat(WB_ID_MAX + 1), kind: 'box' })).toBeNull()
    expect(parseShape({ id: 's1', kind: 'triangle' })).toBeNull()
  })

  it('clamps geometry, caps label, and defaults invalid numbers or colors', () => {
    const s = parseShape({
      id: 's1',
      kind: 'box',
      x: WB_COORD_MAX + 999,
      y: -WB_COORD_MAX - 999,
      w: 5,
      h: WB_SIZE_MAX + 50,
      label: 'x'.repeat(WB_LABEL_MAX + 25),
      color: 99
    })
    expect(s).toEqual({
      id: 's1',
      kind: 'box',
      x: WB_COORD_MAX,
      y: -WB_COORD_MAX,
      w: WB_SIZE_MIN,
      h: WB_SIZE_MAX,
      label: 'x'.repeat(WB_LABEL_MAX),
      color: 1
    })
    for (const kind of SHAPE_KINDS) {
      const [dw, dh] = defaultSize(kind)
      expect(parseShape({ id: 'd', kind })).toMatchObject({ x: 0, y: 0, w: dw, h: dh, color: 1, label: '' })
    }
  })

  it('drops bad or self-pointing arrows', () => {
    expect(parseArrow(null)).toBeNull()
    expect(parseArrow({ id: 'e1', from: 'a', to: 'a' })).toBeNull()
    expect(parseArrow({ id: 'bad/id', from: 'a', to: 'b' })).toBeNull()
    expect(parseArrow({ id: 'e1', from: 'a', to: 'b', label: 'next' })).toEqual({ id: 'e1', from: 'a', to: 'b', label: 'next' })
  })
})

describe('parseBoard', () => {
  it('returns null when top level is not a board', () => {
    expect(parseBoard(null)).toBeNull()
    expect(parseBoard([])).toBeNull()
    expect(parseBoard({})).toBeNull()
    expect(parseBoard({ shapes: 'nope' })).toBeNull()
  })

  it('drops bad entries, keeps first duplicate id, and drops arrows to missing shapes or colliding ids', () => {
    const b = parseBoard(
      {
        shapes: [
          null,
          { id: 'a', kind: 'rect', label: 'First' },
          { id: 'a', kind: 'box', label: 'Second' },
          { id: 'b', kind: 'circle', label: 'Two' },
          { id: 'bad', kind: 'unknown' }
        ],
        arrows: [
          { id: 'e1', from: 'a', to: 'b', label: 'ok' },
          { id: 'e1', from: 'b', to: 'a', label: 'dup' },
          { id: 'a', from: 'a', to: 'b', label: 'collides with shape id' },
          { id: 'e2', from: 'a', to: 'missing' },
          { id: 'e3', from: 'missing', to: 'b' }
        ]
      },
      'architect',
      42
    )
    expect(b).toEqual({
      v: 1,
      shapes: [shape('a', { label: 'First' }), shape('b', { kind: 'ellipse', w: 140, h: 80, label: 'Two' })],
      arrows: [{ id: 'e1', from: 'a', to: 'b', label: 'ok' }],
      by: 'architect',
      updatedAt: 42
    })
  })

  it('enforces shape and arrow caps', () => {
    const shapes = Array.from({ length: WB_SHAPES_MAX + 20 }, (_, i) => ({ id: `s${i}`, kind: 'box' }))
    const arrows = Array.from({ length: WB_ARROWS_MAX + 20 }, (_, i) => ({
      id: `a${i}`,
      from: `s${i % 10}`,
      to: `s${(i % 10) + 1}`
    }))
    const b = parseBoard({ shapes, arrows })
    expect(b?.shapes.length).toBe(WB_SHAPES_MAX)
    expect(b?.arrows.length).toBe(WB_ARROWS_MAX)
  })
})

describe('parseBoardBlock and layoutMissing', () => {
  it('refuses oversized, invalid JSON, missing shapes, or empty shapes', () => {
    expect(parseBoardBlock('x'.repeat(WB_JSON_MAX + 1))).toEqual({ ok: false, error: 'Whiteboard block is too big.' })
    expect(parseBoardBlock('{nope')).toEqual({ ok: false, error: 'Whiteboard block is not valid JSON.' })
    expect(parseBoardBlock('{}')).toEqual({ ok: false, error: 'Whiteboard block needs a "shapes" list.' })
    expect(parseBoardBlock('{"shapes":[]}')).toEqual({ ok: false, error: 'Whiteboard block has no shapes.' })
  })

  it('auto-lays out shapes with missing x/y left to right by arrows and preserves given coords', () => {
    const code = JSON.stringify({
      shapes: [
        { id: 'start', kind: 'box', label: 'Start' },
        { id: 'mid', kind: 'diamond', label: 'Check' },
        { id: 'end', kind: 'box', label: 'End' },
        { id: 'pinned', kind: 'note', x: 500, y: 300, label: 'Pinned' }
      ],
      arrows: [
        { id: 'e1', from: 'start', to: 'mid' },
        { id: 'e2', from: 'mid', to: 'end' }
      ]
    })
    const res = parseBoardBlock(code)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const byId = new Map(res.board.shapes.map((s) => [s.id, s]))
    expect(byId.get('start')?.x).toBe(0)
    expect(byId.get('mid')?.x).toBe(240)
    expect(byId.get('end')?.x).toBe(480)
    expect(byId.get('pinned')).toMatchObject({ x: 500, y: 300 })
  })

  it('handles arrow cycles in layoutMissing without looping forever', () => {
    const raw = {
      shapes: [
        { id: 'a', kind: 'box' },
        { id: 'b', kind: 'box' }
      ],
      arrows: [
        { id: 'e1', from: 'a', to: 'b' },
        { id: 'e2', from: 'b', to: 'a' }
      ]
    }
    const parsed = parseBoard(raw)!
    const laid = layoutMissing(parsed, raw)
    expect(laid.shapes.length).toBe(2)
  })
})

describe('mergeBoards', () => {
  it('replaces shapes and arrows by id and adds new ones', () => {
    const cur: Board = {
      v: 1,
      shapes: [shape('a', { label: 'Old A' }), shape('b', { label: 'Keep B' })],
      arrows: [{ id: 'e1', from: 'a', to: 'b', label: 'old' }],
      by: 'user',
      updatedAt: 10
    }
    const inc: Board = {
      v: 1,
      shapes: [shape('a', { label: 'New A', color: 2 }), shape('c', { label: 'Added C' })],
      arrows: [
        { id: 'e1', from: 'a', to: 'b', label: 'updated' },
        { id: 'e2', from: 'b', to: 'c', label: 'new' }
      ],
      by: 'agent',
      updatedAt: 0
    }
    const merged = mergeBoards(cur, inc, 'architect', 99)
    expect(merged.by).toBe('architect')
    expect(merged.updatedAt).toBe(99)
    expect(merged.shapes.map((s) => [s.id, s.label, s.color])).toEqual([
      ['a', 'New A', 2],
      ['b', 'Keep B', 1],
      ['c', 'Added C', 1]
    ])
    expect(merged.arrows).toEqual([
      { id: 'e1', from: 'a', to: 'b', label: 'updated' },
      { id: 'e2', from: 'b', to: 'c', label: 'new' }
    ])
  })

  it('offsets auto-placed new shapes to current maxX + WB_LAYOUT_GAP aligned to current minY', () => {
    const cur: Board = {
      v: 1,
      shapes: [
        shape('u1', { x: 40, y: 200, w: 160, h: 70, label: 'Left' }),
        shape('u2', { x: 300, y: 80, w: 200, h: 100, label: 'TopRight' })
      ],
      arrows: [],
      by: 'user',
      updatedAt: 10
    }
    const raw = {
      shapes: [
        { id: 'n1', kind: 'box', label: 'New 1' },
        { id: 'n2', kind: 'box', label: 'New 2' },
        { id: 'pinned', kind: 'note', x: 10, y: 20, label: 'Explicit' }
      ],
      arrows: [{ id: 'e1', from: 'n1', to: 'n2' }]
    }
    const inc = parseBoard(raw, 'agent')!
    const merged = mergeBoards(cur, inc, 'architect', 50, raw)
    const byId = new Map(merged.shapes.map((s) => [s.id, s]))
    // cur bounding box: maxX = 300 + 200 = 500, minY = 80 -> origin = (580, 80)
    expect(WB_LAYOUT_GAP).toBe(80)
    expect(byId.get('n1')).toMatchObject({ x: 580, y: 80 })
    expect(byId.get('n2')).toMatchObject({ x: 820, y: 80 })
    // Explicit coordinates on a new shape are preserved verbatim.
    expect(byId.get('pinned')).toMatchObject({ x: 10, y: 20 })
  })

  it('preserves existing position and size for reused ids when omitted in raw JSON', () => {
    const cur: Board = {
      v: 1,
      shapes: [
        shape('s1', { x: 120, y: 90, w: 220, h: 110, label: 'Old 1', color: 1 }),
        shape('s2', { x: 400, y: 90, w: 180, h: 80, label: 'Old 2', color: 2 }),
        shape('s4', { x: 120, y: 240, w: 150, h: 60, label: 'Old 4', color: 1 }),
        shape('s5', { x: 320, y: 240, w: 150, h: 60, label: 'Old 5', color: 1 })
      ],
      arrows: [],
      by: 'user',
      updatedAt: 10
    }
    const raw = {
      shapes: [
        { id: 's1', kind: 'box', label: 'Renamed 1', color: 4 },
        { id: 's2', kind: 'box', x: 50, y: 60, width: 260, height: 120, label: 'Moved & Resized' },
        { id: 's4', kind: 'box', w: 280, h: 100, label: 'Resized only' },
        { id: 's5', kind: 'box', x: 360, y: 280, label: 'Moved only' },
        { id: 's3', kind: 'ellipse', label: 'Added' }
      ],
      arrows: [{ id: 'e1', from: 's1', to: 's3' }]
    }
    const inc = parseBoard(raw, 'agent')!
    const merged = mergeBoards(cur, inc, 'architect', 60, raw)
    const byId = new Map(merged.shapes.map((s) => [s.id, s]))
    // s1 omitted x/y/w/h -> keeps existing geometry, updates label/color
    expect(byId.get('s1')).toMatchObject({ x: 120, y: 90, w: 220, h: 110, label: 'Renamed 1', color: 4 })
    // s2 gave explicit x/y/w/h -> uses new geometry
    expect(byId.get('s2')).toMatchObject({ x: 50, y: 60, w: 260, h: 120, label: 'Moved & Resized' })
    // s4 omitted x/y, gave w/h -> keeps x/y, updates w/h
    expect(byId.get('s4')).toMatchObject({ x: 120, y: 240, w: 280, h: 100, label: 'Resized only' })
    // s5 gave x/y, omitted w/h -> updates x/y, keeps w/h
    expect(byId.get('s5')).toMatchObject({ x: 360, y: 280, w: 150, h: 60, label: 'Moved only' })
    // s3 is NEW without x/y -> starts right at cur maxX (400+180=580) + 80 = 660, minY = 90
    expect(byId.get('s3')).toMatchObject({ x: 660, y: 90 })
  })

  it('places auto-placed incoming shapes at 0,0 when current board is empty (matching card preview)', () => {
    const code = JSON.stringify({
      shapes: [
        { id: 'a', kind: 'box', label: 'A' },
        { id: 'b', kind: 'box', label: 'B' }
      ],
      arrows: [{ id: 'e1', from: 'a', to: 'b' }]
    })
    const block = parseBoardBlock(code)
    expect(block.ok).toBe(true)
    if (!block.ok) return
    const merged = mergeBoards(emptyBoard(), parseBoard(block.raw, 'agent')!, 'architect', 70, block.raw)
    expect(merged.shapes).toEqual(block.board.shapes)
  })
})

describe('shapesInside, boardPrompt, and miniAppPrompt', () => {
  const board: Board = {
    v: 1,
    shapes: [
      shape('scr', { kind: 'ui', x: 100, y: 100, w: 320, h: 220, label: 'Login' }),
      shape('btn', { kind: 'box', x: 120, y: 240, w: 100, h: 40, label: 'Sign in' }),
      shape('out', { kind: 'box', x: 500, y: 100, w: 140, h: 60, label: 'Auth API' }),
      shape('partial', { kind: 'box', x: 380, y: 120, w: 100, h: 40, label: 'Overlap' })
    ],
    arrows: [
      { id: 'e1', from: 'btn', to: 'out', label: 'POST /login' },
      { id: 'e2', from: 'scr', to: 'btn', label: 'click' }
    ],
    by: 'user',
    updatedAt: 1
  }

  it('finds only shapes fully inside a container', () => {
    expect(shapesInside(board, 'scr').map((s) => s.id)).toEqual(['btn'])
    expect(shapesInside(board, 'missing')).toEqual([])
  })

  it('builds a readable outline and JSON wrapped in <whiteboard>', () => {
    const prompt = boardPrompt(board, 'Review this login flow')
    expect(prompt).toContain('Review this login flow')
    expect(prompt).toContain('<whiteboard>')
    expect(prompt).toContain('</whiteboard>')
    expect(prompt).toContain('- UI screen "Login" [scr] containing: box "Sign in"')
    expect(prompt).toContain('- box "Auth API" [out]')
    expect(prompt).not.toContain('- box "Sign in" [btn]')
    expect(prompt).toContain('- "Sign in" → "Auth API" (POST /login)')
    expect(prompt).toContain('"id":"scr"')
  })

  it('uses a default ask when the note is empty and handles an empty board', () => {
    const prompt = boardPrompt(emptyBoard(), '   ')
    expect(prompt).toContain('Here is my whiteboard sketch.')
    expect(prompt).toContain('(empty board)')
  })

  it('builds a Mini-App prompt only for ui shapes, scoped to inner shapes and arrows', () => {
    expect(miniAppPrompt(board, 'out')).toBeNull()
    expect(miniAppPrompt(board, 'missing')).toBeNull()
    const prompt = miniAppPrompt(board, 'scr')
    expect(prompt).not.toBeNull()
    expect(prompt).toContain('miniapps_create')
    expect(prompt).toContain('UI screen "Login" [scr] containing: box "Sign in"')
    expect(prompt).toContain('"id":"e2"')
    expect(prompt).not.toContain('"id":"out"')
    expect(prompt).not.toContain('"id":"e1"')
  })

  it('exposes the system prompt line', () => {
    expect(WHITEBOARD_SYSTEM).toContain('```whiteboard')
  })
})
