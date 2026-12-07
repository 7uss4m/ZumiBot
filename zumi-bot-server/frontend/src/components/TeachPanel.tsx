import { useEffect, useRef, useState } from 'react'
import { TEACH_KINDS, TEACH_MAX_MS, TEACH_NAME_MAX, TEACH_SAY_MAX, teachFrameName, teachText, type TeachKind } from '@zumibot/shared/teach'
import { canShareScreen } from '../screenCapture'
import { TeachRecorder } from '../net/teachRecorder'
import { transcribeClip } from '../net/voice'
import { KIND_LABELS, editSay, removeStep, sendBlocker, stepsLabel, transcribed, type TeachPhase, type TeachStep } from '../state/teach'
import { contentTypeOf, formatElapsed, loadLang } from '../state/voice'
import { useVoiceOn } from '../useDictation'

export interface TeachFrame {
  name: string
  blob: Blob
}

interface Props {
  onClose: () => void
  /** Stages the frames and sends the text to a new Zumi Bot chat; rejects with a message to show. */
  onSend: (text: string, frames: TeachFrame[]) => Promise<void>
}

const KIND_HINTS: Record<TeachKind, string> = {
  skill: 'Instructions any agent follows when the job comes up',
  workflow: 'Steps that run on demand, with approvals',
  any: 'Zumi Bot picks from what you show'
}

/**
 * Teach by showing: share the screen, do the task once while talking it through, then review the key frames and what was
 * said over each, and send them to Zumi Bot, which writes a skill or a workflow. Nothing leaves this page before Send.
 */
export function TeachPanel({ onClose, onSend }: Props) {
  const voiceOn = useVoiceOn()
  const [phase, setPhase] = useState<TeachPhase>({ kind: 'setup' })
  const [kind, setKind] = useState<TeachKind>('any')
  const [name, setName] = useState('')
  const [narrate, setNarrate] = useState(true)
  const [steps, setSteps] = useState<TeachStep[]>([])
  const [count, setCount] = useState(0)
  const [now, setNow] = useState(Date.now())
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const recorder = useRef<TeachRecorder | null>(null)
  const abort = useRef<AbortController | null>(null)
  const stepsRef = useRef(steps)
  stepsRef.current = steps

  // Leaving drops everything: the capture, any transcription still running, and the thumbnails.
  useEffect(
    () => () => {
      recorder.current?.cancel()
      abort.current?.abort()
      for (const s of stepsRef.current) URL.revokeObjectURL(s.thumb)
    },
    []
  )

  useEffect(() => {
    if (phase.kind !== 'recording') return
    const t = window.setInterval(() => setNow(Date.now()), 500)
    return () => window.clearInterval(t)
  }, [phase.kind])

  const withMic = voiceOn && narrate

  // Called straight from the click: the screen picker needs the user's activation.
  const start = (): void => {
    setError(null)
    setNote(null)
    setPhase({ kind: 'starting' })
    TeachRecorder.start(withMic, {
      onStep: (n) => setCount(n),
      onEnded: () => void stop()
    }).then(
      ({ recorder: r, micFailed }) => {
        recorder.current = r
        if (micFailed) setNote('The mic could not start, so nothing you say is recorded. Type notes per step after Stop.')
        setCount(r.count)
        setNow(Date.now())
        setPhase({ kind: 'recording', startedAt: Date.now() })
      },
      () => {
        setPhase({ kind: 'setup' })
        setError('Screen sharing did not start. Pick a screen or window to teach with.')
      }
    )
  }

  const transcribeAll = async (list: TeachStep[]): Promise<void> => {
    const ac = new AbortController()
    abort.current = ac
    const lang = loadLang()
    // One at a time: the voice route takes two clips at once and 30 a minute.
    for (const s of list) {
      if (!s.audio || ac.signal.aborted) continue
      const r = await transcribeClip((...a) => fetch(...a), s.audio, contentTypeOf(s.audioType), lang, 'full', ac.signal)
      if (ac.signal.aborted) return
      setSteps((prev) => transcribed(prev, s.id, r.ok ? r.text : null))
    }
  }

  const stop = async (): Promise<void> => {
    const r = recorder.current
    if (!r) return
    recorder.current = null
    const recorded = await r.stop()
    const list: TeachStep[] = recorded.map((s) => ({
      id: crypto.randomUUID(),
      frame: s.frame,
      thumb: URL.createObjectURL(s.frame),
      audio: s.audio,
      audioType: s.audioType,
      say: '',
      status: s.audio ? 'transcribing' : 'done'
    }))
    setSteps(list)
    setPhase({ kind: 'review' })
    void transcribeAll(list)
  }

  const cancelRecording = (): void => {
    recorder.current?.cancel()
    recorder.current = null
    onClose()
  }

  const remove = (id: string): void => {
    const gone = steps.find((s) => s.id === id)
    if (gone) URL.revokeObjectURL(gone.thumb)
    setSteps((prev) => removeStep(prev, id))
  }

  const send = (): void => {
    if (sendBlocker(steps) !== null) return
    setError(null)
    setPhase({ kind: 'sending' })
    const text = teachText(kind, name, steps)
    const frames = steps.map((s, i) => ({ name: teachFrameName(i + 1), blob: s.frame }))
    onSend(text, frames).then(onClose, (e: unknown) => {
      setPhase({ kind: 'review' })
      setError(e instanceof Error ? e.message : 'Could not send to Zumi Bot')
    })
  }

  if (phase.kind === 'recording') {
    const elapsed = now - phase.startedAt
    return (
      <div className="teach-bar" role="status" data-testid="teach-bar">
        <span className="teach-rec-dot" aria-hidden="true" />
        <span className="teach-bar-time">
          {formatElapsed(elapsed)} / {formatElapsed(TEACH_MAX_MS)}
        </span>
        <span className="teach-bar-count" data-testid="teach-count">
          {stepsLabel(count)}
        </span>
        {withMic && !note && <span className="teach-bar-hint">Talk through what you do</span>}
        <button type="button" className="btn small" data-testid="teach-mark" onClick={() => recorder.current?.mark()}>
          Mark step
        </button>
        <button type="button" className="btn small primary" data-testid="teach-stop" onClick={() => void stop()}>
          Stop
        </button>
        <button type="button" className="btn small ghost" data-testid="teach-cancel" onClick={cancelRecording}>
          Cancel
        </button>
      </div>
    )
  }

  const reviewing = phase.kind === 'review' || phase.kind === 'sending'
  const blocker = reviewing ? sendBlocker(steps) : null
  const canClose = phase.kind !== 'starting' && phase.kind !== 'sending'

  return (
    <div className="modal-backdrop teach-backdrop" onMouseDown={(e) => e.target === e.currentTarget && canClose && onClose()}>
      <div className="modal teach-dialog" role="dialog" aria-modal="true" aria-labelledby="teach-title" data-testid="teach-dialog">
        <h2 id="teach-title" className="modal-title">
          {reviewing ? 'Review what you showed' : 'Teach by showing'}
        </h2>

        {!reviewing && (
          <div className="teach-body">
            <p className="teach-lead">
              Share your screen and do the task once, talking it through. ZumiBot keeps a frame each time the screen changes, up to ten, and
              what you said over it. You review them before anything is sent to Zumi Bot.
            </p>
            {!canShareScreen() && <p className="teach-error">Screen sharing needs a computer, or a newer desktop app.</p>}
            <span className="teach-label">Make</span>
            <div className="teach-options">
              {TEACH_KINDS.map((k) => (
                <button
                  key={k}
                  type="button"
                  className="clone-option"
                  aria-pressed={kind === k}
                  data-testid={`teach-kind-${k}`}
                  onClick={() => setKind(k)}
                >
                  <span className="clone-option-title">{KIND_LABELS[k]}</span>
                  <span className="clone-option-sub">{KIND_HINTS[k]}</span>
                </button>
              ))}
            </div>
            <label className="teach-label" htmlFor="teach-name">
              Name (optional)
            </label>
            <input
              id="teach-name"
              className="field"
              value={name}
              maxLength={TEACH_NAME_MAX}
              placeholder="File a monthly expense report"
              onChange={(e) => setName(e.target.value)}
            />
            {voiceOn ? (
              <label className="teach-check">
                <input type="checkbox" checked={narrate} onChange={(e) => setNarrate(e.target.checked)} />
                Record what I say
              </label>
            ) : (
              <p className="teach-hint">Turn on Settings › Voice input to narrate. Without it, type a note per step in the review.</p>
            )}
          </div>
        )}

        {reviewing && (
          <div className="teach-body">
            {note && <p className="teach-hint">{note}</p>}
            {steps.length === 0 ? (
              <p className="teach-hint">No steps were kept. Close and try again.</p>
            ) : (
              <ol className="teach-steps" data-testid="teach-steps">
                {steps.map((s, i) => (
                  <li key={s.id} className="teach-step">
                    <img className="teach-thumb" src={s.thumb} alt={`Step ${i + 1}`} />
                    <div className="teach-step-main">
                      <div className="teach-step-head">
                        <span className="teach-step-n">Step {i + 1}</span>
                        <span className="teach-step-status">
                          {s.status === 'transcribing'
                            ? 'Writing down what you said…'
                            : s.status === 'failed'
                              ? 'Could not write it down'
                              : ''}
                        </span>
                        <button
                          type="button"
                          className="btn small ghost"
                          aria-label={`Remove step ${i + 1}`}
                          disabled={phase.kind === 'sending'}
                          onClick={() => remove(s.id)}
                        >
                          Remove
                        </button>
                      </div>
                      <textarea
                        className="field teach-say"
                        rows={2}
                        value={s.say}
                        maxLength={TEACH_SAY_MAX}
                        placeholder="What happens here, and why"
                        disabled={phase.kind === 'sending'}
                        onChange={(e) => setSteps((prev) => editSay(prev, s.id, e.target.value))}
                      />
                    </div>
                  </li>
                ))}
              </ol>
            )}
            <p className="teach-hint">
              Making: <strong>{KIND_LABELS[kind]}</strong>
              {name.trim() ? ` · ${name.trim()}` : ''}. The frames go to Zumi Bot's chat as images.
            </p>
          </div>
        )}

        {error && (
          <p className="teach-error" role="alert" data-testid="teach-error">
            {error}
          </p>
        )}

        <div className="modal-buttons">
          <button type="button" className="btn" disabled={!canClose} onClick={onClose}>
            {reviewing ? 'Discard' : 'Cancel'}
          </button>
          <span className="modal-spacer" />
          {reviewing ? (
            <button
              type="button"
              className="btn primary"
              data-testid="teach-send"
              disabled={blocker !== null || phase.kind === 'sending'}
              data-tip={blocker ?? undefined}
              onClick={send}
            >
              {phase.kind === 'sending' ? 'Sending…' : 'Send to Zumi Bot'}
            </button>
          ) : (
            <button
              type="button"
              className="btn primary"
              data-testid="teach-start"
              disabled={phase.kind === 'starting' || !canShareScreen()}
              onClick={start}
            >
              {phase.kind === 'starting' ? 'Starting…' : 'Start sharing'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
