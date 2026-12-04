import { useState, type ReactNode } from 'react'
import { displayName } from '@zumibot/shared/frontmatter'
import { ENGINE_LABEL, engineOfAgent } from '@zumibot/shared/engine'
import type { AgentSummary } from '@zumibot/shared/types'
import { agentInk } from '../state/bot'
import { councilStageLabel, entryStatusLabel, panelOpen, type CouncilEntry, type CouncilRoundView } from '../state/councilRound'
import { BotIcon } from './BotIcon'

interface Props {
  view: CouncilRoundView
  /** The room's member count, for "Answering 2/3". */
  total: number
  agentOf: (name: string) => AgentSummary
  /** The final answer's bubble, drawn as an agent message is (its hover buttons come with it). */
  renderFinal: (item: NonNullable<CouncilRoundView['final']>) => ReactNode
  /** A row's turn: the member's items as an agent group draws them. */
  renderItems: (entry: CouncilEntry) => ReactNode
}

const rowKey = (e: CouncilEntry): string => `${e.phase}:${e.member}`

/**
 * One council round: the panel of what each member answered and critiqued first, the final answer (or its error)
 * under it, so the thread reads in the order the round ran. The panel is open while the round runs and folds away once the final answer lands; a row opens to its
 * turn, and a row whose card waits for the user is open whatever the reader did.
 */
export function CouncilRound({ view, total, agentOf, renderFinal, renderItems }: Props) {
  const [toggled, setToggled] = useState<boolean | null>(null)
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const open = panelOpen(view, toggled)
  const running = view.stage === 'answering' || view.stage === 'critiquing' || view.stage === 'final'
  const flip = (key: string): void =>
    setOpened((cur) => {
      const next = new Set(cur)
      if (!next.delete(key)) next.add(key)
      return next
    })
  return (
    <div className="council-round" data-testid="council-round" data-stage={view.stage}>
      {(view.entries.length > 0 || running) && (
        <div className="tool-run council-panel" data-testid="council-panel" data-open={open}>
          <button
            type="button"
            className="tool-run-head"
            data-testid="council-panel-head"
            aria-expanded={open}
            onClick={() => setToggled(!open)}
          >
            <span className="tool-run-caret" aria-hidden="true">
              ▸
            </span>
            {running && <span className="spinner" role="status" aria-label="Council running" />}
            <span data-testid="council-stage">{councilStageLabel(view, total)}</span>
          </button>
          {open && (
            <div className="tool-run-body council-rows">
              {view.entries.map((e) => {
                const key = rowKey(e)
                const agent = agentOf(e.member)
                const expanded = e.waiting || opened.has(key)
                const status = entryStatusLabel(view, e)
                const ink = agent.error === null ? agentInk(agent.color) : null
                return (
                  <div
                    key={key}
                    className="council-row"
                    data-testid="council-row"
                    data-agent-name={e.member}
                    data-phase={e.phase}
                    data-status={e.status}
                  >
                    <button
                      type="button"
                      className="tool-run-head council-row-head"
                      aria-expanded={expanded}
                      // A waiting row stays open: its card needs the answer.
                      disabled={e.waiting}
                      onClick={() => flip(key)}
                    >
                      <span className="tool-run-caret" aria-hidden="true">
                        ▸
                      </span>
                      <BotIcon
                        icon={agent.icon}
                        color={agent.error === null ? agent.color : null}
                        builtIn={agent.builtIn}
                        working={false}
                        size={16}
                      />
                      <span className="council-member" style={{ color: ink ?? undefined }}>
                        {displayName(agent.name)}
                      </span>
                      <span className="council-engine" data-testid="council-engine">
                        {ENGINE_LABEL[engineOfAgent(agent)]}
                      </span>
                      <span className="council-phase">{e.phase === 'answer' ? 'Answer' : 'Critique'}</span>
                      {e.waiting ? (
                        <span className="council-status" data-testid="council-status">
                          Waiting for you
                        </span>
                      ) : (
                        status !== null && (
                          <span className="council-status" data-testid="council-status" data-state={e.status}>
                            {e.status === 'working' && view.stage !== 'stopped' && <span className="spinner" aria-hidden="true" />}
                            {status}
                          </span>
                        )
                      )}
                    </button>
                    {expanded && (
                      <div className="council-row-body" data-testid="council-row-body">
                        {renderItems(e)}
                        {e.error && (
                          <div className="bubble error" role="alert">
                            {e.error.text}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
      {view.final && (
        <div className="agent-turn council-final" data-testid="council-final">
          <div className="agent-turn-avatar">
            <BotIcon icon={null} color={null} builtIn working={false} size={20} />
          </div>
          <div className="agent-turn-body">
            <div className="agent-turn-name">Council</div>
            {renderFinal(view.final)}
          </div>
        </div>
      )}
      {!view.final && view.error && (
        <div className="bubble error" data-testid="error-bubble" role="alert">
          {view.error.text}
        </div>
      )}
      {view.notice && <div className="notice">{view.notice.text}</div>}
      {view.notes.map((n) =>
        n.type === 'error' ? (
          <div key={n.id} className="bubble error" role="alert">
            {n.text}
          </div>
        ) : (
          <div key={n.id} className="notice">
            {n.text}
          </div>
        )
      )}
    </div>
  )
}
