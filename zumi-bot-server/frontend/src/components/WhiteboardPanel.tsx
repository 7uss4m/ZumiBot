import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { ChatMeta } from '@zumibot/shared/types'
import {
  boardPrompt,
  emptyBoard,
  miniAppPrompt,
  SHAPE_KINDS,
  type Board,
  type Shape,
  type ShapeColor,
  type ShapeKind
} from '@zumibot/shared/whiteboard'
import { api } from '../api'
import { errorMessage } from '../errors'
import {
  addArrow,
  addedShapes,
  addShape,
  boardsEqual,
  canMakeMiniApp,
  canRedo,
  canSendBoard,
  canUndo,
  changedAction,
  clearBoard,
  createHistory,
  deleteSelection,
  moveShapes,
  pickedUiShapeId,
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
  SHAPE_KIND_LABELS,
  undoHistory,
  WB_COLORS,
  type BoardHistory
} from '../state/whiteboard'
import { SideBackButton } from './SidePanelMenu'
import type { WhiteboardCanvasHandle } from './WhiteboardCanvas'

// Lazy-loaded so React Flow stays out of the main bundle until the Whiteboard opens.
const LazyWhiteboardCanvas = lazy(() => import('./WhiteboardCanvas').then((m) => ({ default: m.WhiteboardCanvas })))

interface Props {
  chat: ChatMeta
  connected: boolean
  running: boolean
  /** Sends a formatted prompt into this chat; null when sending is unavailable (archived/read-only/offline). */
  onSend: ((text: string) => void) | null
  onBack: () => void
  onClose: () => void
}

function isTypingTarget(el: EventTarget | null): boolean {
  return el instanceof Element && el.closest('input, textarea, [contenteditable="true"]') !== null
}

interface SyncState {
  chatId: string
  alive: boolean
  loaded: boolean
  base: Board
  local: Board
  pending: Board | null
  timer: ReturnType<typeof setTimeout> | null
  saving: boolean
  syncing: boolean
  syncPending: boolean
  ownEchoes: number
  echoesConsumed: number
}

function createSyncState(chatId: string): SyncState {
  const initial = emptyBoard()
  return {
    chatId,
    alive: true,
    loaded: false,
    base: initial,
    local: initial,
    pending: null,
    timer: null,
    saving: false,
    syncing: false,
    syncPending: false,
    ownEchoes: 0,
    echoesConsumed: 0
  }
}

/** Per-chat whiteboard in the right side panel: draw shapes/arrows, auto-save, send to agent, or turn a UI screen into a Mini-App. */
export function WhiteboardPanel({ chat, connected, running, onSend, onBack, onClose }: Props) {
  const [history, setHistory] = useState<BoardHistory>(() => createHistory(emptyBoard()))
  const [loaded, setLoaded] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [selectedShapes, setSelectedShapes] = useState<string[]>([])
  const [selectedArrows, setSelectedArrows] = useState<string[]>([])
  const [activeColor, setActiveColor] = useState<ShapeColor>(1)
  const [note, setNote] = useState('')
  const [confirmClear, setConfirmClear] = useState(false)
  const [autoFitCheck, setAutoFitCheck] = useState<{ seq: number; added: readonly Shape[] } | null>(null)

  const panelRef = useRef<HTMLElement | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<WhiteboardCanvasHandle | null>(null)
  const syncRef = useRef<SyncState>(createSyncState(chat.id))
  const autoFitSeqRef = useRef(0)
  const board = history.present

  const syncOps = useMemo(() => {
    const clearTimer = (s: SyncState): void => {
      if (s.timer !== null) {
        clearTimeout(s.timer)
        s.timer = null
      }
    }

    const flushSave = (s: SyncState): void => {
      const toSave = s.pending
      if (!toSave || s.saving || s.syncing) return
      clearTimer(s)
      s.pending = null
      s.saving = true
      s.ownEchoes += 1
      const consumedBefore = s.echoesConsumed
      setSaveError(null)
      api.whiteboard.save(s.chatId, toSave).then(
        (saved) => {
          if (!s.alive || syncRef.current !== s) return
          s.saving = false
          s.base = saved
          if (s.syncPending) {
            s.syncPending = false
            syncFromServer(s)
          } else if (s.pending !== null && s.timer === null) {
            flushSave(s)
          }
        },
        (err: unknown) => {
          if (!s.alive || syncRef.current !== s) return
          s.saving = false
          setSaveError(errorMessage(err))
          let missedRemote = false
          if (s.ownEchoes > 0) s.ownEchoes -= 1
          else if (s.echoesConsumed > consumedBefore) missedRemote = true
          if (s.syncPending || missedRemote) {
            s.syncPending = false
            syncFromServer(s)
          }
        }
      )
    }

    const syncFromServer = (s: SyncState): void => {
      if (s.saving || s.syncing) {
        s.syncPending = true
        return
      }
      clearTimer(s)
      s.syncing = true
      api.whiteboard.get(s.chatId).then(
        (remote) => {
          if (!s.alive || syncRef.current !== s) return
          s.syncing = false
          const prevLocal = s.local
          const merged = rebaseBoard(s.base, s.local, remote)
          s.base = remote
          if (!boardsEqual(s.local, merged)) {
            const added = addedShapes(prevLocal, merged)
            s.local = merged
            setHistory(resetHistory(merged))
            if (added.length > 0) {
              autoFitSeqRef.current += 1
              setAutoFitCheck({ seq: autoFitSeqRef.current, added })
            }
          }
          if (s.syncPending) {
            s.syncPending = false
            syncFromServer(s)
            return
          }
          if (!boardsEqual(merged, remote)) {
            s.pending = merged
            flushSave(s)
          } else {
            s.pending = null
          }
        },
        () => {
          if (!s.alive || syncRef.current !== s) return
          s.syncing = false
          if (s.syncPending) {
            s.syncPending = false
            syncFromServer(s)
          } else if (s.pending !== null && s.timer === null) {
            flushSave(s)
          }
        }
      )
    }

    const scheduleSave = (next: Board): void => {
      const s = syncRef.current
      s.local = next
      const decision = saveDecision(true, s.loaded)
      if (!decision.schedule) return
      s.pending = next
      clearTimer(s)
      s.timer = setTimeout(() => {
        s.timer = null
        if (s.alive && syncRef.current === s && !s.saving && !s.syncing && s.pending !== null) flushSave(s)
      }, decision.delayMs)
    }

    return { clearTimer, flushSave, syncFromServer, scheduleSave }
  }, [])

  // Initial load and multi-tab / agent-apply sync on `whiteboard:changed`.
  useEffect(() => {
    if (!connected) return
    const s = createSyncState(chat.id)
    syncRef.current = s
    s.syncing = true
    setLoaded(false)
    setLoadFailed(false)
    setSaveError(null)
    api.whiteboard.get(chat.id).then(
      (b) => {
        if (!s.alive || syncRef.current !== s) return
        s.syncing = false
        s.loaded = true
        s.base = b
        s.local = b
        s.pending = null
        setHistory(resetHistory(b))
        setLoaded(true)
        setLoadFailed(false)
        setSaveError(null)
        if (s.syncPending) {
          s.syncPending = false
          syncOps.syncFromServer(s)
        }
      },
      () => {
        if (!s.alive || syncRef.current !== s) return
        s.syncing = false
        setLoadFailed(true)
      }
    )
    const off = api.whiteboard.onChanged((changedChatId) => {
      if (changedChatId !== chat.id || !s.alive || syncRef.current !== s) return
      const act = changedAction({ saving: s.saving, syncing: s.syncing, ownEchoes: s.ownEchoes })
      s.ownEchoes = act.ownEchoes
      if (act.kind === 'ignore-echo') {
        s.echoesConsumed += 1
        return
      }
      if (act.kind === 'defer-sync') {
        s.syncPending = true
        return
      }
      syncOps.syncFromServer(s)
    })
    return () => {
      s.alive = false
      off()
      syncOps.clearTimer(s)
      if (s.pending !== null) {
        const toSave = s.pending
        s.pending = null
        void api.whiteboard.save(s.chatId, toSave).catch(() => undefined)
      }
    }
  }, [chat.id, connected, retry, syncOps])

  const commit = useCallback(
    (mutate: (b: Board) => Board): void => {
      setConfirmClear(false)
      setHistory((prev) => {
        const next = mutate(prev.present)
        if (next === prev.present) return prev
        syncOps.scheduleSave(next)
        return pushHistory(prev, next)
      })
    },
    [syncOps]
  )

  const handleAddShape = (kind: ShapeKind): void => {
    const centre = canvasRef.current?.viewCentre() ?? { x: 200, y: 150 }
    let createdId: string | null = null
    commit((b) => {
      const res = addShape(b, kind, centre, activeColor)
      if (!res) return b
      createdId = res.shape.id
      return res.board
    })
    if (createdId !== null) {
      setSelectedShapes([createdId])
      setSelectedArrows([])
    }
  }

  const handleColor = (c: ShapeColor): void => {
    setActiveColor(c)
    if (selectedShapes.length > 0) {
      const ids = new Set(selectedShapes)
      commit((b) => setShapesColor(b, ids, c))
    }
  }

  const handleDelete = useCallback((): void => {
    if (selectedShapes.length === 0 && selectedArrows.length === 0) return
    const sIds = new Set(selectedShapes)
    const aIds = new Set(selectedArrows)
    commit((b) => deleteSelection(b, sIds, aIds))
    setSelectedShapes([])
    setSelectedArrows([])
  }, [commit, selectedArrows, selectedShapes])

  const handleUndo = useCallback((): void => {
    setConfirmClear(false)
    setHistory((prev) => {
      if (!canUndo(prev)) return prev
      const next = undoHistory(prev)
      syncOps.scheduleSave(next.present)
      return next
    })
  }, [syncOps])

  const handleRedo = useCallback((): void => {
    setConfirmClear(false)
    setHistory((prev) => {
      if (!canRedo(prev)) return prev
      const next = redoHistory(prev)
      syncOps.scheduleSave(next.present)
      return next
    })
  }, [syncOps])

  const handleClear = (): void => {
    if (!confirmClear) {
      setConfirmClear(true)
      return
    }
    setConfirmClear(false)
    commit(() => clearBoard())
    setSelectedShapes([])
    setSelectedArrows([])
  }

  // Keyboard shortcuts scoped to the whiteboard panel: Delete/Backspace removes selection, Ctrl/Cmd+Z undoes, Ctrl/Cmd+Shift+Z or Ctrl+Y redoes.
  const handlePanelKeyDown = (e: ReactKeyboardEvent<HTMLElement>): void => {
    const panel = panelRef.current
    const inPanel =
      panel !== null &&
      ((e.target instanceof Node && panel.contains(e.target)) ||
        (document.activeElement !== null && panel.contains(document.activeElement)))
    const action = resolveWhiteboardShortcut(e, {
      inPanel,
      typingTarget: isTypingTarget(e.target) || isTypingTarget(document.activeElement),
      hasSelection: selectedShapes.length > 0 || selectedArrows.length > 0
    })
    if (action === 'delete') {
      e.preventDefault()
      handleDelete()
      stageRef.current?.focus({ preventScroll: true })
    } else if (action === 'undo') {
      e.preventDefault()
      handleUndo()
    } else if (action === 'redo') {
      e.preventDefault()
      handleRedo()
    }
  }

  const canSend = onSend !== null
  const sendEnabled = canSendBoard(board, running, canSend)
  const uiShapeId = pickedUiShapeId(board, selectedShapes)
  const miniAppEnabled = canMakeMiniApp(board, selectedShapes, running, canSend)

  const handleSend = (): void => {
    if (!sendEnabled || !onSend) return
    onSend(boardPrompt(board, note))
    setNote('')
  }

  const handleMakeMiniApp = (): void => {
    if (!miniAppEnabled || !onSend || !uiShapeId) return
    const prompt = miniAppPrompt(board, uiShapeId)
    if (prompt) onSend(prompt)
  }

  return (
    <aside
      ref={panelRef}
      className="files-panel side-panel wb-panel"
      data-testid="whiteboard-panel"
      aria-label="Whiteboard"
      onKeyDown={handlePanelKeyDown}
    >
      <header className="files-head">
        <span className="side-head-title">
          <SideBackButton onBack={onBack} />
          <span className="files-title">Whiteboard</span>
        </span>
        <button type="button" className="icon-btn" data-testid="whiteboard-close" aria-label="Close whiteboard" onClick={onClose}>
          ✕
        </button>
      </header>

      <div className="wb-toolbar" role="toolbar" aria-label="Whiteboard tools">
        <button
          type="button"
          className="wb-tool"
          data-testid="wb-tool-select"
          data-tip="Select"
          onClick={() => {
            setSelectedShapes([])
            setSelectedArrows([])
          }}
        >
          Select
        </button>
        <span className="wb-sep" aria-hidden="true" />
        {SHAPE_KINDS.map((kind) => (
          <button key={kind} type="button" className="wb-tool" data-testid={`wb-add-${kind}`} onClick={() => handleAddShape(kind)}>
            {SHAPE_KIND_LABELS[kind]}
          </button>
        ))}
        <span className="wb-sep" aria-hidden="true" />
        <span className="wb-swatches" role="group" aria-label="Shape colour">
          {WB_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              className={`wb-swatch wb-c-${c}${activeColor === c ? ' on' : ''}`}
              data-testid={`wb-color-${c}`}
              aria-label={`Colour ${c}`}
              aria-pressed={activeColor === c}
              onClick={() => handleColor(c)}
            />
          ))}
        </span>
        <span className="wb-sep" aria-hidden="true" />
        <button
          type="button"
          className="wb-tool danger-outline"
          data-testid="wb-delete"
          disabled={selectedShapes.length === 0 && selectedArrows.length === 0}
          onClick={handleDelete}
        >
          Delete
        </button>
        <button type="button" className="wb-tool" data-testid="wb-undo" disabled={!canUndo(history)} onClick={handleUndo}>
          Undo
        </button>
        <button type="button" className="wb-tool" data-testid="wb-redo" disabled={!canRedo(history)} onClick={handleRedo}>
          Redo
        </button>
        <button type="button" className="wb-tool" data-testid="wb-fit" onClick={() => canvasRef.current?.fit()}>
          Fit
        </button>
        {confirmClear ? (
          <span className="wb-confirm">
            <button type="button" className="wb-tool danger" data-testid="wb-clear-confirm" onClick={handleClear}>
              Confirm clear
            </button>
            <button type="button" className="wb-tool" data-testid="wb-clear-cancel" onClick={() => setConfirmClear(false)}>
              Cancel
            </button>
          </span>
        ) : (
          <button type="button" className="wb-tool" data-testid="wb-clear" disabled={board.shapes.length === 0} onClick={handleClear}>
            Clear
          </button>
        )}
        {uiShapeId !== null && (
          <button
            type="button"
            className="wb-tool accent"
            data-testid="wb-make-miniapp"
            disabled={!miniAppEnabled}
            onClick={handleMakeMiniApp}
          >
            Make Mini-App
          </button>
        )}
      </div>

      {saveError && (
        <div className="wb-banner error" role="alert" data-testid="wb-save-error">
          {saveError}
        </div>
      )}

      <div
        ref={stageRef}
        className="wb-stage"
        tabIndex={-1}
        onPointerDownCapture={(e) => {
          if (isTypingTarget(e.target)) return
          if (e.target instanceof Element && e.target.closest('button')) return
          const stage = stageRef.current
          if (stage && (!stage.contains(document.activeElement) || isTypingTarget(document.activeElement))) {
            stage.focus({ preventScroll: true })
          }
        }}
      >
        {loadFailed && !loaded ? (
          <div className="file-note" role="alert">
            Couldn&apos;t load this chat&apos;s whiteboard.{' '}
            <button type="button" className="btn small" data-testid="wb-retry" onClick={() => setRetry((n) => n + 1)}>
              Retry
            </button>
          </div>
        ) : !loaded ? (
          <div className="file-note">Loading…</div>
        ) : (
          <Suspense fallback={<div className="file-note">Loading canvas…</div>}>
            <LazyWhiteboardCanvas
              ref={canvasRef}
              board={board}
              selectedShapes={selectedShapes}
              selectedArrows={selectedArrows}
              autoFitCheck={autoFitCheck}
              onSelectionChange={(s, a) => {
                setSelectedShapes(s)
                setSelectedArrows(a)
              }}
              onMoveShapes={(moves) => commit((b) => moveShapes(b, moves))}
              onResizeShape={(id, box) => commit((b) => resizeShape(b, id, box))}
              onLabelShape={(id, label) => commit((b) => setShapeLabel(b, id, label))}
              onConnectArrow={(from, to) =>
                commit((b) => {
                  const res = addArrow(b, from, to)
                  return res ? res.board : b
                })
              }
              onLabelArrow={(id, label) => commit((b) => setArrowLabel(b, id, label))}
            />
          </Suspense>
        )}
      </div>

      <form
        className="wb-foot"
        onSubmit={(e) => {
          e.preventDefault()
          handleSend()
        }}
      >
        <input
          type="text"
          className="field wb-note-input"
          data-testid="wb-note"
          placeholder="Optional note for the agent…"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <button type="submit" className="btn primary wb-send" data-testid="wb-send" disabled={!sendEnabled}>
          Send to agent
        </button>
      </form>
    </aside>
  )
}
