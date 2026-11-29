import { useEffect, useMemo, useRef, useState } from 'react'
import type { TurnCost } from '@zumibot/shared/missionControl'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import {
  costText,
  runningTiles,
  stepTiles,
  totalUsd,
  waitingCount,
  type ChatLive,
  type MissionTile
} from '../state/missionControl'
import { officePlaces } from '../state/officePlaces'
import { OfficeFloor } from './OfficeFloor'

interface Props {
  chats: readonly ChatMeta[]
  views: Record<string, ChatLive | undefined>
  costs: ReadonlyMap<string, TurnCost>
  agents: readonly AgentSummary[]
  /** The pop-out window's page: it has its own window, so no Pop out button. */
  popout: boolean
  /** False in a desktop shell that cannot pop out (an older one): the button would do nothing. */
  canPopOut?: boolean
  onOpen: (chatId: string) => void
  onClose: () => void
  onPopOut: () => void
}

/** The office floor: an office per agent, a meeting room per running room chat, sprites walking between them. A click opens the chat. */
export function MissionControl({ chats, views, costs, agents, popout, canPopOut = true, onOpen, onClose, onPopOut }: Props) {
  // A clock for the elapsed times, only while the page is open.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])

  // The next tiles come from the last ones (order, lingering), so they are held in a ref that follows each commit.
  const prev = useRef<MissionTile[]>([])
  const tiles = useMemo(
    () => stepTiles(prev.current, runningTiles({ chats, views, costs, now }), chats, now, views, costs),
    [chats, views, costs, now]
  )
  useEffect(() => {
    prev.current = tiles
  }, [tiles])

  const [fullscreen, setFullscreen] = useState(() => document.fullscreenElement !== null)
  useEffect(() => {
    const onChange = (): void => setFullscreen(document.fullscreenElement !== null)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])
  // Leaving full screen is the browser's Esc; Esc closes the page only when it is not full screen, and not over a dialog.
  // Never in the pop-out: a window of its own, where Esc would close it by accident (Close is the button).
  useEffect(() => {
    if (popout) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.fullscreenElement) return
      if (document.querySelector('.modal-backdrop')) return
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, popout])
  const toggleFullscreen = (): void => {
    const done = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()
    done.catch(() => {
      /* refused (a frame or a setting): the page stays as it is */
    })
  }

  const running = tiles.filter((t) => t.state !== 'ended').length
  const waiting = waitingCount(tiles)
  const { spots, rooms } = useMemo(() => officePlaces({ agents, chats, tiles, now }), [agents, chats, tiles, now])
  return (
    <div className="mission-page" role="dialog" aria-label="Mission Control" data-testid="mission">
      <header className="mission-bar">
        <h1>Mission Control</h1>
        <span className="mission-counts" data-testid="mission-counts">
          {running} running · {waiting} waiting · {costText(totalUsd(tiles))}
        </span>
        <span className="grow" />
        {!popout && canPopOut && (
          <button type="button" className="btn" data-testid="mission-popout" onClick={onPopOut}>
            Pop out
          </button>
        )}
        <button type="button" className="btn" data-testid="mission-fullscreen" onClick={toggleFullscreen}>
          {fullscreen ? 'Exit full screen' : 'Full screen'}
        </button>
        <button type="button" className="btn" data-testid="mission-close" onClick={onClose}>
          Close
        </button>
      </header>
      {spots.length === 0 ? (
        <div className="mission-empty" data-testid="mission-empty">
          <strong>No agents yet</strong>
          <span>Agents get an office here.</span>
        </div>
      ) : (
        <OfficeFloor agents={agents} spots={spots} rooms={rooms} tiles={tiles} now={now} onOpen={onOpen} />
      )}
    </div>
  )
}
