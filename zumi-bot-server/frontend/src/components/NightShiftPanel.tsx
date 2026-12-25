import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChannelStatus } from '@zumibot/shared/channels'
import type { NightShiftSettings } from '@zumibot/shared/nightShift'
import type { QuietHoursSettings } from '@zumibot/shared/notify'
import type { TodoBoard } from '@zumibot/shared/todos'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import { api } from '../api'
import { errorMessage } from '../errors'
import { useNightShift } from '../net/useNightShift'
import { maxAtOnceField, panelSkips, reportChannels, statusLine, workingCount } from '../state/nightShift'
import { quietCoversShift } from '../state/quietHours'
import { isNotConnected } from '../state/resync'
import { settingsPath } from '../state/route'
import { openGivableAgents } from '../state/todoCard'
import { useConnected } from '../useConnected'
import { useDismiss } from '../useDismiss'
import { AppLink } from './AppLink'
import { SpendCapInput } from './SpendCapInput'
import { DayPicker, TimeRange } from './WindowPickers'

const zone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone

/**
 * The board head's Night Shift button and its panel: the switches (each saved as it changes), tonight's line, and Start now,
 * Stop shift and Allow more. A popover under the button on a wide screen, the whole page on a phone. `local` is the desktop
 * shell serving itself, the only place a closed lid matters (a VPS never sleeps).
 */
export function NightShiftPanel({
  board,
  agents,
  nightAgents,
  chats,
  now,
  local
}: {
  board: TodoBoard | null
  agents: AgentSummary[]
  /** The agents Night Shift runs (the hub's own while its Missions are the hub's); absent: `agents`. */
  nightAgents?: AgentSummary[]
  chats: ChatMeta[]
  now: number
  local: boolean
}) {
  const connected = useConnected()
  const { view, reload } = useNightShift(connected)
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  const close = useCallback(() => setOpen(false), [])
  useDismiss(open, close, wrap)
  const [draft, setDraft] = useState<NightShiftSettings | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Paired Telegram and Slack chats: the report switch shows only when one is paired.
  const [channels, setChannels] = useState<ChannelStatus[]>([])
  // Quiet hours are read when the panel opens: the hint says whether they hold the shift's nights.
  const [quiet, setQuiet] = useState<QuietHoursSettings | null>(null)
  const saving = useRef(0)
  const latest = useRef<NightShiftSettings | null>(null)
  // The At once field keeps its own text, so a cleared or out-of-range edit shows and is not snapped back.
  const [maxText, setMaxText] = useState('')
  const [budgetEmpty, setBudgetEmpty] = useState(false)
  // A fresh answer replaces the draft, except while a save of ours is in flight (it would flash the old value back).
  const seen = view ? JSON.stringify(view.settings) : null
  useEffect(() => {
    latest.current = view?.settings ?? null
    if (view && saving.current === 0) {
      setDraft(view.settings)
      setMaxText(String(view.settings.maxAtOnce))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seen])
  useEffect(() => {
    if (!connected || !open) return
    let live = true
    const load = (): void => {
      api.channels.status().then(
        (l) => live && setChannels(l),
        (e) => live && !isNotConnected(e) && setChannels([])
      )
    }
    load()
    const off = api.channels.onChanged(load)
    return () => {
      live = false
      off()
    }
  }, [connected, open])
  useEffect(() => {
    if (!connected || !open) return
    let live = true
    api.notify.quietHours().then(
      (q) => live && setQuiet(q),
      () => undefined // the hint stays hidden; Settings shows the real error
    )
    return () => {
      live = false
    }
  }, [connected, open])
  const givable = useMemo(() => new Set(openGivableAgents(agents).map((a) => a.name)), [agents])
  const nightGivable = useMemo(
    () => (nightAgents ? new Set(openGivableAgents(nightAgents).map((a) => a.name)) : givable),
    [nightAgents, givable]
  )
  const skips = useMemo(
    () => (view && board ? panelSkips(board.open, view.active, nightGivable, givable) : []),
    [view, board, nightGivable, givable]
  )

  const patch = (p: Partial<NightShiftSettings>): void => {
    if (!draft) return
    const next = { ...draft, ...p }
    setDraft(next)
    setError(null)
    saving.current++
    api.nightShift
      .save(next)
      .catch((e) => {
        // The server kept its settings: show them again, so later changes don't resend the refused field.
        if (latest.current) {
          setDraft(latest.current)
          setMaxText(String(latest.current.maxAtOnce))
        }
        setError(errorMessage(e))
      })
      .finally(() => {
        saving.current--
        reload()
      })
  }
  const act = (what: () => Promise<void>): void => {
    setBusy(true)
    setError(null)
    what()
      .catch((e) => setError(errorMessage(e)))
      .finally(() => {
        setBusy(false)
        reload()
      })
  }

  const report = reportChannels(channels)
  const sendReport = (on: boolean): void => {
    if (!report) return
    const targets = channels.filter((s) => s.paired !== null)
    setChannels(channels.map((s) => (s.paired !== null ? { ...s, notify: { ...s.notify, nightShift: on } } : s)))
    setError(null)
    // The server takes the whole toggle set, so each channel keeps its other switches.
    Promise.all(targets.map((s) => api.channels.setNotify(s.platform, { ...s.notify, nightShift: on })))
      .catch((e) => setError(errorMessage(e)))
      .finally(() => api.channels.status().then(setChannels, () => undefined))
  }

  const maxField = maxAtOnceField(maxText)
  const running = view?.active != null && view.active.endedAt === null
  const capped = running && view?.active?.capHitAt != null
  // The hub's shift: its chats are the hub's, so this server can't count the running ones.
  const onHub = view?.hub
  const line = view ? statusLine(view, now, zone(), onHub ? undefined : workingCount(view.active, chats)) : ''
  const toggleNight = (d: number): void => {
    if (!draft) return
    const has = draft.nights.includes(d)
    if (has && draft.nights.length === 1) return // the server needs one night
    patch({ nights: has ? draft.nights.filter((n) => n !== d) : [...draft.nights, d].sort((a, b) => a - b) })
  }

  return (
    <div ref={wrap} className="night-wrap" onMouseDown={(e) => e.stopPropagation()}>
      <button
        type="button"
        className={open ? 'board-tools-toggle night-btn on' : 'board-tools-toggle night-btn'}
        data-testid="board-night-shift"
        data-active={running ? 'true' : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={running ? 'Night Shift, running' : 'Night Shift'}
        data-tip="Night Shift"
        onClick={() => setOpen(!open)}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M13.2 9.6A5.6 5.6 0 0 1 6.4 2.8a5.6 5.6 0 1 0 6.8 6.8z"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
        </svg>
        {running && <span className="night-dot" aria-hidden="true" />}
      </button>
      {open && (
        <div className="night-pop" role="dialog" aria-label="Night Shift" data-testid="night-shift-panel">
          <header className="night-head">
            <h3>Night Shift</h3>
            <button type="button" className="night-close" aria-label="Close" onClick={close}>
              ✕
            </button>
          </header>
          {view === null || draft === null ? (
            <p className="night-hint">Loading…</p>
          ) : (
            <>
              <p className="night-status" role="status" data-testid="night-shift-status" data-capped={capped ? 'true' : undefined}>
                {line}
              </p>
              <div className="night-actions">
                {running ? (
                  <button
                    type="button"
                    className="btn danger"
                    data-testid="night-shift-stop"
                    disabled={busy}
                    onClick={() => act(api.nightShift.stop)}
                  >
                    Stop shift
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn primary"
                    data-testid="night-shift-start-now"
                    disabled={busy}
                    onClick={() => act(api.nightShift.startNow)}
                  >
                    Start now
                  </button>
                )}
                {capped && (
                  <button
                    type="button"
                    className="btn"
                    data-testid="night-shift-allow-more"
                    disabled={busy}
                    onClick={() => act(api.nightShift.allowMore)}
                  >
                    Allow more
                  </button>
                )}
              </div>
              {error && (
                <p className="side-error" role="alert" data-testid="night-shift-error">
                  {error}
                </p>
              )}
              <label className="night-row">
                <span className="night-text">
                  <span className="night-label">Run Night Shift</span>
                  <span className="night-hint" data-testid="night-shift-where">
                    {onHub
                      ? `Runs on the hub (${onHub}), with the hub's own agents.`
                      : 'Turn this on on one machine only: sync copies cards, not this switch.'}
                  </span>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  className="switch"
                  data-testid="night-shift-enabled"
                  checked={draft.enabled}
                  onChange={(e) => patch({ enabled: e.target.checked })}
                />
              </label>
              {local && !onHub && <p className="night-hint night-lid">Keep the lid open: a sleeping PC runs no shift.</p>}
              <div className="night-row">
                <span className="night-label">Window</span>
                <TimeRange
                  start={draft.start}
                  end={draft.end}
                  testId="night-shift"
                  onStart={(v) => patch({ start: v })}
                  onEnd={(v) => patch({ end: v })}
                />
              </div>
              <div className="night-row">
                <span className="night-label" id="night-nights">
                  Nights
                </span>
                <DayPicker
                  days={draft.nights}
                  labelId="night-nights"
                  testId="night-shift-nights"
                  dayTestId={(d) => `night-shift-night-${d}`}
                  onToggle={toggleNight}
                />
              </div>
              {draft.enabled && quiet !== null && !quietCoversShift(quiet, draft) && (
                <p className="night-hint night-lid" data-testid="night-shift-quiet-hint">
                  Shift chats stay quiet; other chats may still notify overnight.{' '}
                  <AppLink href={settingsPath('notifications')} testId="night-shift-quiet-link">
                    Set quiet hours <span aria-hidden="true">→</span>
                  </AppLink>
                </p>
              )}
              <div className="night-row">
                <label className="night-label" htmlFor="night-max">
                  At once
                </label>
                <span className="night-field">
                  <input
                    id="night-max"
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    className="field night-num"
                    data-testid="night-shift-max"
                    aria-invalid={maxField.error !== null}
                    value={maxText}
                    onChange={(e) => {
                      setMaxText(e.target.value)
                      const f = maxAtOnceField(e.target.value)
                      if (f.value !== null && f.value !== draft.maxAtOnce) patch({ maxAtOnce: f.value })
                    }}
                    onBlur={() => setMaxText(String(draft.maxAtOnce))}
                  />
                  {maxField.error && (
                    <span className="spend-cap-error" role="alert" data-testid="night-shift-max-error">
                      {maxField.error}
                    </span>
                  )}
                </span>
              </div>
              <div className="night-row">
                <label className="night-label" htmlFor="night-budget">
                  Budget
                </label>
                <span className="night-field">
                  <SpendCapInput
                    id="night-budget"
                    value={draft.budgetUsd}
                    placeholder="Amount"
                    testId="night-shift-budget"
                    onChange={(v) => {
                      setBudgetEmpty(v === null)
                      if (v !== null) patch({ budgetUsd: v })
                    }}
                  />
                  {budgetEmpty && (
                    <span className="night-hint" data-testid="night-shift-budget-hint">
                      Night Shift needs a budget: the last one stays until you enter an amount.
                    </span>
                  )}
                </span>
              </div>
              <label className="night-row">
                <span className="night-label">Open pull requests</span>
                <input
                  type="checkbox"
                  role="switch"
                  className="switch"
                  data-testid="night-shift-prs"
                  checked={draft.openPrs}
                  onChange={(e) => patch({ openPrs: e.target.checked })}
                />
              </label>
              <label className="night-row">
                <span className="night-label">Send failing checks back</span>
                <input
                  type="checkbox"
                  role="switch"
                  className="switch"
                  data-testid="night-shift-checks"
                  checked={draft.sendFailingChecks}
                  onChange={(e) => patch({ sendFailingChecks: e.target.checked })}
                />
              </label>
              {report && (
                <label className="night-row">
                  <span className="night-text">
                    <span className="night-label">Send the morning report to Telegram / Slack</span>
                    <span className="night-hint">Counts and cost only, to the chat you paired.</span>
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    className="switch"
                    data-testid="night-shift-report-channels"
                    checked={report.on}
                    onChange={(e) => sendReport(e.target.checked)}
                  />
                </label>
              )}
              {skips.length > 0 && (
                <ul className="night-skips" data-testid="night-shift-skips">
                  {skips.map((s) => (
                    <li key={s.id}>
                      <span className="night-skip-title">{s.title}</span>
                      <span className="night-hint">{s.reason}</span>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}
