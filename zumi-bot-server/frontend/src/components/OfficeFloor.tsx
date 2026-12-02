import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { displayName } from '@zumibot/shared/frontmatter'
import type { AgentSummary } from '@zumibot/shared/types'
import { agentInk } from '../state/bot'
import { costText, endLabel, type MissionTile } from '../state/missionControl'
import type { OfficeRect, RoomRect } from '../state/officeLayout'
import type { AgentSpot, OfficeRoom } from '../state/officePlaces'
import { advanceWalker, openDoors, stepDuration, syncWalkers, type Walker } from '../state/officeSprites'
import {
  FLOOR_PAD_BOTTOM,
  FLOOR_PAD_TOP,
  FLOOR_PAD_X,
  fitFloor,
  officeSignature,
  officeCopy,
  officeWaiting,
  oneLine,
  roomUsd,
  spotGoals,
  spotSlots,
  waitLabel
} from '../state/officeView'
import { chatTitle } from '../state/sidebarTree'
import { BotIcon } from './BotIcon'

// A sprite's size by where it stands: the full icon at a desk and in a meeting room (it has the space), a touch smaller visiting. Agents stay the biggest thing.
const SCALE = { office: 1, visit: 0.9, meeting: 1, walking: 0.95 } as const
const ICON = 62
// Timers that were frozen this long (a sleeping laptop, a background tab) leave the floor in a new state: sprites jump there.
const QUIET_GAP_MS = 5000

const timeOf = (ms: number): string => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const reduced = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches

interface Props {
  agents: readonly AgentSummary[]
  spots: readonly AgentSpot[]
  rooms: readonly OfficeRoom[]
  tiles: readonly MissionTile[]
  /** The page's clock; a long gap between two of its ticks means the page was frozen. */
  now: number
  onOpen: (chatId: string) => void
}

function Sprite({
  spot,
  walker,
  agent,
  onStep
}: {
  spot: AgentSpot
  walker: Walker
  agent: AgentSummary | undefined
  onStep: (agent: string) => void
}) {
  const name = spot.agent
  useEffect(() => {
    if (!walker.walking) return
    const id = setTimeout(() => onStep(name), stepDuration(walker.prev, walker.at))
    return () => clearTimeout(id)
  }, [walker, name, onStep])

  const walking = walker.walking
  const awake = spot.mood === 'working' || spot.mood === 'approval' || spot.mood === 'asked'
  const k = walking ? SCALE.walking : SCALE[spot.place.kind]
  const style: CSSProperties = {
    transform: `translate(${walker.at.x}px, ${walker.at.y}px)`,
    transitionDuration: walking ? `${stepDuration(walker.prev, walker.at)}ms` : '0ms'
  }
  const cls = ['office-sprite', walking ? 'walking' : '', spot.mood === 'asleep' && !walking ? 'asleep' : '']
  const asking = spot.place.kind === 'visit' && !walking
  return (
    <div className={cls.filter(Boolean).join(' ') + (asking ? ' asking' : '')} style={style} data-agent={name}>
      <div className="office-sprite-scale" style={{ transform: `translate(-50%, -50%) scale(${k})` }}>
        <div className="office-sprite-wobble">
          <BotIcon
            icon={agent?.icon ?? null}
            color={agent?.error === null ? agent.color : null}
            builtIn={agent?.builtIn ?? false}
            working={awake}
            asleep={spot.mood === 'asleep' && !walking}
            look="office"
            size={ICON}
          />
        </div>
      </div>
      {asking && spot.place.kind === 'visit' && (
        <span className="office-ask">
          <span>Asking</span>
          <b>{displayName(spot.place.host)}…</b>
        </span>
      )}
    </div>
  )
}

function Office({
  rect,
  spot,
  agent,
  tiles,
  open,
  settled,
  visitMore,
  onOpen
}: {
  rect: OfficeRect
  spot: AgentSpot
  agent: AgentSummary | undefined
  tiles: readonly MissionTile[]
  open: boolean
  settled: boolean
  visitMore: number
  onOpen: (chatId: string) => void
}) {
  const away = spot.place.kind !== 'office'
  const asleep = spot.mood === 'asleep'
  const ended = spot.mood === 'ended'
  const wait = officeWaiting(tiles, spot.agent)
  const busy = !away && (spot.mood === 'working' || spot.mood === 'approval' || spot.mood === 'asked')
  const copy = officeCopy(spot, (t) => endLabel(t, timeOf))
  const ink = agentInk(agent?.error === null ? agent.color : null)
  const showCost = !asleep && (!away || spot.usd > 0)
  const cls = ['office', asleep ? 'asleep' : '', away ? 'away' : '', ended ? 'ended' : '', wait ? 'waiting' : '', open ? 'door-open' : '']
  return (
    <button
      type="button"
      className={cls.filter(Boolean).join(' ')}
      data-testid="office"
      data-agent={spot.agent}
      data-state={wait ?? spot.mood}
      style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
      disabled={spot.openChatId === null}
      aria-label={`${displayName(spot.agent)}. ${wait ? waitLabel(wait) : copy}`}
      onClick={() => spot.openChatId !== null && onOpen(spot.openChatId)}
    >
      <span className="o-window" />
      {busy && <span className="o-lamp" />}
      <span className="o-desk">
        <span className={busy ? 'o-monitor on' : 'o-monitor'} />
      </span>
      <span className="o-rug" />
      <span className="o-plant" />
      {asleep && settled && (
        <span className="o-zzz" aria-hidden="true">
          <span>z</span>
          <span>z</span>
          <span>Z</span>
        </span>
      )}
      {/* One row at the top of the office: the alert replaces the line while the agent waits on the user. */}
      {wait ? (
        <span className="o-badge">{waitLabel(wait)}</span>
      ) : (
        busy && spot.tile && <span className="o-bubble">{oneLine(spot.tile)}</span>
      )}
      {showCost && <span className="o-cost">{costText(spot.usd)}</span>}
      {spot.more > 0 && <span className="o-more">+{spot.more} chats</span>}
      {visitMore > 0 && <span className="o-visitors">+{visitMore}</span>}
      <span className="o-plate" style={ink ? ({ '--plate-ink': ink } as CSSProperties) : undefined}>
        <b>{displayName(spot.agent)}</b>
        <small>{copy}</small>
      </span>
      <span className="o-doorway">
        <span className="o-leaf" />
      </span>
    </button>
  )
}

function Room({
  rect,
  room,
  title,
  usd,
  more,
  open,
  onOpen
}: {
  rect: RoomRect
  room: OfficeRoom
  title: string
  usd: number
  more: number
  open: boolean
  onOpen: (chatId: string) => void
}) {
  const tile = room.tile
  const wait = tile && tile.state !== 'ended' && (tile.state === 'approval' || tile.state === 'asked') ? tile.state : null
  const speaker = tile && tile.state !== 'ended' ? `${displayName(tile.agent)}: ${oneLine(tile)}` : null
  const status = room.ended ? (tile ? endLabel(tile, timeOf) : 'Ended') : null
  const cls = ['room', room.ended ? 'ended' : '', wait ? 'waiting' : '', open ? 'door-open' : '']
  return (
    <button
      type="button"
      className={cls.filter(Boolean).join(' ')}
      data-testid="room"
      data-state={wait ?? (room.ended ? 'ended' : 'working')}
      style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
      aria-label={`${title}. ${wait ? waitLabel(wait) : (status ?? 'Meeting')}`}
      onClick={() => onOpen(room.chatId)}
    >
      <span className="o-doorway">
        <span className="o-leaf" />
      </span>
      <span className="r-screen">
        <b>{title}</b>
        <small>
          {status ?? `${room.members.length} ${room.members.length === 1 ? 'member' : 'members'}`} · {costText(usd)}
        </small>
      </span>
      <span className="r-board">
        <i />
        <i />
        <i />
      </span>
      <span className="r-table" />
      {wait ? <span className="o-badge">{waitLabel(wait)}</span> : speaker && <span className="o-bubble">{speaker}</span>}
      {more > 0 && <span className="o-visitors">+{more}</span>}
    </button>
  )
}

/** The floor: offices and rooms from the pure layout, scaled to fit the page, and a layer of sprites that walk between them. */
export function OfficeFloor({ agents, spots, rooms, tiles, now, onOpen }: Props) {
  const boxRef = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = boxRef.current
    if (!el) return
    const measure = (): void =>
      setBox((b) => (b.w === el.clientWidth && b.h === el.clientHeight ? b : { w: el.clientWidth, h: el.clientHeight }))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // The layout follows the names and member counts, not each second's new spot objects.
  const sig = `${spots.map((s) => s.agent).join('\u0000')}|${rooms.map((r) => `${r.chatId}:${r.members.length}`).join(',')}`
  const fit = useMemo(
    () =>
      box.w > 0
        ? fitFloor({
            agents: spots.map((s) => s.agent),
            rooms: rooms.map((r) => ({ chatId: r.chatId, members: r.members.length })),
            width: box.w,
            height: box.h
          })
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sig, box.w, box.h]
  )

  const layout = fit?.layout ?? null
  const slots = layout ? spotSlots(spots, rooms, layout) : null
  const goals = layout && slots ? spotGoals(layout, spots, slots.index) : null
  const goalSig = goals ? [...goals].map(([a, g]) => (g ? `${a}|${g.key}|${g.point.x}|${g.point.y}` : `${a}|-`)).join('\n') : ''

  const [walkers, setWalkers] = useState<ReadonlyMap<string, Walker>>(() => new Map())
  const synced = useRef(false)
  const lastOffices = useRef('')
  const lastSeen = useRef(Date.now())
  // Before paint, so a new sprite is never drawn at the corner.
  useLayoutEffect(() => {
    if (!layout || !goals) return
    // The first placement, a frozen page and reduced motion jump; a change after that walks.
    // A reflow (resize, an agent added) moves the offices: jump then, never walk from stale coordinates.
    const offices = officeSignature(layout)
    const animate =
      synced.current && offices === lastOffices.current && !reduced() && !document.hidden && Date.now() - lastSeen.current <= QUIET_GAP_MS
    synced.current = true
    lastOffices.current = offices
    setWalkers((prev) => syncWalkers(layout, prev, goals, animate))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, goalSig])
  useEffect(() => {
    lastSeen.current = Date.now()
  }, [now])

  const onStep = useCallback((agent: string): void => {
    setWalkers((prev) => {
      const w = prev.get(agent)
      if (!w) return prev
      const next = new Map(prev)
      next.set(agent, advanceWalker(w))
      return next
    })
  }, [])

  const agentOf = (name: string): AgentSummary | undefined => agents.find((a) => a.name === name)
  const spotOf = new Map(spots.map((s) => [s.agent, s]))
  const doors = layout ? openDoors(layout, walkers.values()) : new Set<string>()
  const scale = fit?.scale ?? 1
  const floorW = layout ? layout.width + 2 * FLOOR_PAD_X : 0
  const floorH = layout ? layout.height + FLOOR_PAD_TOP + FLOOR_PAD_BOTTOM : 0

  return (
    <div className="office-box" ref={boxRef}>
      {layout && slots && (
        <div className="office-sizer" style={{ width: floorW * scale, height: floorH * scale }}>
          <div
            className="office-floor"
            role="group"
            aria-label="Office floor"
            style={{ width: floorW, height: floorH, transform: `scale(${scale})` }}
          >
            <div className="office-plane" style={{ left: FLOOR_PAD_X, top: FLOOR_PAD_TOP }}>
              {layout.corridors.map((c) => (
                <div key={c.y} className="office-carpet" style={{ top: c.y + 10, width: layout.width }} />
              ))}
              {layout.offices.map((o) => {
                const spot = spotOf.get(o.agent)
                if (!spot) return null
                const w = walkers.get(o.agent)
                return (
                  <Office
                    key={o.key}
                    rect={o}
                    spot={spot}
                    agent={agentOf(o.agent)}
                    tiles={tiles}
                    open={doors.has(o.key)}
                    settled={w !== undefined && !w.walking}
                    visitMore={slots.visitOverflow.get(o.agent) ?? 0}
                    onOpen={onOpen}
                  />
                )
              })}
              {layout.rooms.map((r) => {
                const room = rooms.find((x) => x.chatId === r.chatId)
                if (!room) return null
                return (
                  <Room
                    key={`room:${r.chatId}`}
                    rect={r}
                    room={room}
                    title={chatTitle({ title: room.title }, agents)}
                    usd={roomUsd(tiles, r.chatId)}
                    more={slots.roomOverflow.get(r.chatId) ?? 0}
                    open={doors.has(`room:${r.chatId}`)}
                    onOpen={onOpen}
                  />
                )
              })}
              <div className="office-sprites">
                {spots.map((s) => {
                  const w = walkers.get(s.agent)
                  return w ? <Sprite key={s.agent} spot={s} walker={w} agent={agentOf(s.agent)} onStep={onStep} /> : null
                })}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
