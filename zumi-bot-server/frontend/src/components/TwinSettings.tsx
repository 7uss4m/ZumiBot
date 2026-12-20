import { useCallback, useEffect, useState } from 'react'
import { TWIN_ANSWER_MAX, TWIN_THRESHOLD_MAX, TWIN_THRESHOLD_MIN, type TwinEntry, type TwinStatus } from '@zumibot/shared/twin'
import { api } from '../api'
import { errorMessage } from '../errors'
import { isNotConnected } from '../state/resync'
import { entryLines, outcomeLabel, twinPercent, twinSummary } from '../state/twin'
import { useConnected } from '../useConnected'

const STEPS: number[] = []
for (let t = TWIN_THRESHOLD_MIN; t <= TWIN_THRESHOLD_MAX + 1e-9; t += 0.05) STEPS.push(Math.round(t * 100) / 100)

/** Settings › Your twin: the switch, the confidence bar, learning from history, and the decisions to check. */
export function TwinSettings() {
  const [status, setStatus] = useState<TwinStatus | null>(null)
  const [entries, setEntries] = useState<TwinEntry[]>([])
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const [fixing, setFixing] = useState<string | null>(null)
  const [fix, setFix] = useState('')

  const connected = useConnected()
  const load = useCallback(() => {
    Promise.all([api.twin.status(), api.twin.entries(30)]).then(
      ([s, e]) => {
        setStatus(s)
        setEntries(e)
      },
      (e) => {
        if (!isNotConnected(e)) setNote({ ok: false, text: errorMessage(e) })
      }
    )
  }, [])
  useEffect(() => {
    if (!connected) return
    load()
    return api.twin.onChanged(load)
  }, [connected, load])

  const set = (patch: { enabled?: boolean; threshold?: number }): void => {
    if (status) setStatus({ ...status, settings: { ...status.settings, ...patch } })
    api.twin.set(patch).then(setStatus, (e) => {
      load()
      setNote({ ok: false, text: errorMessage(e) })
    })
  }

  const learn = async (): Promise<void> => {
    setBusy(true)
    setNote(null)
    try {
      const n = await api.twin.learn()
      setNote({
        ok: true,
        text: n === 0 ? 'Nothing new to learn: your past answers are all in.' : `Learned ${n} past answer${n === 1 ? '' : 's'}.`
      })
    } catch (e) {
      setNote({ ok: false, text: errorMessage(e) })
    } finally {
      setBusy(false)
    }
  }

  const review = (id: string, verdict: 'right' | 'wrong', correction: string | null): void => {
    api.twin.review(id, verdict, correction).then(
      (e) => {
        setEntries((list) => list.map((x) => (x.id === e.id ? e : x)))
        setFixing(null)
        setFix('')
      },
      (e) => setNote({ ok: false, text: errorMessage(e) })
    )
  }

  const enabled = status?.settings.enabled === true
  return (
    <div data-testid="settings-twin">
      <p className="set-intro">
        Your twin learns how you answer agents: the question cards you answer, the short replies you give when an agent asks something, your
        reply ratings and your corrections. When an agent asks you a question, your twin answers it when it is sure enough and passes it to
        you when it is not. Questions about secrets, money, deleting or shipping always come to you. Tool approvals and plans always come to
        you.
      </p>
      <div className="set-card">
        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Let my twin answer agents’ questions</span>
            <span className="set-hint">
              {enabled ? 'On: question cards and task-card questions go to your twin first.' : 'Off: every question comes to you.'}
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            data-testid="twin-enabled"
            checked={enabled}
            disabled={status === null}
            onChange={(e) => set({ enabled: e.target.checked })}
          />
        </label>
        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Answer only when at least this sure</span>
            <span className="set-hint">Higher means fewer answers for you and fewer wrong ones.</span>
          </span>
          <select
            className="field"
            data-testid="twin-threshold"
            value={status?.settings.threshold ?? 0.8}
            disabled={status === null}
            onChange={(e) => set({ threshold: Number(e.target.value) })}
          >
            {STEPS.map((t) => (
              <option key={t} value={t}>
                {twinPercent(t)}
              </option>
            ))}
          </select>
        </label>
      </div>

      <h2 className="set-group">What it learned</h2>
      <div className="set-card">
        <div className="set-block">
          <p className="set-hint" data-testid="twin-summary">
            {status === null ? '…' : twinSummary(status)}
          </p>
          <p className="set-hint">
            {status?.learnedAt
              ? `Last read your chats ${new Date(status.learnedAt).toLocaleString()}.`
              : 'It learns from each answer you give from now on. Read your past chats once to give it a head start.'}
          </p>
          <div className="set-actions">
            <button type="button" className="btn small" data-testid="twin-learn" disabled={busy} onClick={() => void learn()}>
              {busy ? 'Reading your chats…' : 'Learn from my history'}
            </button>
          </div>
          {note && (
            <p className={note.ok ? 'set-note' : 'set-note bad'} role="status" data-testid="twin-note">
              {note.text}
            </p>
          )}
        </div>
      </div>

      <h2 className="set-group">Recent decisions</h2>
      <div className="set-card" data-testid="twin-entries">
        {entries.length === 0 && (
          <div className="set-block">
            <p className="set-hint">Nothing yet. Decisions show here as agents ask.</p>
          </div>
        )}
        {entries.map((e) => (
          <div key={e.id} className="set-block" data-testid="twin-entry">
            <p className="set-label">
              {outcomeLabel(e.outcome)}
              {e.confidence !== null ? ` · ${twinPercent(e.confidence)} sure` : ''} · {e.agent} · {new Date(e.at).toLocaleString()}
            </p>
            {entryLines(e).map((l, n) => (
              <p key={n} className="set-hint">
                {l.question}
                {l.answer !== null && <strong> → {l.answer}</strong>}
              </p>
            ))}
            {e.why && <p className="set-hint">{e.why}</p>}
            {e.outcome === 'answered' && (
              <div className="set-actions">
                <button
                  type="button"
                  className={e.review === 'right' ? 'btn small primary' : 'btn small'}
                  data-testid="twin-right"
                  onClick={() => review(e.id, 'right', null)}
                >
                  Right
                </button>
                <button
                  type="button"
                  className={e.review === 'wrong' ? 'btn small primary' : 'btn small'}
                  data-testid="twin-wrong"
                  onClick={() => {
                    setFixing(e.id)
                    setFix(e.correction ?? '')
                  }}
                >
                  Not what I’d say
                </button>
              </div>
            )}
            {e.correction && fixing !== e.id && <p className="set-hint">You’d have said: {e.correction}</p>}
            {fixing === e.id && (
              <form
                className="set-key"
                onSubmit={(ev) => {
                  ev.preventDefault()
                  review(e.id, 'wrong', fix.trim() === '' ? null : fix.trim())
                }}
              >
                <input
                  className="field"
                  data-testid="twin-fix"
                  aria-label="What you would have said"
                  placeholder="What would you have said? (it learns from this)"
                  maxLength={TWIN_ANSWER_MAX}
                  value={fix}
                  onChange={(ev) => setFix(ev.target.value)}
                />
                <button type="submit" className="btn primary" data-testid="twin-fix-save">
                  Save
                </button>
              </form>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
