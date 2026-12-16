import { describe, expect, it } from 'vitest'
import type { Element } from 'hast'
import { emptyBoard, WB_ARROWS_MAX, WB_SHAPES_MAX, type Board, type Shape } from '@zumibot/shared/whiteboard'
import {
  addArrow,
  addedShapes,
  addShape,
  applySelectionChanges,
  boardsEqual,
  boardToFlow,
  canMakeMiniApp,
  canRedo,
  canSendBoard,
  canUndo,
  changedAction,
  clearBoard,
  createHistory,
  deleteSelection,
  moveShapes,
  nextId,
  pickArrowHandles,
  pickedUiShapeId,
  previewGeometry,
  pushHistory,
  rebaseBoard,
  redoHistory,
  resetHistory,
  resizeShape,
  resolveWhiteboardShortcut,
  saveDecision,
  setArrowLabel,
  setShapeLabel,
  setShapesColor,
  shapesOutsideViewport,
  shouldRenderWhiteboard,
  snap,
  undoHistory,
  WB_HISTORY_MAX,
  WB_SAVE_DEBOUNCE_MS,
  whiteboardSourceFromNode,
  type WhiteboardScopeValue
} from '../../src/state/whiteboard'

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

const board = (shapes: Shape[], arrows: Board['arrows'] = []): Board => ({
  v: 1,
  shapes,
  arrows,
  by: 'user',
  updatedAt: 0
})

describe('boardToFlow and grid snapping', () => {
  it('snaps coordinates to a 10 px grid', () => {
    expect(snap(14)).toBe(10)
    expect(snap(15)).toBe(20)
    expect(snap(-14)).toBe(-10)
  })

  it('converts shapes and arrows and places ui frames under other shapes', () => {
    const b = board(
      [
        shape('big-ui', { kind: 'ui', x: 0, y: 0, w: 400, h: 300 }),
        shape('small-ui', { kind: 'ui', x: 20, y: 20, w: 200, h: 120 }),
        shape('btn', { kind: 'box', x: 40, y: 40, w: 100, h: 40 })
      ],
      [{ id: 'a1', from: 'btn', to: 'small-ui', label: 'opens' }]
    )
    const { nodes, edges } = boardToFlow(b)
    const byId = new Map(nodes.map((n) => [n.id, n]))
    expect(byId.get('big-ui')!.zIndex).toBeLessThan(byId.get('small-ui')!.zIndex)
    expect(byId.get('small-ui')!.zIndex).toBeLessThan(0)
    expect(byId.get('btn')!.zIndex).toBeGreaterThan(0)
    expect(edges).toEqual([
      {
        id: 'a1',
        type: 'wbArrow',
        source: 'btn',
        target: 'small-ui',
        sourceHandle: 'r',
        targetHandle: 'l',
        data: { arrow: b.arrows[0]! }
      }
    ])
  })

  it('picks facing handles from relative shape positions', () => {
    // Target to the right -> right to left
    expect(pickArrowHandles({ x: 0, y: 40, w: 150, h: 64 }, { x: 230, y: 40, w: 150, h: 64 })).toEqual({
      sourceHandle: 'r',
      targetHandle: 'l'
    })
    // Target to the left -> left to right
    expect(pickArrowHandles({ x: 230, y: 40, w: 150, h: 64 }, { x: 0, y: 40, w: 150, h: 64 })).toEqual({
      sourceHandle: 'l',
      targetHandle: 'r'
    })
    // Target below -> bottom to top
    expect(pickArrowHandles({ x: 230, y: 40, w: 150, h: 64 }, { x: 230, y: 170, w: 150, h: 90 })).toEqual({
      sourceHandle: 'b',
      targetHandle: 't'
    })
    // Target above -> top to bottom
    expect(pickArrowHandles({ x: 230, y: 170, w: 150, h: 90 }, { x: 230, y: 40, w: 150, h: 64 })).toEqual({
      sourceHandle: 't',
      targetHandle: 'b'
    })
    // Diagonal: mostly right -> r -> l; mostly below -> b -> t
    expect(pickArrowHandles({ x: 0, y: 0, w: 100, h: 60 }, { x: 240, y: 120, w: 100, h: 60 })).toEqual({
      sourceHandle: 'r',
      targetHandle: 'l'
    })
    expect(pickArrowHandles({ x: 0, y: 0, w: 100, h: 60 }, { x: 80, y: 200, w: 100, h: 60 })).toEqual({
      sourceHandle: 'b',
      targetHandle: 't'
    })
    // Wide boxes stacked vertically with horizontal offset -> still b -> t because they overlap horizontally
    expect(pickArrowHandles({ x: 0, y: 0, w: 300, h: 60 }, { x: 120, y: 100, w: 300, h: 60 })).toEqual({
      sourceHandle: 'b',
      targetHandle: 't'
    })
    // Coincident centres -> deterministic fallback
    expect(pickArrowHandles({ x: 100, y: 100, w: 100, h: 60 }, { x: 100, y: 100, w: 100, h: 60 })).toEqual({
      sourceHandle: 'r',
      targetHandle: 'l'
    })
  })

  it('detects newly added shapes and whether any fall outside the viewport', () => {
    const prev = board([shape('a', { x: 0, y: 0, w: 100, h: 60 })])
    const next = board([shape('a', { x: 0, y: 0, w: 100, h: 60 }), shape('b', { x: 700, y: 0, w: 160, h: 70 })])
    expect(addedShapes(prev, next).map((s) => s.id)).toEqual(['b'])
    expect(addedShapes(next, next)).toEqual([])

    const vp = { x: 0, y: 0, zoom: 1 }
    const size = { width: 600, height: 400 }
    expect(shapesOutsideViewport([shape('in', { x: 50, y: 50, w: 100, h: 60 })], vp, size)).toBe(false)
    expect(shapesOutsideViewport([shape('right', { x: 700, y: 50, w: 160, h: 70 })], vp, size)).toBe(true)
    expect(shapesOutsideViewport([shape('clip', { x: 520, y: 50, w: 100, h: 60 })], vp, size)).toBe(true)
    expect(shapesOutsideViewport([shape('left', { x: -20, y: 50, w: 100, h: 60 })], vp, size)).toBe(true)
    // Zoomed out to 0.5 shows flow x in [0, 1200] -> shape at x=700..860 is inside
    expect(shapesOutsideViewport([shape('right', { x: 700, y: 50, w: 160, h: 70 })], { x: 0, y: 0, zoom: 0.5 }, size)).toBe(false)
    expect(shapesOutsideViewport([], vp, size)).toBe(false)
  })

  it('applies React Flow selection changes without dropping or duplicating ids', () => {
    const base = ['a']
    expect(applySelectionChanges(base, [])).toBe(base)
    expect(applySelectionChanges(base, [{ id: 'a', selected: true }])).toBe(base)
    expect(
      applySelectionChanges(base, [
        { id: 'a', selected: false },
        { id: 'scr', selected: true }
      ])
    ).toEqual(['scr'])
    expect(applySelectionChanges(['scr'], [{ id: 'b', selected: true }])).toEqual(['scr', 'b'])
    expect(applySelectionChanges(['scr', 'b'], [{ id: 'scr', selected: false }])).toEqual(['b'])
  })
})

describe('adding, editing, and deleting shapes and arrows', () => {
  it('adds a shape centred at the view centre with a unique id', () => {
    const first = addShape(emptyBoard(), 'box', { x: 200, y: 100 }, 3)!
    expect(first.shape).toEqual({ id: 's1', kind: 'box', x: 120, y: 70, w: 160, h: 70, label: '', color: 3 })
    const second = addShape(first.board, 'ui', { x: 200, y: 100 }, 1)!
    expect(second.shape.id).toBe('s2')
    expect(second.shape.kind).toBe('ui')
  })

  it('skips colliding ids across both shapes and arrows', () => {
    const b = board([shape('s1'), shape('s2')], [{ id: 's3', from: 's1', to: 's2', label: '' }])
    expect(nextId(b, 's')).toBe('s4')
  })

  it('refuses adding past WB_SHAPES_MAX or WB_ARROWS_MAX', () => {
    const fullShapes = board(Array.from({ length: WB_SHAPES_MAX }, (_, i) => shape(`s${i}`)))
    expect(addShape(fullShapes, 'box', { x: 0, y: 0 })).toBeNull()

    const fullArrows = board(
      [shape('s1'), shape('s2')],
      Array.from({ length: WB_ARROWS_MAX }, (_, i) => ({ id: `a${i}`, from: 's1', to: 's2', label: '' }))
    )
    expect(addArrow(fullArrows, 's1', 's2')).toBeNull()
  })

  it('moves, resizes, labels, and recolours shapes', () => {
    let b = board([shape('s1', { x: 0, y: 0, w: 160, h: 70 })])
    b = moveShapes(b, [{ id: 's1', x: 23, y: 47 }])
    expect(b.shapes[0]).toMatchObject({ x: 20, y: 50 })

    b = resizeShape(b, 's1', { x: 18, y: 42, w: 204, h: 126 })
    expect(b.shapes[0]).toMatchObject({ x: 20, y: 40, w: 200, h: 130 })

    b = setShapeLabel(b, 's1', 'Gateway')
    expect(b.shapes[0]!.label).toBe('Gateway')

    b = setShapesColor(b, new Set(['s1']), 5)
    expect(b.shapes[0]!.color).toBe(5)
  })

  it('adds arrows, edits labels, and removes connected arrows when a shape is deleted', () => {
    const b0 = board([shape('s1'), shape('s2'), shape('s3')])
    expect(addArrow(b0, 's1', 's1')).toBeNull()
    expect(addArrow(b0, 's1', 'missing')).toBeNull()

    const r1 = addArrow(b0, 's1', 's2', 'req')!
    const r2 = addArrow(r1.board, 's2', 's3', 'next')!
    const labeled = setArrowLabel(r2.board, r1.arrow.id, 'HTTPS')
    expect(labeled.arrows[0]!.label).toBe('HTTPS')

    const afterDelete = deleteSelection(labeled, new Set(['s1']), new Set())
    expect(afterDelete.shapes.map((s) => s.id)).toEqual(['s2', 's3'])
    expect(afterDelete.arrows.map((a) => a.id)).toEqual([r2.arrow.id])

    const afterArrowDelete = deleteSelection(afterDelete, new Set(), new Set([r2.arrow.id]))
    expect(afterArrowDelete.arrows).toEqual([])
    expect(clearBoard().shapes).toEqual([])
  })
})

describe('undo/redo history', () => {
  it('supports undo, redo, clearing future on push, and caps at WB_HISTORY_MAX', () => {
    const b0 = emptyBoard()
    const b1 = addShape(b0, 'box', { x: 0, y: 0 })!.board
    const b2 = addShape(b1, 'ellipse', { x: 100, y: 0 })!.board

    let h = createHistory(b0)
    expect(canUndo(h)).toBe(false)
    expect(canRedo(h)).toBe(false)

    h = pushHistory(h, b1)
    h = pushHistory(h, b2)
    expect(canUndo(h)).toBe(true)
    expect(h.present.shapes).toHaveLength(2)

    h = undoHistory(h)
    expect(h.present.shapes).toHaveLength(1)
    expect(canRedo(h)).toBe(true)

    h = redoHistory(h)
    expect(h.present.shapes).toHaveLength(2)

    h = undoHistory(h)
    const b3 = addShape(h.present, 'note', { x: 50, y: 50 })!.board
    h = pushHistory(h, b3)
    expect(canRedo(h)).toBe(false)

    let capped = createHistory(b0)
    for (let i = 0; i < WB_HISTORY_MAX + 25; i++) {
      capped = pushHistory(capped, board([shape(`s${i}`)]))
    }
    expect(capped.past.length).toBe(WB_HISTORY_MAX)

    const reset = resetHistory(b0)
    expect(reset.past).toEqual([])
    expect(reset.future).toEqual([])
  })
})

describe('save debounce, external reload, Send and Make Mini-App gating', () => {
  it('schedules debounced save only for local edits after load', () => {
    expect(saveDecision(true, true)).toEqual({ schedule: true, delayMs: WB_SAVE_DEBOUNCE_MS })
    expect(saveDecision(false, true).schedule).toBe(false)
    expect(saveDecision(true, false).schedule).toBe(false)
  })

  it('decides how to handle whiteboard:changed without dropping remote edits or looping on own echoes', () => {
    expect(changedAction({ saving: false, syncing: false, ownEchoes: 0 })).toEqual({ kind: 'sync-now', ownEchoes: 0 })
    expect(changedAction({ saving: true, syncing: false, ownEchoes: 0 })).toEqual({ kind: 'defer-sync', ownEchoes: 0 })
    expect(changedAction({ saving: false, syncing: true, ownEchoes: 0 })).toEqual({ kind: 'defer-sync', ownEchoes: 0 })
    expect(changedAction({ saving: true, syncing: false, ownEchoes: 1 })).toEqual({ kind: 'ignore-echo', ownEchoes: 0 })
    expect(changedAction({ saving: false, syncing: false, ownEchoes: 2 })).toEqual({ kind: 'ignore-echo', ownEchoes: 1 })
  })

  it('rebaseBoard keeps remote additions during a pending local edit', () => {
    const base = board([shape('s1', { label: 'Start' })])
    const local = board([shape('s1', { label: 'Start', x: 80 }), shape('s2', { label: 'Local box', x: 200 })])
    const remote = {
      ...board(
        [shape('s1', { label: 'Start' }), shape('agent1', { label: 'Agent box', x: 300 })],
        [{ id: 'a1', from: 's1', to: 'agent1', label: 'calls' }]
      ),
      by: 'architect',
      updatedAt: 500
    }
    const merged = rebaseBoard(base, local, remote)
    expect(merged.shapes.map((s) => [s.id, s.x, s.label])).toEqual([
      ['s1', 80, 'Start'],
      ['agent1', 300, 'Agent box'],
      ['s2', 200, 'Local box']
    ])
    expect(merged.arrows).toEqual([{ id: 'a1', from: 's1', to: 'agent1', label: 'calls' }])
    expect(boardsEqual(merged, remote)).toBe(false)
  })

  it('rebaseBoard lets a local edit of the same id win while keeping remote edits to untouched ids', () => {
    const base = board(
      [shape('s1', { label: 'A', color: 1 }), shape('s2', { label: 'B', color: 1 })],
      [{ id: 'e1', from: 's1', to: 's2', label: 'old' }]
    )
    const local = board(
      [shape('s1', { label: 'Local A', color: 3 }), shape('s2', { label: 'B', color: 1 })],
      [{ id: 'e1', from: 's1', to: 's2', label: 'local-edge' }]
    )
    const remote = board(
      [shape('s1', { label: 'Remote A', color: 5 }), shape('s2', { label: 'Remote B', color: 2 })],
      [{ id: 'e1', from: 's1', to: 's2', label: 'remote-edge' }]
    )
    const merged = rebaseBoard(base, local, remote)
    expect(merged.shapes).toEqual([shape('s1', { label: 'Local A', color: 3 }), shape('s2', { label: 'Remote B', color: 2 })])
    expect(merged.arrows).toEqual([{ id: 'e1', from: 's1', to: 's2', label: 'local-edge' }])
  })

  it('rebaseBoard keeps a local delete deleted even if remote kept or edited the shape', () => {
    const base = board(
      [shape('s1', { label: 'Keep' }), shape('s2', { label: 'Remove me' })],
      [{ id: 'e1', from: 's1', to: 's2', label: '' }]
    )
    const local = board([shape('s1', { label: 'Keep' })], [])
    const remote = board(
      [shape('s1', { label: 'Keep' }), shape('s2', { label: 'Agent tweaked' }), shape('s3', { label: 'Agent new' })],
      [
        { id: 'e1', from: 's1', to: 's2', label: '' },
        { id: 'e2', from: 's1', to: 's3', label: 'ok' }
      ]
    )
    const merged = rebaseBoard(base, local, remote)
    expect(merged.shapes.map((s) => s.id)).toEqual(['s1', 's3'])
    expect(merged.arrows).toEqual([{ id: 'e2', from: 's1', to: 's3', label: 'ok' }])
  })

  it('rebaseBoard applies a remote delete of an untouched shape but keeps a locally edited one', () => {
    const base = board([shape('untouched', { label: 'Old' }), shape('edited', { label: 'Before' })])
    const local = board([shape('untouched', { label: 'Old' }), shape('edited', { label: 'After' })])
    const remote = board([])
    const merged = rebaseBoard(base, local, remote)
    expect(merged.shapes).toEqual([shape('edited', { label: 'After' })])

    // When local made no edits at all, remote delete of untouched shape yields remote cleanly.
    const clean = rebaseBoard(base, base, remote)
    expect(clean.shapes).toEqual([])
    expect(boardsEqual(clean, remote)).toBe(true)
  })

  it('scopes keyboard shortcuts to the whiteboard panel and ignores typing targets', () => {
    const key = (k: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) => ({
      key: k,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      ...mods
    })
    // Outside the panel: never acts, even with a selection.
    expect(resolveWhiteboardShortcut(key('Delete'), { inPanel: false, typingTarget: false, hasSelection: true })).toBeNull()
    expect(resolveWhiteboardShortcut(key('Backspace'), { inPanel: false, typingTarget: false, hasSelection: true })).toBeNull()
    expect(resolveWhiteboardShortcut(key('z', { ctrlKey: true }), { inPanel: false, typingTarget: false, hasSelection: true })).toBeNull()
    expect(resolveWhiteboardShortcut(key('y', { ctrlKey: true }), { inPanel: false, typingTarget: false, hasSelection: true })).toBeNull()

    // Typing target inside the panel (note input or inline label editor): never acts.
    expect(resolveWhiteboardShortcut(key('Backspace'), { inPanel: true, typingTarget: true, hasSelection: true })).toBeNull()
    expect(resolveWhiteboardShortcut(key('z', { metaKey: true }), { inPanel: true, typingTarget: true, hasSelection: true })).toBeNull()

    // Inside the panel, non-typing target: acts on Delete/Backspace (only with selection) and Undo/Redo.
    expect(resolveWhiteboardShortcut(key('Delete'), { inPanel: true, typingTarget: false, hasSelection: false })).toBeNull()
    expect(resolveWhiteboardShortcut(key('Delete'), { inPanel: true, typingTarget: false, hasSelection: true })).toBe('delete')
    expect(resolveWhiteboardShortcut(key('Backspace'), { inPanel: true, typingTarget: false, hasSelection: true })).toBe('delete')
    expect(resolveWhiteboardShortcut(key('z', { ctrlKey: true }), { inPanel: true, typingTarget: false, hasSelection: false })).toBe('undo')
    expect(
      resolveWhiteboardShortcut(key('Z', { metaKey: true, shiftKey: true }), { inPanel: true, typingTarget: false, hasSelection: false })
    ).toBe('redo')
    expect(resolveWhiteboardShortcut(key('y', { ctrlKey: true }), { inPanel: true, typingTarget: false, hasSelection: false })).toBe('redo')
    expect(
      resolveWhiteboardShortcut(key('z', { ctrlKey: true, altKey: true }), { inPanel: true, typingTarget: false, hasSelection: false })
    ).toBeNull()
  })

  it('gates Send and Make Mini-App correctly', () => {
    const b = board([shape('u1', { kind: 'ui' }), shape('u2', { kind: 'ui' }), shape('b1', { kind: 'box' })])
    expect(canSendBoard(emptyBoard(), false, true)).toBe(false)
    expect(canSendBoard(b, true, true)).toBe(false)
    expect(canSendBoard(b, false, false)).toBe(false)
    expect(canSendBoard(b, false, true)).toBe(true)

    expect(pickedUiShapeId(b, ['u1'])).toBe('u1')
    expect(pickedUiShapeId(b, ['u1', 'u2'])).toBeNull()
    expect(pickedUiShapeId(b, ['b1'])).toBeNull()
    expect(pickedUiShapeId(b, [])).toBeNull()

    expect(canMakeMiniApp(b, ['u1'], false, true)).toBe(true)
    expect(canMakeMiniApp(b, ['u1'], true, true)).toBe(false)
    expect(canMakeMiniApp(b, ['u1'], false, false)).toBe(false)
    expect(canMakeMiniApp(b, ['b1'], false, true)).toBe(false)
  })
})

describe('Markdown fence extraction, gating, and preview geometry', () => {
  const preNode = (lang: string, text: string): Element => ({
    type: 'element',
    tagName: 'pre',
    properties: {},
    children: [
      {
        type: 'element',
        tagName: 'code',
        properties: { className: [`language-${lang}`] },
        children: [{ type: 'text', value: text }]
      }
    ]
  })

  it('extracts whiteboard fences only', () => {
    expect(whiteboardSourceFromNode(preNode('whiteboard', '{"shapes":[]}\n'))).toBe('{"shapes":[]}')
    expect(whiteboardSourceFromNode(preNode('json', '{"shapes":[]}\n'))).toBeNull()
    expect(whiteboardSourceFromNode(undefined)).toBeNull()
  })

  it('gates whiteboard cards on finished, non-foreign, non-read-only replies', () => {
    const scope: WhiteboardScopeValue = { chatId: 'c1', agent: 'architect', streaming: false, readOnly: false, onOpen: () => {} }
    expect(shouldRenderWhiteboard(scope, false)).toBe(true)
    expect(shouldRenderWhiteboard(scope, true)).toBe(false)
    expect(shouldRenderWhiteboard({ ...scope, streaming: true }, false)).toBe(false)
    expect(shouldRenderWhiteboard({ ...scope, readOnly: true }, false)).toBe(false)
    expect(shouldRenderWhiteboard(null, false)).toBe(false)
  })

  it('computes preview viewBox and arrow coordinates', () => {
    const b = board(
      [shape('a', { x: 100, y: 50, w: 100, h: 60 }), shape('b', { x: 300, y: 150, w: 100, h: 60 })],
      [{ id: 'e1', from: 'a', to: 'b', label: 'go' }]
    )
    const g = previewGeometry(b, 20)
    expect(g.viewBox).toBe('80 30 340 200')
    expect(g.arrows).toEqual([{ id: 'e1', x1: 150, y1: 80, x2: 350, y2: 180, mx: 250, my: 130, label: 'go' }])
  })
})
