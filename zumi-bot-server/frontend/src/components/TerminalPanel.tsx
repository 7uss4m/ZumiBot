import { useCallback, useEffect, useRef, useState } from 'react'
import { TERMINAL_MAX_RUNNING, type TerminalInfo } from '@zumibot/shared/terminals'
import { isArchived } from '@zumibot/shared/archive'
import type { ChatMeta } from '@zumibot/shared/types'
import { api } from '../api'
import {
  autoOpenStep,
  endedLabel,
  gateData,
  newAttachQueue,
  newOutputGate,
  reattachIds,
  tabLabel,
  type TerminalAsk
} from '../state/terminals'
import { useTerminalTabs } from '../useTerminals'
import { SideBackButton } from './SidePanelMenu'
import { TerminalView, type TerminalHub } from './TerminalView'

interface Props {
  chat: ChatMeta
  connected: boolean
  /** The user opened the Terminal view for this chat (from the side panel's list), not a chat switch under an open view. */
  requested: boolean
  /** A Run button's ask for this chat: open a Run tab, or show one. */
  ask: TerminalAsk | null
  onAskTaken: (key: number) => void
  onBack: () => void
  onClose: () => void
}

/** A tab being opened: drawn at once so its size is known, and shown as a tab once the server has the shell. */
interface Opening {
  key: string
  /** A Run tab: the block whose command it runs. */
  run?: { messageId: string; command: string }
}

let openingCount = 0

/**
 * The chat's shells as tabs, one xterm each. The panel is keyed by chat: leaving it detaches every tab (the shells keep running on
 * the server) and coming back draws each one's screen again. A first shell opens by itself when the user opened the view for a chat that has none (never for an archived one).
 */
export function TerminalPanel({ chat, connected, requested, ask, onAskTaken, onBack, onClose }: Props) {
  const [hub] = useState<TerminalHub>(() => ({ gate: newOutputGate(), queue: newAttachQueue(), views: new Map() }))
  const [opening, setOpening] = useState<Opening[]>([])
  const [openError, setOpenError] = useState<string | null>(null)
  const openingRef = useRef(0)
  // The key a tab's view was first drawn under: a tab that opened here keeps its xterm when its id becomes known.
  const keys = useRef(new Map<string, string>())
  const t = useTerminalTabs(chat.id, connected, () => openingRef.current > 0)
  const { tabs, loaded } = t

  // Live output goes to the tab it is for, unless that tab is waiting for its screen.
  useEffect(
    () =>
      api.terminals.onOutput(({ id, data }) => {
        const out = gateData(hub.gate, id, data)
        if (out !== null) hub.views.get(id)?.write(out)
      }),
    [hub]
  )
  // The server cut this client loose (too slow): it takes the current screen again.
  useEffect(() => api.terminals.onReattach(({ id }) => hub.views.get(id)?.attach()), [hub])

  // A reconnect: the server lost this socket's watches, so every drawn tab asks for its screen again over a clean gate.
  const wasConnected = useRef(connected)
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  useEffect(() => {
    const was = wasConnected.current
    wasConnected.current = connected
    if (was || !connected) return
    hub.gate = newOutputGate()
    for (const id of reattachIds(tabsRef.current, new Set(hub.views.keys()))) hub.views.get(id)?.attach()
  }, [connected, hub])

  const openTab = useCallback((): void => {
    setOpenError(null)
    openingRef.current += 1
    setOpening((o) => [...o, { key: `new-${++openingCount}` }])
  }, [])
  const settleOpen = useCallback(
    (key: string): void => {
      openingRef.current -= 1
      setOpening((o) => o.filter((x) => x.key !== key))
      t.flush()
    },
    [t]
  )

  const archived = isArchived(chat)
  const autoOpenSettled = useRef(false)
  // Before the auto-open below: a Run/focus ask settles auto-open so no blank shell opens beside or after it.
  const takenAsk = useRef<number | null>(null)
  const focusId = useRef<string | null>(null)
  useEffect(() => {
    if (ask === null || takenAsk.current === ask.key) return // a development double run takes it once
    takenAsk.current = ask.key
    autoOpenSettled.current = true
    onAskTaken(ask.key)
    if (ask.kind === 'focus') {
      focusId.current = ask.id
      t.select(ask.id)
      return
    }
    setOpenError(null)
    openingRef.current += 1
    setOpening((o) => [...o, { key: `run-${ask.key}`, run: { messageId: ask.messageId, command: ask.command } }])
  }, [ask, onAskTaken, t])
  // A tab asked for before the list loaded is shown once it is there.
  useEffect(() => {
    const id = focusId.current
    if (id !== null && tabs.tabs.some((x) => x.id === id)) {
      focusId.current = null
      if (tabs.activeId !== id) t.select(id)
    }
  }, [tabs, t])
  useEffect(() => {
    const step = autoOpenStep(autoOpenSettled.current, tabs, loaded, {
      requested,
      archived,
      opening: opening.length > 0
    })
    autoOpenSettled.current = step.settled
    if (step.open) openTab()
  }, [tabs, loaded, requested, archived, opening.length, openTab])

  const close = (info: TerminalInfo): void => {
    api.terminals.close(info.id).then(
      () => t.remove(info.id),
      () => t.remove(info.id) // already gone on the server
    )
  }

  const running = tabs.tabs.filter((x) => x.state === 'running').length
  const full = running + opening.length >= TERMINAL_MAX_RUNNING
  const shown = tabs.tabs
  const nothing = loaded && shown.length === 0 && opening.length === 0

  return (
    <aside className="files-panel side-panel terminal-panel" data-testid="terminal-panel" aria-label="Terminal">
      <header className="files-head">
        <span className="side-head-title">
          <SideBackButton onBack={onBack} />
          <span className="files-title">Terminal</span>
        </span>
        <button type="button" className="icon-btn" data-testid="terminal-close" aria-label="Close terminal" onClick={onClose}>
          ✕
        </button>
      </header>
      <div className="terminal-tabs" role="tablist" aria-label="Terminal tabs" data-testid="terminal-tabs">
        {shown.map((info) => {
          const ended = endedLabel(info)
          return (
            <span
              key={info.id}
              className={`terminal-tab${tabs.activeId === info.id ? ' on' : ''}${ended !== null ? ' ended' : ''}`}
              data-testid="terminal-tab"
              data-id={info.id}
              data-state={info.state}
            >
              <button
                type="button"
                role="tab"
                aria-selected={tabs.activeId === info.id}
                className="terminal-tab-main"
                data-tip={ended ?? info.cwd}
                data-testid="terminal-tab-select"
                onClick={() => t.select(info.id)}
              >
                <span className="terminal-tab-prompt" aria-hidden="true">
                  &gt;_
                </span>
                <span className="terminal-tab-title">{tabLabel(info)}</span>
                {ended === null && <span className="terminal-tab-live" aria-label="Running" data-testid="terminal-tab-live" />}
              </button>
              <button
                type="button"
                className="terminal-tab-close"
                data-testid="terminal-tab-close"
                aria-label={`Close ${info.title}`}
                onClick={() => close(info)}
              >
                ✕
              </button>
            </span>
          )
        })}
        <button
          type="button"
          className="terminal-add"
          data-testid="terminal-add"
          aria-label="New terminal"
          data-tip={full ? `At most ${TERMINAL_MAX_RUNNING} terminals per chat` : 'New terminal'}
          disabled={!connected || full}
          onClick={openTab}
        >
          +
        </button>
      </div>
      {(t.failed || openError !== null) && (
        <div className="file-note" role="alert" data-testid="terminal-note">
          {openError ?? "Couldn't load the terminals."}{' '}
          {t.failed && (
            <button type="button" className="btn small" data-testid="terminal-retry" onClick={t.retry}>
              Retry
            </button>
          )}
        </div>
      )}
      <div className="terminal-body">
        {nothing && (
          <div className="terminal-empty file-note" data-testid="terminal-empty">
            No shells here.{' '}
            <button type="button" className="btn small" onClick={openTab}>
              New terminal
            </button>
          </div>
        )}
        {/* One list, so a tab that just opened keeps its xterm when its key moves from "opening" to a real tab. */}
        {[
          ...shown.map((info) => (
            <TerminalView
              key={keys.current.get(info.id) ?? info.id}
              hub={hub}
              chatId={chat.id}
              info={info}
              active={tabs.activeId === info.id && opening.length === 0}
              onOpened={() => {}}
              onOpenFailed={() => {}}
              onInfo={t.refresh}
              onGone={() => t.remove(info.id)}
            />
          )),
          ...opening.map((o) => (
            <TerminalView
              key={o.key}
              hub={hub}
              chatId={chat.id}
              info={null}
              run={o.run}
              active
              onOpened={(info) => {
                keys.current.set(info.id, o.key)
                t.opened(info)
                settleOpen(o.key)
              }}
              onOpenFailed={(message) => {
                setOpenError(message)
                settleOpen(o.key)
              }}
              onInfo={t.refresh}
              onGone={() => {}}
            />
          ))
        ]}
      </div>
    </aside>
  )
}
