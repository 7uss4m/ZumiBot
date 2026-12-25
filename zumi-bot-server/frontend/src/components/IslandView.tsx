import { isLocalAgent } from '@zumibot/shared/engine'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type PointerEvent,
  type ReactNode
} from 'react'
import { agentBlurb } from '@zumibot/shared/zumiBot'
import { ViewerHost } from './FileViewer'
import type { CommandPick } from '@zumibot/shared/commands'
import { displayName } from '@zumibot/shared/frontmatter'
import { NO_CHAT_LEARN } from '@zumibot/shared/learn'
import { NO_CHAT_REMEMBER } from '@zumibot/shared/remember'
import type { IslandBridge, IslandLayout, IslandRect } from '@zumibot/shared/island'
import { islandBarRect, islandPillRect, pillSize, slideLayout, type IslandBarMode, type IslandSize } from '@zumibot/shared/islandLayout'
import type { ApprovalDecision } from '@zumibot/shared/types'
import { DynamicIsland, type IslandAsk } from './DynamicIsland'
import type { AgentSummary } from '@zumibot/shared/types'
import type { DraftFiles } from '../state/draftFiles'
import { folderName } from '../state/sidebarTree'
import {
  ISLAND_BTW_NOTICE,
  ISLAND_RUN_WORKFLOW_NOTICE,
  PEEK_MS,
  islandActivity,
  islandDot,
  peekStep,
  type IslandMarks
} from '../state/island'
import { NEW_CHAT_LATER_NOTICE } from '../state/newChat'
import type { RecentRow } from '../state/islandView'
import { useDismiss } from '../useDismiss'
import { BotIcon } from './BotIcon'
import { Composer } from './Composer'
import { DropZone } from './DropZone'

export interface IslandIcon {
  agent: AgentSummary
  marks: IslandMarks
}

export interface IslandPopup {
  agent: AgentSummary
  /** The chat's title, or "New chat" for the new-chat state. */
  title: string
  /** The chat shown, for Open in ZumiBot; null in the new-chat state. */
  chatId: string | null
  recent: RecentRow[]
  /** The chat's view, or the new-chat state. */
  body: ReactNode
}

interface Props {
  bridge: IslandBridge
  /** Where the strip and the popup sit in the window; nothing is drawn before the shell's first layout. */
  layout: IslandLayout | null
  icons: IslandIcon[]
  /** The agent whose popup is open, if any. */
  openName: string | null
  onIcon: (agentName: string) => void
  popup: IslandPopup | null
  error: string | null
  onDismissError: () => void
  onNewChat: () => void
  onPickChat: (chatId: string) => void
  onClose: () => void
  /** The voice conversation's view, in the popup's place while the desk shortcut's talk runs; null otherwise. */
  voice?: ReactNode
  onCloseVoice?: () => void
  /** Optional Live Voice orb pinned to the top of the Dynamic Island strip. */
  liveVoiceOrb?: { phase: string; running: boolean; open: boolean; onClick: () => void }
  /** The island hid to its dot bar (or its peek), or came back (null): the shell then lets clicks through the rest. */
  onBarMode?: (mode: IslandBarMode | IslandSize | null) => void
  /** The waiting card of the first agent that needs the user, for the Dynamic Island's inline Allow / Deny. */
  ask?: IslandAsk | null
  onAnswer?: (ask: IslandAsk, decision: ApprovalDecision) => void
  /** The icon count the page gives the shell's setShape (agents plus the Live Voice slot), so the bar's hit area and drawing match. */
  shapeIcons?: number
}

const HOVER_LEAVE_MS = 600 // the strip stays out this long after the pointer leaves it
const HOVER_ENTER_MS = 2500 // a reveal the pointer never followed into the strip hides again

const DOT_LABEL = { waiting: 'needs you', failed: 'a turn failed', unread: 'new reply', working: 'working', idle: '' } as const

const place = (r: IslandRect): CSSProperties => ({ left: r.x, top: r.y, width: r.width, height: r.height })

const marksLabel = (m: IslandMarks): string =>
  [m.working && 'working', m.waiting > 0 && `${m.waiting} waiting for you`, m.unread && 'new reply'].filter(Boolean).join(', ')

/** The live marks: the spinning ring is drawn by the icon's own CSS, the count and the dot here. */
function MarkBadges({ marks }: { marks: IslandMarks }) {
  return (
    <>
      {marks.waiting > 0 && (
        <span className="island-badge" aria-hidden="true">
          {marks.waiting > 9 ? '9+' : marks.waiting}
        </span>
      )}
      {marks.waiting === 0 && marks.unread && <span className="island-dot" aria-hidden="true" />}
    </>
  )
}

/** The strip and the popup of the dynamic island, drawn at the rects the shell sends for its window. */
export function IslandView({
  bridge,
  layout,
  icons,
  openName,
  onIcon,
  popup,
  error,
  onDismissError,
  onNewChat,
  onPickChat,
  onClose,
  voice = null,
  onCloseVoice,
  liveVoiceOrb,
  onBarMode,
  shapeIcons,
  ask,
  onAnswer
}: Props) {
  const [menu, setMenu] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const closeMenu = useCallback(() => setMenu(false), [])
  useDismiss(menu, closeMenu, menuRef)
  // Another agent's popup, or none, starts with the menu shut.
  useEffect(() => setMenu(false), [openName])

  // Esc leaves the popup unless something took it first: the composer's menus (they stop it), this menu, a dialog, or the
  // reply the box cancels with it. ProseMirror marks every Esc in the box as handled, so there a handled key still counts
  // as free. What takes the key is looked for before any handler runs, since each removes what it closes.
  const voiceOpen = voice !== null
  const popupOpen = popup !== null || voiceOpen
  const closePopup = voiceOpen ? onCloseVoice : onClose
  useEffect(() => {
    if (!popupOpen) return
    const taken = new WeakSet<Event>()
    const before = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && document.querySelector('.menu, .modal-backdrop, [role="dialog"], .reply-strip')) taken.add(e)
    }
    const after = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || taken.has(e)) return
      const inBox = e.target instanceof Element && e.target.closest('.composer-input') !== null
      if (e.defaultPrevented && !inBox) return
      closePopup?.()
    }
    window.addEventListener('keydown', before, true)
    window.addEventListener('keydown', after)
    return () => {
      window.removeEventListener('keydown', before, true)
      window.removeEventListener('keydown', after)
    }
  }, [popupOpen, closePopup])

  // The strip's own background drags the island along the edge; an icon is a button and never starts one. With a track
  // (a shell whose window never moves) the page slides the strip and popup itself and tells the shell where it ended; an
  // older shell gets every move and moves its window.
  const dragging = useRef<{ pointerId: number; coord: number; from: number; isTop: boolean } | null>(null)
  const slidPos = useRef<number | null>(null) // read at the end, which may come before the last slide has rendered
  const [slid, setSlid] = useState<IslandLayout | null>(null)
  // The shell's layout after the drag lands on the same pixels (slideLayout), so the page's own goes once it arrives.
  useEffect(() => {
    if (!dragging.current) setSlid(null)
  }, [layout])
  const dragEnd = (e: PointerEvent<HTMLElement>): void => {
    const d = dragging.current
    if (d?.pointerId !== e.pointerId) return
    dragging.current = null
    bridge.drag('end', d.isTop ? e.screenX : e.screenY, slidPos.current ?? undefined)
  }

  // Hidden over a maximized app: the strip waits as a bar of status dots until the pointer comes to it. The bar peeks (grows
  // with the agent's icon) for a few seconds when an agent starts waiting for the user.
  const [hover, setHover] = useState(false)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clearHoverTimer = (): void => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
    hoverTimer.current = null
  }
  const stripEl = useRef<HTMLDivElement>(null)
  const inside = useRef(false) // the pointer is over the strip (it entered or moved there since the reveal)
  const hideAfter = (ms: number): void => {
    clearHoverTimer()
    // The strip slides in under a still pointer without an enter event, so :hover is asked too before hiding.
    hoverTimer.current = setTimeout(() => {
      if (inside.current || stripEl.current?.matches(':hover')) return
      setHover(false)
    }, ms)
  }
  useEffect(() => clearHoverTimer, [])
  const [peek, setPeek] = useState<string | null>(null)
  const waitingBefore = useRef<Record<string, number> | null>(null)
  const coveredNow = layout?.covered === true && layout.dock === 'top'
  // The timer lives in a ref: App rebuilds `icons` every render, so an effect cleanup would cancel it and the peek would stay.
  const peekTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clearPeekTimer = (): void => {
    if (peekTimer.current) clearTimeout(peekTimer.current)
    peekTimer.current = null
  }
  useEffect(() => clearPeekTimer, [])
  const waitingKey = icons.map((i) => `${i.agent.name}:${i.marks.waiting}`).join('|')
  const peekNow = useRef(peek)
  peekNow.current = peek
  useEffect(() => {
    const next = Object.fromEntries(icons.map((i) => [i.agent.name, i.marks.waiting]))
    const step = peekStep(waitingBefore.current, next, peekNow.current, coveredNow)
    waitingBefore.current = next
    if (step.kind === 'keep') return
    clearPeekTimer()
    if (step.kind === 'end') return setPeek(null)
    setPeek(step.agent)
    peekTimer.current = setTimeout(() => {
      peekTimer.current = null
      setPeek(null)
    }, PEEK_MS)
    // Only a change of the waiting counts (or of being hidden) counts; `icons` is a new array every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingKey, coveredNow])
  const collapsed = coveredNow && !popupOpen && !liveVoiceOrb?.open && !hover && icons.length > 0
  const barMode: IslandBarMode | null = collapsed ? (peek !== null ? 'peek' : 'bar') : null
  // The top dock is a Dynamic Island: a pill sized for what it shows. Hover, an open popup or a drag shows every agent.
  const dynamic = layout?.dock === 'top' && !!layout.track
  const listening = !!liveVoiceOrb?.running && ['listening', 'thinking', 'speaking'].includes(liveVoiceOrb.phase)
  const activity = islandActivity({
    agents: icons.map((i) => ({ name: i.agent.name, marks: i.marks })),
    expanded: hover || popupOpen || !!liveVoiceOrb?.open || slid !== null,
    listening
  })
  const size = pillSize(activity.kind, activity.kind === 'all' ? icons.length + (liveVoiceOrb ? 1 : 0) : icons.length)
  const hint: IslandBarMode | IslandSize | null = barMode ?? (dynamic ? size : null)
  const hintKey = hint === null ? '' : typeof hint === 'string' ? hint : `${hint.width}x${hint.height}`
  // A shrink is told after the morph (0.35 s): the shell's shape clips what is drawn, so an early one cut the animation off.
  const hintRef = useRef(hint)
  hintRef.current = hint
  const sentArea = useRef(0)
  useEffect(() => {
    const h = hintRef.current
    const area = h && typeof h === 'object' ? h.width * h.height : Number.MAX_SAFE_INTEGER
    const send = (): void => {
      sentArea.current = area
      onBarMode?.(h)
    }
    if (area >= sentArea.current || !h || typeof h === 'string') return send()
    const t = setTimeout(send, 360)
    return () => clearTimeout(t)
  }, [hintKey, onBarMode])
  useEffect(() => {
    if (!coveredNow) setHover(false)
  }, [coveredNow])

  if (!layout) return null
  const shown = slid ?? layout
  const peekIcon = peek === null ? undefined : icons.find((i) => i.agent.name === peek)
  const stripHandlers: HTMLAttributes<HTMLDivElement> = {
    onPointerEnter: () => {
      inside.current = true
      clearHoverTimer()
      if (dynamic) setHover(true)
    },
    onPointerLeave: () => {
      inside.current = false
      if ((coveredNow || dynamic) && !dragging.current) hideAfter(HOVER_LEAVE_MS)
    },
    onPointerDown: (e) => {
      if (e.button !== 0 || (e.target as Element).closest('button')) return
      e.currentTarget.setPointerCapture(e.pointerId)
      const isTop = shown.dock === 'top'
      // From where it is drawn: the shell's layout for the last drag may not have arrived yet.
      dragging.current = {
        pointerId: e.pointerId,
        coord: isTop ? e.clientX : e.clientY,
        from: isTop ? shown.strip.x : shown.strip.y,
        isTop
      }
      slidPos.current = null
      bridge.drag('start', isTop ? e.screenX : e.screenY)
    },
    onPointerMove: (e) => {
      inside.current = true
      const d = dragging.current
      if (d?.pointerId !== e.pointerId) return
      if (!layout.track) {
        bridge.drag('move', d.isTop ? e.screenX : e.screenY)
        return
      }
      // The window never moves, so clientX/clientY is true; the shell is told nothing until the end.
      const delta = (d.isTop ? e.clientX : e.clientY) - d.coord
      const next = slideLayout({ ...layout, track: layout.track }, d.from + delta)
      slidPos.current = d.isTop ? next.strip.x : next.strip.y
      setSlid(next)
    },
    onPointerUp: dragEnd,
    onPointerCancel: dragEnd,
    onLostPointerCapture: dragEnd
  }
  const allButtons = (
    <>
      {liveVoiceOrb && (
        <button
          type="button"
          className={`island-voice-orb phase-${liveVoiceOrb.phase}${liveVoiceOrb.open ? ' active' : ''}`}
          data-testid="island-live-voice-orb"
          aria-pressed={liveVoiceOrb.open}
          aria-label={`Live Voice (${liveVoiceOrb.phase})`}
          title={`Live Voice — ${liveVoiceOrb.phase}`}
          data-native-title
          onClick={liveVoiceOrb.onClick}
        >
          <svg
            className="lv-wave-svg"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <line className="lv-bar lv-bar-1" x1="4" y1="10" x2="4" y2="14" />
            <line className="lv-bar lv-bar-2" x1="8" y1="7" x2="8" y2="17" />
            <line className="lv-bar lv-bar-3" x1="12" y1="4" x2="12" y2="20" />
            <line className="lv-bar lv-bar-4" x1="16" y1="7" x2="16" y2="17" />
            <line className="lv-bar lv-bar-5" x1="20" y1="10" x2="20" y2="14" />
          </svg>
        </button>
      )}
      {icons.map(({ agent, marks }) => {
        const open = agent.name === openName
        const label = marksLabel(marks)
        // A native title on purpose: the strip sits at the window's right edge, where the app's own tip was cut off.
        return (
          <button
            key={agent.name}
            type="button"
            className={['island-agent', open && 'open', marks.working && 'island-working'].filter(Boolean).join(' ')}
            data-testid="island-agent"
            data-agent-name={agent.name}
            data-working={marks.working}
            data-waiting={marks.waiting}
            data-unread={marks.unread}
            aria-pressed={open}
            aria-label={label === '' ? displayName(agent.name) : `${displayName(agent.name)}, ${label}`}
            title={displayName(agent.name)}
            data-native-title
            onClick={() => onIcon(agent.name)}
          >
            <BotIcon icon={agent.icon} color={agent.color} builtIn={agent.builtIn} working={marks.working} size={30} />
            <MarkBadges marks={marks} />
          </button>
        )
      })}
    </>
  )
  return (
    <>
      {barMode && shown.track && (
        <div
          className={`island-bar${barMode === 'peek' ? ' peek' : ''}`}
          data-testid="island-bar"
          style={place(islandBarRect({ strip: shown.strip, track: shown.track }, shapeIcons ?? icons.length, barMode))}
          onPointerEnter={() => {
            inside.current = false
            setHover(true)
            hideAfter(HOVER_ENTER_MS)
          }}
        >
          {barMode === 'peek' && peekIcon && (
            <span className="island-bar-peek">
              <BotIcon icon={peekIcon.agent.icon} color={peekIcon.agent.color} builtIn={peekIcon.agent.builtIn} working={false} size={16} />
              <span>{displayName(peekIcon.agent.name)} needs you</span>
            </span>
          )}
          {icons.map(({ agent, marks }) => {
            const dot = islandDot(marks)
            return (
              <span
                key={agent.name}
                className={`island-bar-dot dot-${dot}`}
                data-testid="island-bar-dot"
                data-dot={dot}
                title={DOT_LABEL[dot] === '' ? displayName(agent.name) : `${displayName(agent.name)}: ${DOT_LABEL[dot]}`}
                data-native-title
              />
            )
          })}
        </div>
      )}
      {dynamic ? (
        !barMode && (
          <DynamicIsland
            rect={islandPillRect({ strip: shown.strip, track: shown.track! }, size)}
            activity={activity}
            icons={icons}
            openName={openName}
            ask={ask ?? null}
            liveVoice={liveVoiceOrb}
            onIcon={onIcon}
            onAnswer={onAnswer}
            allButtons={allButtons}
            elRef={stripEl}
            handlers={stripHandlers}
          />
        )
      ) : (
        <div
          className={`island-strip${shown.dock === 'top' ? ' dock-top' : ''}${barMode ? ' island-hidden' : ''}`}
          ref={stripEl}
          data-testid="island-strip"
          style={place(shown.strip)}
          {...stripHandlers}
        >
          <div className="island-pill">{allButtons}</div>
        </div>
      )}
      {voiceOpen && !popup && shown.popup && (
        <section className="island-popup island-voice" data-testid="island-voice" style={place(shown.popup)}>
          <header className="island-head">
            <div className="island-head-text">
              <b>Voice</b>
            </div>
            <button
              type="button"
              className="icon-btn island-head-btn"
              data-testid="island-voice-close"
              aria-label="Stop and close"
              onClick={onCloseVoice}
            >
              ✕
            </button>
          </header>
          <div className="island-body">{voice}</div>
        </section>
      )}
      {popup && shown.popup && (
        <section className="island-popup" data-testid="island-popup" data-agent-name={popup.agent.name} style={place(shown.popup)}>
          <header className="island-head">
            <span className="island-head-icon">
              <BotIcon icon={popup.agent.icon} color={popup.agent.color} builtIn={popup.agent.builtIn} working={false} size={22} />
            </span>
            <div className="island-head-text">
              <b>{displayName(popup.agent.name)}</b>
              <span data-testid="island-title">{popup.title}</span>
            </div>
            <button
              type="button"
              className="icon-btn island-head-btn"
              data-testid="island-menu-open"
              aria-label="Chats and actions"
              aria-haspopup="menu"
              aria-expanded={menu}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => setMenu((m) => !m)}
            >
              ⋯
            </button>
            <button type="button" className="icon-btn island-head-btn" data-testid="island-close" aria-label="Close" onClick={onClose}>
              ✕
            </button>
          </header>
          {error && (
            <div className="error-strip" role="alert">
              <span>{error}</span>
              <button type="button" className="icon-btn" aria-label="Dismiss error" onClick={onDismissError}>
                ✕
              </button>
            </div>
          )}
          <div className="island-body">{popup.body}</div>
          <ViewerHost contained />
          {menu && (
            <div ref={menuRef} className="menu island-menu" role="menu" data-testid="island-menu" onMouseDown={(e) => e.stopPropagation()}>
              <button
                type="button"
                role="menuitem"
                data-testid="island-new-chat"
                onClick={() => {
                  setMenu(false)
                  onNewChat()
                }}
              >
                ＋ New chat
              </button>
              {popup.recent.length > 0 && <div className="menu-label">Recent chats</div>}
              {popup.recent.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  role="menuitem"
                  className={r.current ? 'island-recent current' : 'island-recent'}
                  data-testid="island-recent"
                  data-chat-id={r.id}
                  aria-current={r.current || undefined}
                  onClick={() => {
                    setMenu(false)
                    onPickChat(r.id)
                  }}
                >
                  <span className="island-recent-title">{r.title}</span>
                  <span className="island-recent-marks">
                    {r.marks.working && <span className="spinner" aria-label="working" />}
                    {r.marks.waiting > 0 && (
                      <span className="island-row-badge" aria-label={`${r.marks.waiting} waiting for you`}>
                        {r.marks.waiting}
                      </span>
                    )}
                    {r.marks.waiting === 0 && r.marks.unread && <span className="island-row-dot" aria-label="new reply" />}
                  </span>
                  <span className="island-recent-ago">{r.ago}</span>
                </button>
              ))}
              <div className="menu-sep" />
              <button
                type="button"
                role="menuitem"
                data-testid="island-open-main"
                onClick={() => {
                  setMenu(false)
                  bridge.openMain({ chatId: popup.chatId, live: null })
                }}
              >
                Open in ZumiBot
              </button>
            </div>
          )}
        </section>
      )}
    </>
  )
}

interface NewChatProps {
  agent: AgentSummary
  draft: string
  /** Where the first message will run, once known. */
  folder: string | null
  cliFound: boolean
  blockedReason: string | null
  /** `@` asks these agents; none for Zumi Bot, which has no ask tool. */
  askable: AgentSummary[] | undefined
  files: DraftFiles
  onDraftChange: (text: string) => void
  onSend: (text: string, pick?: CommandPick) => void
  onAddFiles: (files: File[], origin: 'paste' | 'drop') => void
  onPickFiles: () => void
  onRemoveFile: (key: string) => void
}

/** The popup's new-chat state: the agent's introduction over a message box; the first message starts an ordinary chat. */
export function IslandNewChat({
  agent,
  draft,
  folder,
  cliFound,
  blockedReason,
  askable,
  files,
  onDraftChange,
  onSend,
  onAddFiles,
  onPickFiles,
  onRemoveFile
}: NewChatProps) {
  const commandAgents = useMemo(() => [agent], [agent])
  return (
    <DropZone className="chat" testId="island-new" onFiles={(f) => onAddFiles(f, 'drop')}>
      <div className="messages">
        <div className="chat-intro">
          <BotIcon icon={agent.icon} color={agent.error === null ? agent.color : null} builtIn={agent.builtIn} working={false} size={56} />
          <h2 className="chat-intro-name">{displayName(agent.name)}</h2>
          {agentBlurb(agent) !== '' && <p className="chat-intro-desc">{agentBlurb(agent)}</p>}
        </div>
      </div>
      <Composer
        label={`Message ${displayName(agent.name)}`}
        draft={draft}
        inFlight={false}
        cliFound={cliFound}
        blockedReason={blockedReason}
        noVoice={isLocalAgent(agent)}
        mentionMembers={askable}
        everyone={false}
        commandAgents={commandAgents}
        btw={false}
        noBtw={ISLAND_BTW_NOTICE}
        runWorkflow={false}
        noRunWorkflow={ISLAND_RUN_WORKFLOW_NOTICE}
        noLater={NEW_CHAT_LATER_NOTICE}
        noLearn={NO_CHAT_LEARN}
        noRemember={NO_CHAT_REMEMBER}
        onDraftChange={onDraftChange}
        onSend={onSend}
        files={files}
        onAddFiles={onAddFiles}
        onPickFiles={onPickFiles}
        onRemoveFile={onRemoveFile}
        onStop={() => {}}
      >
        {folder !== null && (
          <div className="island-folder" data-testid="island-folder" data-tip={folder}>
            Runs in {folderName(folder)}
          </div>
        )}
      </Composer>
    </DropZone>
  )
}
