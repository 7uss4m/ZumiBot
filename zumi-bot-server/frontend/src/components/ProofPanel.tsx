import { useEffect, useRef, useState } from 'react'
import { PROOF_TEXT_MAX, type ProofManifest, type TodoProof } from '@zumibot/shared/proof'
import { momentText, pictureStep, sendText, skipText, type ProofView } from '../state/proof'
import { ProofPlayer, type ProofSeekHandle } from './ProofPlayer'

/** The host supplies media and handles mutations through its existing card actions. */
export interface ProofPanelProps {
  view: ProofView
  proof: TodoProof | null
  urls: { src?: string; poster?: string; pictures?: string[]; manifest: ProofManifest } | null
  /** An approval card waits in the agent's chat: nothing is filmed until it is answered. */
  waiting: boolean
  busy: boolean
  canApprove: boolean
  canSendBack: boolean
  canRecord: boolean
  onApprove(): void
  /** True once it is sent: the form closes then, and keeps the words otherwise. */
  onSendBack(atMs: number, text: string): Promise<boolean>
  onRecord(): void
}

/** Plain review UI; the caller owns authorization and server actions. */
export function ProofPanel({
  view,
  proof,
  urls,
  waiting,
  busy,
  canApprove,
  canSendBack,
  canRecord,
  onApprove,
  onSendBack,
  onRecord
}: ProofPanelProps) {
  const seek = useRef<ProofSeekHandle>(null)
  const panel = useRef<HTMLElement>(null)
  const [moment, setMoment] = useState<number | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [text, setText] = useState('')
  useEffect(() => {
    setMoment(null)
    setPreview(null)
    setText('')
  }, [proof?.id])
  if (view.kind === 'off') return null
  const send = async (atMs: number): Promise<void> => {
    const value = sendText(text)
    if (!value || busy || !(await onSendBack(atMs, value))) return
    setMoment(null)
    setText('')
  }
  const beginReply = () => {
    seek.current?.pause()
    setMoment(seek.current?.currentMs() ?? 0)
    setPreview(null)
    const video = panel.current?.querySelector('video')
    if (!video?.videoWidth) return
    // This frame is a local preview only; the callback sends time and text.
    const draw = () => {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = video.videoWidth
        canvas.height = video.videoHeight
        const context = canvas.getContext('2d')
        if (!context) return
        context.drawImage(video, 0, 0)
        setPreview(canvas.toDataURL('image/jpeg'))
      } catch {
        /* A cross-origin video can still be reviewed without a preview. */
      }
    }
    // Chrome draws a clip that has not played or moved yet as black, even with its first frame loaded.
    if (video.currentTime === 0) setPreview(urls?.poster ?? null)
    else if (video.seeking) video.addEventListener('seeked', draw, { once: true })
    else draw()
  }
  const record = canRecord && (
    <button type="button" className="btn small" data-testid="proof-record" disabled={busy} onClick={onRecord}>
      {view.kind === 'offer' ? 'Record proof' : 'Record again'}
    </button>
  )
  return (
    <section ref={panel} className="proof-panel" data-testid="proof-panel" aria-label="Proof">
      {view.kind === 'recording' && (
        <p role="status" className="proof-note">
          {waiting ? 'Waiting for your approval in its chat.' : 'Recording proof…'}
        </p>
      )}
      {view.kind === 'elsewhere' && <p>Proof is on another server.</p>}
      {view.kind === 'none' && <p data-testid="proof-none">No proof: {view.text}</p>}
      {view.kind === 'show' && proof && (
        <>
          {view.notes.map((note) => (
            <p key={note} className="proof-note">
              {note}
            </p>
          ))}
          {view.failed && <p className="proof-note">A step did not go as planned.</p>}
          <div className="proof-content">
            {urls ? <ProofPlayer {...urls} steps={proof.steps} seek={seek} /> : <p role="status">Loading the proof…</p>}
            <ol className="proof-steps">
              {proof.steps.map((step, i) => (
                <li key={i} data-testid="proof-step" data-state={step.state}>
                  <button type="button" disabled={step.atMs === null} onClick={() => step.atMs !== null && seek.current?.seekTo(step.atMs)}>
                    <span aria-hidden="true">{step.state === 'done' ? '✓' : step.state === 'failed' ? '✗' : '–'}</span>
                    <span className="sr-only">
                      {step.state === 'notReached' ? 'Not reached' : step.state === 'failed' ? 'Failed' : 'Done'}:{' '}
                    </span>
                    <span>
                      {i + 1} · {step.title}
                    </span>
                  </button>
                  {step.note && <p>{step.note}</p>}
                  {step.skip && <p>{skipText[step.skip]}</p>}
                </li>
              ))}
            </ol>
          </div>
          {moment === null && (canApprove || canSendBack || canRecord) && (
            <div className="proof-actions">
              {canApprove && (
                <button type="button" className="btn small primary" data-testid="proof-approve" disabled={busy} onClick={onApprove}>
                  Approve
                </button>
              )}
              {canSendBack && (
                <button type="button" className="btn small" data-testid="proof-send-back" disabled={busy} onClick={beginReply}>
                  Send back…
                </button>
              )}
              {record}
            </div>
          )}
          {canSendBack && moment !== null && (
            <form
              className="proof-reply"
              onSubmit={(event) => {
                event.preventDefault()
                void send(moment)
              }}
            >
              <p>{momentText(proof.steps, moment)}</p>
              {preview ? (
                <img src={preview} alt="Frame at the selected moment" />
              ) : (
                urls?.pictures && <img src={urls.pictures[pictureStep(proof.steps, moment)]} alt="Picture at the selected step" />
              )}
              <label>
                What needs changing?
                <textarea
                  className="field"
                  data-testid="proof-send-text"
                  maxLength={PROOF_TEXT_MAX}
                  autoFocus
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  required
                  disabled={busy}
                />
              </label>
              <div className="proof-actions">
                <button type="submit" className="btn small primary" data-testid="proof-send" disabled={busy || !sendText(text)}>
                  Send
                </button>
                <button type="button" className="btn small" disabled={busy} onClick={() => setMoment(null)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
        </>
      )}
      {(view.kind === 'offer' || view.kind === 'none') && record}
    </section>
  )
}
