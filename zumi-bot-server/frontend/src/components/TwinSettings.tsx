import { useCallback, useEffect, useState } from 'react'
import {
  TWIN_ANSWER_MAX,
  TWIN_THRESHOLD_MAX,
  TWIN_THRESHOLD_MIN,
  type TwinEntry,
  type TwinSettingsPatch,
  type TwinStatus
} from '@zumibot/shared/twin'
import { TWIN_REPORT_DEFAULTS, TWIN_REPORT_FREQS, TWIN_REPORT_MONTH_DAY_MAX, type TwinReportSettings } from '@zumibot/shared/twinReport'
import { api } from '../api'
import { errorMessage } from '../errors'
import { isNotConnected } from '../state/resync'
import { entryLines, outcomeLabel, twinPercent, twinSummary } from '../state/twin'
import { useConnected } from '../useConnected'
import { WEEKDAYS } from './WindowPickers'

const STEPS: number[] = []
for (let t = TWIN_THRESHOLD_MIN; t <= TWIN_THRESHOLD_MAX + 1e-9; t += 0.05) STEPS.push(Math.round(t * 100) / 100)

const FREQ_LABELS: Record<TwinReportSettings['freq'], string> = {
  daily: 'Every day',
  weekly: 'Every week',
  monthly: 'Every month',
  off: 'Off'
}
const MONTH_DAYS = Array.from({ length: TWIN_REPORT_MONTH_DAY_MAX }, (_, n) => n + 1)

/** Settings › Your twin: the switch, the confidence bar, the report's schedule, learning from history, and the decisions to check. */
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

  const set = (patch: TwinSettingsPatch): void => {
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
  const report = status?.settings.report ?? TWIN_REPORT_DEFAULTS
  const setReport = (p: Partial<TwinReportSettings>): void => set({ report: { ...report, ...p } })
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

      <h2 className="set-group">Report</h2>
      <div className="set-card">
        <div className="set-row">
          <span className="set-text">
            <span className="set-label" id="twin-report-label">
              Notify me what my twin answered
            </span>
            <span className="set-hint">
              {report.freq === 'off'
                ? 'Off: no report is sent.'
                : 'Goes to the devices and channels you chose under Notifications. Nothing is sent when your twin answered nothing.'}
            </span>
          </span>
          <span className="set-actions set-schedule" role="group" aria-labelledby="twin-report-label">
            <select
              className="field"
              data-testid="twin-report-freq"
              aria-label="How often"
              value={report.freq}
              disabled={status === null}
              onChange={(e) => setReport({ freq: e.target.value as TwinReportSettings['freq'] })}
            >
              {TWIN_REPORT_FREQS.map((f) => (
                <option key={f} value={f}>
                  {FREQ_LABELS[f]}
                </option>
              ))}
            </select>
            {report.freq === 'weekly' && (
              <select
                className="field"
                data-testid="twin-report-weekday"
                aria-label="Day of the week"
                value={report.weekday}
                onChange={(e) => setReport({ weekday: Number(e.target.value) })}
              >
                {WEEKDAYS.map((d, n) => (
                  <option key={d} value={n}>
                    {d}
                  </option>
                ))}
              </select>
            )}
            {report.freq === 'monthly' && (
              <select
                className="field"
                data-testid="twin-report-month-day"
                aria-label="Day of the month"
                value={report.monthDay}
                onChange={(e) => setReport({ monthDay: e.target.value === 'last' ? 'last' : Number(e.target.value) })}
              >
                {MONTH_DAYS.map((d) => (
                  <option key={d} value={d}>
                    Day {d}
                  </option>
                ))}
                <option value="last">Last day</option>
              </select>
            )}
            {report.freq !== 'off' && (
              <input
                type="time"
                className="field"
                data-testid="twin-report-time"
                aria-label="Time"
                value={report.time}
                disabled={status === null}
                onChange={(e) => e.target.value !== '' && setReport({ time: e.target.value })}
              />
            )}
          </span>
        </div>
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
