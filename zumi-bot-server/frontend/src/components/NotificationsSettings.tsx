import { useEffect, useRef, useState } from 'react'
import type { NotifyStatus, NotifyToggles, QuietHoursSettings } from '@zumibot/shared/notify'
import { api } from '../api'
import { errorMessage } from '../errors'
import { disableThisDevice, enableDesktop, enablePush, myDeviceId, shellOf } from '../net/notifyDevice'
import { pushSupport } from '../net/push'
import { deviceRowNote, lastSeenLabel, thisDeviceState } from '../state/notifications'
import { playTone } from '../net/waitSound'
import { isNotConnected } from '../state/resync'
import { loadWaitSound, saveWaitSound, toneFor, type WaitSoundPrefs } from '../state/waitSound'
import { useConnected } from '../useConnected'
import { DayPicker, TimeRange } from './WindowPickers'

const TOGGLES: { name: keyof NotifyToggles; label: string; hint: string; testId: string }[] = [
  {
    name: 'waiting',
    label: 'Needs you',
    hint: 'An agent waits for an approval or an answer, a spend cap paused a run, or a website visitor needs you.',
    testId: 'waiting'
  },
  { name: 'replied', label: 'Replied', hint: 'An agent finished its reply.', testId: 'replied' },
  { name: 'error', label: 'Reply error', hint: 'A reply ended with an error.', testId: 'error' },
  { name: 'routineFailed', label: 'A routine or workflow failed', hint: 'A routine or workflow run failed.', testId: 'routineFailed' },
  { name: 'nightShift', label: 'Night Shift report', hint: 'The morning report of a Night Shift is ready.', testId: 'nightShift' },
  { name: 'reminders', label: 'Reminders', hint: 'A reminder you set is due.', testId: 'reminders' },
  {
    name: 'twinReport',
    label: 'Your twin’s report',
    hint: 'What your twin answered for you. Pick when in Settings, Your twin.',
    testId: 'twinReport'
  }
]

const CHANNEL = { push: 'Push', desktop: 'Desktop app' } as const

/** This device's notification switch and toggles, plus the other devices that get notifications. */
export function NotificationsSettings() {
  const myId = myDeviceId()
  const shell = shellOf(api.desktop)
  const [status, setStatus] = useState<NotifyStatus | null>(null)
  const [sound, setSound] = useState(loadWaitSound)
  const setSoundPrefs = (p: WaitSoundPrefs): void => {
    setSound(p)
    saveWaitSound(p)
  }
  const [quiet, setQuiet] = useState<QuietHoursSettings | null>(null)
  const quietSave = useRef(0) // the newest save's number: only its answer is adopted, so a slow older reply cannot undo a newer edit
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)

  // Asked again on each reconnect; one cut off by a drop is not an error, the reconnect asks again.
  const connected = useConnected()
  useEffect(() => {
    if (!connected) return
    api.notify.status(myId).then(setStatus, (e) => {
      if (!isNotConnected(e)) setNote({ ok: false, text: errorMessage(e) })
    })
    api.notify.quietHours().then(setQuiet, (e) => {
      if (!isNotConnected(e)) setNote({ ok: false, text: errorMessage(e) })
    })
  }, [myId, connected])

  // The handler never rejects (a failure becomes the note), so callers leave it unawaited.
  const run = (fn: () => Promise<void>) => async (): Promise<void> => {
    setBusy(true)
    setNote(null)
    try {
      await fn()
    } catch (e) {
      setNote({ ok: false, text: errorMessage(e) })
    } finally {
      setBusy(false)
    }
  }
  const enable = run(async () => {
    setStatus(await (shell === 'none' ? enablePush(api) : enableDesktop(api)))
  })
  const disable = run(async () => {
    setStatus(await disableThisDevice(api))
  })
  const test = run(async () => {
    const r = await api.notify.test(myId)
    setNote(
      r === 'sent'
        ? { ok: true, text: 'Sent. It should show on this device in a moment.' }
        : { ok: false, text: 'Nothing was sent. Enable this device first.' }
    )
  })
  const remove = (deviceId: string) =>
    run(async () => {
      await api.notify.remove(deviceId)
      // remove() answers for whichever device the server thinks this socket is on; ask for this one by id.
      setStatus(await api.notify.status(myId))
    })
  const flip = (name: keyof NotifyToggles, on: boolean): void => {
    const mine = status?.devices.find((d) => d.id === myId)
    if (!status || !mine) return
    const before = status
    const toggles = { ...mine.toggles, [name]: on }
    setStatus({ ...status, devices: status.devices.map((d) => (d.id === myId ? { ...d, toggles } : d)) })
    api.notify.setPrefs(myId, toggles).then(setStatus, (e) => {
      setStatus(before)
      setNote({ ok: false, text: errorMessage(e) })
    })
  }

  // The server keeps one schedule: a refused save shows the saved one again, not our guess.
  const patchQuiet = (p: Partial<QuietHoursSettings>): void => {
    if (!quiet) return
    const next = { ...quiet, ...p }
    setQuiet(next)
    setNote(null)
    const mine = ++quietSave.current
    api.notify.setQuietHours({ enabled: next.enabled, start: next.start, end: next.end, days: next.days }).then(
      (saved) => {
        if (mine === quietSave.current) setQuiet(saved)
      },
      (e) => {
        setNote({ ok: false, text: errorMessage(e) })
        if (mine === quietSave.current)
          api.notify.quietHours().then(
            (q) => mine === quietSave.current && setQuiet(q),
            () => undefined
          )
      }
    )
  }
  const toggleDay = (d: number): void => {
    if (!quiet) return
    const has = quiet.days.includes(d)
    if (has && quiet.days.length === 1) return // the server needs one day
    patchQuiet({ days: has ? quiet.days.filter((n) => n !== d) : [...quiet.days, d].sort((a, b) => a - b) })
  }
  // The answer is for the device that changed, so the page asks again for its own view (as remove does).
  const follow = (deviceId: string, on: boolean): void => {
    if (!status) return
    const before = status
    setStatus({ ...status, devices: status.devices.map((d) => (d.id === deviceId ? { ...d, followsQuiet: on } : d)) })
    api.notify
      .setFollowsQuiet(deviceId, on)
      .then(() => api.notify.status(myId))
      .then(setStatus, (e) => {
        setStatus(before)
        setNote({ ok: false, text: errorMessage(e) })
      })
  }

  const me = status?.devices.find((d) => d.id === myId)
  const others = status?.devices.filter((d) => d.id !== myId) ?? []
  const state = status && thisDeviceState({ shell, pushAvailable: status.pushAvailable, support: pushSupport(), me })
  const now = Date.now()
  return (
    <div data-testid="settings-notifications">
      <p className="set-intro">
        Tells you when an agent needs you or finishes, even with no ZumiBot tab in front of you. Nothing is sent for the chat you are
        looking at.
      </p>

      <h2 className="set-group">This device</h2>
      <div className="set-card">
        <div className="set-row">
          <span className="set-text">
            <span className="set-label">{me?.label ?? (shell === 'none' ? 'This browser' : 'ZumiBot desktop')}</span>
            <span className="set-hint" data-testid="notify-state">
              {state ? state.text : '…'}
            </span>
          </span>
          <span className="set-actions">
            {state?.canEnable && (
              <button type="button" className="btn small primary" data-testid="notify-enable" disabled={busy} onClick={() => void enable()}>
                Enable
              </button>
            )}
            {state?.canDisable && (
              <button type="button" className="btn small" data-testid="notify-disable" disabled={busy} onClick={() => void disable()}>
                Turn off
              </button>
            )}
          </span>
        </div>
        {TOGGLES.map((t) => (
          <label key={t.name} className="set-row">
            <span className="set-text">
              <span className="set-label">{t.label}</span>
              <span className="set-hint">{t.hint}</span>
            </span>
            <input
              type="checkbox"
              role="switch"
              className="switch"
              data-testid={`notify-toggle-${t.testId}`}
              checked={me?.toggles[t.name] ?? true}
              disabled={!me}
              onChange={(e) => flip(t.name, e.target.checked)}
            />
          </label>
        ))}
        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Follows quiet hours</span>
            <span className="set-hint">
              Hold this device's notifications during quiet hours. Reminders, workflow messages and your twin’s report still arrive.
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            data-testid="notify-follows-quiet"
            checked={me?.followsQuiet ?? true}
            disabled={!me}
            onChange={(e) => follow(myId, e.target.checked)}
          />
        </label>
        <div className="set-row">
          <span className="set-text">
            <span className="set-label">Test</span>
            <span className="set-hint">Sends a notification to this device.</span>
          </span>
          <button type="button" className="btn small" data-testid="notify-test" disabled={busy || !me} onClick={() => void test()}>
            Send test
          </button>
        </div>
      </div>
      <h2 className="set-group">Sound</h2>
      <div className="set-card">
        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Tone when a card is waiting</span>
            <span className="set-hint">A short chime in this tab when an approval or a question starts waiting. Only this device.</span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            data-testid="wait-sound-enabled"
            checked={sound.enabled}
            onChange={(e) => setSoundPrefs({ ...sound, enabled: e.target.checked })}
          />
        </label>
        <label className="set-row">
          <span className="set-text">
            <span className="set-label">A different tone per agent</span>
            <span className="set-hint">Each agent keeps its own pitch, so you can tell who is waiting without looking.</span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            data-testid="wait-sound-per-agent"
            checked={sound.perAgent}
            disabled={!sound.enabled}
            onChange={(e) => setSoundPrefs({ ...sound, perAgent: e.target.checked })}
          />
        </label>
        <div className="set-row">
          <span className="set-text">
            <span className="set-label">Try it</span>
          </span>
          <button type="button" className="btn small" data-testid="wait-sound-try" onClick={() => playTone(toneFor(undefined, false))}>
            Play
          </button>
        </div>
      </div>
      <h2 className="set-group">Quiet hours</h2>
      <p className="set-hint set-intro">Applies to every device that follows quiet hours.</p>
      <div className="set-card" data-testid="quiet-hours">
        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Hold notifications at night</span>
            <span className="set-hint">Push, desktop and channel notices wait. When the window ends you get one summary.</span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            data-testid="quiet-hours-enabled"
            checked={quiet?.enabled ?? false}
            disabled={!quiet}
            onChange={(e) => patchQuiet({ enabled: e.target.checked })}
          />
        </label>
        {quiet?.enabled && (
          <>
            <div className="set-row">
              <span className="set-label">Window</span>
              <TimeRange
                start={quiet.start}
                end={quiet.end}
                testId="quiet-hours"
                onStart={(v) => patchQuiet({ start: v })}
                onEnd={(v) => patchQuiet({ end: v })}
              />
            </div>
            <div className="set-row">
              <span className="set-label" id="quiet-nights">
                Nights
              </span>
              <DayPicker
                days={quiet.days}
                labelId="quiet-nights"
                testId="quiet-hours-nights"
                dayTestId={(d) => `quiet-hours-night-${d}`}
                onToggle={toggleDay}
              />
            </div>
          </>
        )}
      </div>
      {note && (
        <p className={note.ok ? 'set-note' : 'set-note bad'} role="status" data-testid="notify-note">
          {note.text}
        </p>
      )}

      {others.length > 0 && (
        <>
          <h2 className="set-group">Other devices</h2>
          <ul className="set-card">
            {others.map((d) => {
              const extra = deviceRowNote(d)
              return (
                <li key={d.id} className="set-row" data-testid="notify-device-row" data-device-id={d.id}>
                  <span className="set-text">
                    <span className="set-label">{d.label}</span>
                    <span className="set-hint">
                      {CHANNEL[d.channel]} · seen {lastSeenLabel(d.lastSeenAt, now)}
                      {extra && ` · ${extra}`}
                    </span>
                  </span>
                  <span className="set-actions">
                    <label className="set-follow">
                      <span className="set-hint">Follows quiet hours</span>
                      <input
                        type="checkbox"
                        role="switch"
                        className="switch"
                        aria-label={`Follows quiet hours on ${d.label}`}
                        data-testid="notify-device-follows-quiet"
                        checked={d.followsQuiet}
                        onChange={(e) => follow(d.id, e.target.checked)}
                      />
                    </label>
                    <button
                      type="button"
                      className="btn small"
                      data-testid="notify-device-remove"
                      disabled={busy}
                      onClick={() => void remove(d.id)()}
                    >
                      Remove
                    </button>
                  </span>
                </li>
              )
            })}
          </ul>
        </>
      )}
    </div>
  )
}
