import { useEffect, useReducer, useRef, useState } from 'react'
import { displayName } from '@zumibot/shared/frontmatter'
import { CLONE_TITLE_MAX } from '@zumibot/shared/roomClone'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import { api } from '../api'
import { errorMessage } from '../errors'
import { coarsePointer } from '../media'
import { nextTrapIndex } from '../net/folderPicker'
import {
  closeAsks,
  cloneReducer,
  continueChoices,
  handoffCount,
  handoffOf,
  initialClone,
  initialCodexClone,
  primaryOf,
  summaryOffered,
  type CloneState
} from '../state/cloneRoom'
import { ConfirmDialog } from './ConfirmDialog'

interface Props {
  chat: ChatMeta
  /** Every chat's title, so the default name is not one already used. */
  takenTitles: string[]
  memberCount: number
  /** Set for Continue with… on a single chat: the agents it can go to. Absent = Clone room. */
  agents?: AgentSummary[]
  /**
   * Continue on Codex: the chat's own agent goes on in a new chat run on Codex, from a summary Codex writes (Claude may be at its
   * usage limit). No agent select; the summary starts writing as the dialog opens. Ignores `agents`.
   */
  toCodex?: boolean
  /** False when this tab knows there is nothing to summarize; the server checks again either way. */
  canSummarize: boolean
  onClose: () => void
  onCreated: (meta: ChatMeta) => void
}

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled)'

const keepsLine = (n: number): string => `Keeps ${n} member${n === 1 ? '' : 's'}, role and folder. Messages stay behind.`

/**
 * Clone room: a new room with the same members, role and folder, started over or from a summary the user reviewed.
 * With `agents`, Continue with…: a single chat goes to the agent picked here, in the same folder, the same two ways.
 */
export function CloneRoomDialog({ chat, takenTitles, memberCount, agents, toCodex = false, canSummarize, onClose, onCreated }: Props) {
  const choices = agents && !toCodex ? continueChoices(agents, chat.agentName) : null
  const [s, dispatch] = useReducer(cloneReducer, null, () =>
    toCodex
      ? initialCodexClone(chat.title, chat.agentName, canSummarize)
      : initialClone(chat.title, takenTitles, choices ? choices.first : null)
  )
  const who = s.agent ? displayName(s.agent) : 'The agent'
  const [confirm, setConfirm] = useState<'rewrite' | 'close' | null>(null)
  const dialog = useRef<HTMLDivElement>(null)
  // A summary's answer counts only while it is the latest call and the dialog still waits for it: leaving writing
  // bumps this, so a late draft or the Cancelled rejection of a stopped call is dropped.
  const request = useRef(0)

  const summarize = (): void => {
    const token = ++request.current
    const drafted = toCodex
      ? api.chats.summarizeOnCodex(chat.id)
      : s.agent !== null
        ? api.chats.summarizeChat(chat.id, s.agent)
        : api.chats.summarizeRoom(chat.id)
    drafted.then(
      (text) => {
        if (request.current === token) dispatch({ type: 'summaryReady', text })
      },
      (e: unknown) => {
        if (request.current === token) dispatch({ type: 'summaryFailed', error: errorMessage(e) })
      }
    )
  }

  // A failed cancel (offline) leaves a call the server's timeout ends; nothing here waits on it.
  const stopSummary = (): void => {
    request.current++
    api.chats.cancelSummary(chat.id).catch(() => undefined)
  }

  // Closing, Esc and the backdrop all unmount the dialog, so a call still running is stopped here, once. Continue on Codex
  // opens already writing (no waiting hours): its first call starts here.
  const step = useRef(s.step)
  step.current = s.step
  useEffect(() => {
    if (step.current === 'writing') summarize()
    return () => {
      if (step.current === 'writing') stopSummary()
    }
  }, [])

  const close = (): void => {
    if (s.step === 'creating') return // the room may be made already: wait for the answer
    if (closeAsks(s)) setConfirm('close')
    else onClose()
  }

  const write = (): void => {
    // From choose with a kept draft this goes straight back to review: only Rewrite pays for a new call.
    const next = cloneReducer(s, { type: 'write' })
    dispatch({ type: 'write' })
    if (next.step === 'writing') summarize()
  }

  const rewriteNow = (): void => {
    dispatch({ type: 'rewrite' })
    summarize()
  }
  const rewrite = (): void => {
    if (s.step !== 'review') return
    if (s.edited) setConfirm('rewrite')
    else rewriteNow()
  }

  const cancelWriting = (): void => {
    stopSummary()
    dispatch({ type: 'cancelWriting' })
  }

  const create = (state: CloneState): void => {
    const handoff = handoffOf(state)
    dispatch({ type: 'create' })
    const made = toCodex
      ? api.chats.continueOnCodex(chat.id, state.name.trim(), handoff)
      : state.agent !== null
        ? api.chats.continueChat(chat.id, state.agent, state.name.trim(), handoff)
        : api.chats.cloneRoom(chat.id, state.name.trim(), handoff)
    made.then(onCreated, (e: unknown) => dispatch({ type: 'createFailed', error: errorMessage(e) }))
  }

  const primary = primaryOf(s, canSummarize)
  const runPrimary = (): void => {
    if (!primary?.enabled) return
    if (primary.kind === 'create') create(s)
    else write()
  }

  // Read by the window's key handler, which is added once.
  const keys = useRef({ confirm, close })
  keys.current = { confirm, close }
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (keys.current.confirm !== null || e.isComposing) return // the confirm on top has the key
      if (e.key === 'Escape') {
        e.preventDefault()
        keys.current.close()
      } else if (e.key === 'Tab') {
        const items = Array.from(dialog.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
        const to = nextTrapIndex(items.length, items.indexOf(document.activeElement as HTMLElement), e.shiftKey)
        if (to !== null) {
          e.preventDefault()
          items[to].focus()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // A step change removes the focused button: keep the keyboard in the dialog.
  useEffect(() => {
    const el = dialog.current
    if (el && !el.contains(document.activeElement)) el.focus()
  }, [s.step])

  const creating = s.step === 'creating'
  // While creating, the step it came from stays on screen with everything disabled.
  const shown = creating ? s.from : s.step
  const offered = summaryOffered(s, canSummarize)
  const count = shown === 'review' ? handoffCount(s.text) : null

  const createButton = (
    <button
      type="button"
      className="btn primary"
      data-testid="clone-create"
      disabled={!primary?.enabled || primary.kind !== 'create'}
      onClick={runPrimary}
    >
      {creating ? 'Creating…' : s.agent !== null ? 'Create chat' : 'Create room'}
    </button>
  )

  return (
    <>
      <div className="modal-backdrop clone-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
        <div
          ref={dialog}
          tabIndex={-1}
          className="modal clone-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="clone-title"
          aria-busy={s.step === 'writing' || creating}
          data-testid="clone-dialog"
          data-step={s.step}
        >
          <h2 id="clone-title" className="modal-title">
            {shown === 'review' ? 'Review summary' : toCodex ? 'Continue on Codex' : choices ? 'Continue with…' : 'Clone room'}
          </h2>

          {shown === 'choose' && (
            <div className="clone-body">
              {choices && (
                <>
                  <label className="clone-label" htmlFor="clone-agent">
                    Agent
                  </label>
                  <select
                    id="clone-agent"
                    className="field clone-agent"
                    data-testid="clone-agent"
                    value={s.agent ?? ''}
                    disabled={creating || choices.names.length === 0}
                    onChange={(e) => dispatch({ type: 'agent', agent: e.target.value })}
                  >
                    {choices.names.map((n) => (
                      <option key={n} value={n}>
                        {displayName(n)}
                        {n === chat.agentName ? ' (this chat’s agent)' : ''}
                      </option>
                    ))}
                  </select>
                </>
              )}
              <label className="clone-label" htmlFor="clone-name">
                Name
              </label>
              <input
                id="clone-name"
                className="field clone-name"
                data-testid="clone-name"
                value={s.name}
                maxLength={CLONE_TITLE_MAX}
                disabled={creating}
                // A phone's keyboard would cover the options. Continue with… starts on the agent.
                autoFocus={!coarsePointer() && !choices}
                onChange={(e) => dispatch({ type: 'name', name: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
                  e.preventDefault()
                  runPrimary()
                }}
              />
              <p className="clone-keeps">
                {toCodex
                  ? `${who} runs on Codex in the new chat. Keeps the folder. Messages and approvals stay behind.`
                  : choices
                    ? 'Keeps the folder. Messages and approvals stay behind.'
                    : keepsLine(memberCount)}
              </p>
              <div className="clone-options">
                <button
                  type="button"
                  className="clone-option"
                  data-testid="clone-option-fresh"
                  aria-pressed={s.option === 'fresh'}
                  disabled={creating}
                  onClick={() => dispatch({ type: 'option', option: 'fresh' })}
                >
                  <span className="clone-option-title">Start over</span>
                  <span className="clone-option-sub">
                    {choices || toCodex ? `${who} starts with no memory of this chat.` : 'Members start with no memory of this room.'}
                  </span>
                </button>
                <button
                  type="button"
                  className="clone-option"
                  data-testid="clone-option-summary"
                  aria-pressed={s.option === 'summary'}
                  disabled={creating || !offered}
                  onClick={() => dispatch({ type: 'option', option: 'summary' })}
                >
                  <span className="clone-option-title">With summary</span>
                  <span className="clone-option-sub">
                    {!offered
                      ? 'Nothing to summarize yet'
                      : choices || toCodex
                        ? `${who} reads a handoff note you check first.`
                        : 'Members read a handoff note you check first.'}
                  </span>
                </button>
              </div>
            </div>
          )}

          {shown === 'writing' && (
            <div className="clone-body clone-writing" role="status" data-testid="clone-writing">
              <span className="spinner" aria-hidden="true" />
              <div>
                <div className="clone-writing-title">Writing summary…</div>
                <div className="clone-hint">
                  {toCodex
                    ? 'Codex reads the chat’s messages. This can take a minute.'
                    : "It reads the room's messages. This can take a minute."}
                </div>
              </div>
            </div>
          )}

          {shown === 'review' && (
            <div className="clone-body clone-review">
              <p className="clone-for">
                For {s.agent !== null && <strong>{displayName(s.agent)}</strong>}
                {s.agent !== null && toCodex && ' on Codex'}
                {s.agent !== null && ' in '}
                <strong>{s.name.trim()}</strong>
              </p>
              <textarea
                className="field clone-text"
                data-testid="clone-text"
                aria-label="Handoff note"
                dir="auto"
                value={s.text}
                disabled={creating}
                onChange={(e) => dispatch({ type: 'edit', text: e.target.value })}
              />
              <div className="clone-text-foot">
                <span className="clone-hint">Edit freely. Agents read exactly this.</span>
                {count && (
                  <span className={count.over ? 'clone-count over' : 'clone-count'} data-testid="clone-count">
                    {count.label}
                  </span>
                )}
              </div>
            </div>
          )}

          {s.error !== null && (
            <p className="clone-error" role="alert" data-testid="clone-error">
              {s.error}
            </p>
          )}

          <div className="modal-buttons clone-buttons">
            {shown === 'choose' && (
              <>
                <button type="button" className="btn" data-testid="clone-cancel" disabled={creating} onClick={close}>
                  Cancel
                </button>
                {s.option === 'fresh' ? (
                  createButton
                ) : (
                  <button type="button" className="btn primary" data-testid="clone-write" disabled={!primary?.enabled} onClick={runPrimary}>
                    {s.draft === null ? 'Write summary' : 'Review summary'}
                  </button>
                )}
              </>
            )}
            {shown === 'writing' && (
              <button type="button" className="btn" data-testid="clone-cancel" autoFocus onClick={cancelWriting}>
                Cancel
              </button>
            )}
            {shown === 'review' && (
              <>
                <button type="button" className="btn" data-testid="clone-rewrite" disabled={creating} onClick={rewrite}>
                  Rewrite
                </button>
                <span className="modal-spacer" />
                <button
                  type="button"
                  className="btn"
                  data-testid="clone-back"
                  disabled={creating}
                  onClick={() => dispatch({ type: 'back' })}
                >
                  Back
                </button>
                {createButton}
              </>
            )}
            {shown === 'failed' && (
              <>
                <button type="button" className="btn" data-testid="clone-back" onClick={() => dispatch({ type: 'back' })}>
                  Back
                </button>
                <button type="button" className="btn primary" data-testid="clone-write" autoFocus onClick={runPrimary}>
                  Try again
                </button>
              </>
            )}
          </div>
        </div>
      </div>
      {confirm && (
        <ConfirmDialog
          title="Discard this summary?"
          message={confirm === 'rewrite' ? 'A new summary replaces your edits.' : 'Your edits to the summary will be lost.'}
          buttons={[
            { label: 'Keep editing', value: 'keep' },
            { label: confirm === 'rewrite' ? 'Rewrite' : 'Discard', value: 'discard', danger: true }
          ]}
          onResolve={(value) => {
            const what = confirm
            setConfirm(null)
            if (value !== 'discard') return
            if (what === 'rewrite') rewriteNow()
            else onClose()
          }}
        />
      )}
    </>
  )
}
