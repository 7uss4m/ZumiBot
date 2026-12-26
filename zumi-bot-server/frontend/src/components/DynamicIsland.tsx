import type { CSSProperties, HTMLAttributes, ReactNode, Ref } from 'react'
import { displayName } from '@zumibot/shared/frontmatter'
import type { IslandRect } from '@zumibot/shared/island'
import type { ApprovalDecision } from '@zumibot/shared/types'
import { answerableInIsland, askSummary, islandDot, type IslandActivity, type PendingApproval } from '../state/island'
import { BotIcon } from './BotIcon'
import type { IslandIcon } from './IslandView'

/** The waiting card the island can show, loaded by App from the agent's waiting chat. */
export interface IslandAsk {
  agent: string
  chatId: string
  approval: PendingApproval | null
}

interface Props {
  rect: IslandRect
  activity: IslandActivity
  icons: IslandIcon[]
  openName: string | null
  ask: IslandAsk | null
  liveVoice?: { phase: string; running: boolean; open: boolean; onClick: () => void }
  onIcon: (agent: string) => void
  onAnswer?: (ask: IslandAsk, decision: ApprovalDecision) => void
  /** The expanded pill's agent buttons, as the strip draws them (with their marks). */
  allButtons: ReactNode
  elRef: Ref<HTMLDivElement>
  /** Pointer handlers: hover expands it, a drag of its background moves it. */
  handlers: HTMLAttributes<HTMLDivElement>
}

const VOICE_TEXT: Record<string, string> = { listening: 'Listening…', thinking: 'Thinking…', speaking: 'Speaking…' }

const place = (r: IslandRect): CSSProperties => ({ left: r.x, top: r.y, width: r.width, height: r.height })

/** The top dock as an iPhone-like Dynamic Island: a black pill that morphs between rest, work, voice, an ask and all agents. */
export function DynamicIsland({ rect, activity, icons, openName, ask, liveVoice, onIcon, onAnswer, allButtons, elRef, handlers }: Props) {
  const agentOf = (name: string): IslandIcon | undefined => icons.find((i) => i.agent.name === name)
  let body: ReactNode = null
  if (activity.kind === 'rest') {
    body = (
      <span className="dyn-dots">
        {icons.map(({ agent, marks }) => (
          <span key={agent.name} className={`island-bar-dot dot-${islandDot(marks)}`} data-testid="dyn-dot" data-dot={islandDot(marks)} />
        ))}
      </span>
    )
  } else if (activity.kind === 'working') {
    const a = agentOf(activity.agent)
    body = (
      <button
        type="button"
        className="dyn-split"
        aria-label={`${displayName(activity.agent)}, working`}
        onClick={() => onIcon(activity.agent)}
      >
        <span className="dyn-chip" aria-hidden="true">
          {a && <BotIcon icon={a.agent.icon} color={a.agent.color} builtIn={a.agent.builtIn} working={false} size={14} />}
        </span>
        <span className="dyn-spinner" aria-hidden="true" />
      </button>
    )
  } else if (activity.kind === 'listening') {
    body = (
      <button type="button" className="dyn-listen" aria-label="Live Voice" onClick={liveVoice?.onClick}>
        <span className="dyn-wave" aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
          <i />
        </span>
        <span>{VOICE_TEXT[liveVoice?.phase ?? ''] ?? 'Listening…'}</span>
      </button>
    )
  } else if (activity.kind === 'ask') {
    const a = agentOf(activity.agent)
    const card = ask?.agent === activity.agent ? ask.approval : null
    const sum = card ? askSummary(card) : { verb: 'needs you', what: 'Open to see what' }
    const inline = card !== null && answerableInIsland(card) && onAnswer && ask
    body = (
      <span className="dyn-ask" data-testid="dyn-ask">
        <button
          type="button"
          className="dyn-ask-text"
          onClick={() => onIcon(activity.agent)}
          aria-label={`Open ${displayName(activity.agent)}`}
        >
          {a && <BotIcon icon={a.agent.icon} color={a.agent.color} builtIn={a.agent.builtIn} working={false} size={30} />}
          <span className="dyn-ask-lines">
            <span>
              <b>{displayName(activity.agent)}</b> <span className="dyn-muted">{sum.verb}</span>
            </span>
            <span className="dyn-ask-what">{sum.what}</span>
          </span>
        </button>
        {inline ? (
          <>
            <button type="button" className="dyn-btn primary" data-testid="dyn-allow" onClick={() => onAnswer(ask, 'allow-once')}>
              Allow
            </button>
            <button type="button" className="dyn-btn" data-testid="dyn-deny" onClick={() => onAnswer(ask, 'deny')}>
              Deny
            </button>
          </>
        ) : (
          <button type="button" className="dyn-btn primary" onClick={() => onIcon(activity.agent)}>
            Open
          </button>
        )}
      </span>
    )
  } else {
    body = <span className="dyn-all">{allButtons}</span>
  }
  return (
    <div
      ref={elRef}
      className={`dyn-island kind-${activity.kind}${openName ? ' open' : ''}`}
      data-testid="island-strip"
      data-activity={activity.kind}
      style={place(rect)}
      {...handlers}
    >
      {body}
    </div>
  )
}
