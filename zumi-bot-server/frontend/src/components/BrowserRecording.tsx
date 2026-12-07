import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { VaultFillField } from '@zumibot/shared/browser'
import type { BrowserAction } from '@zumibot/shared/browserRecording'
import { FILL_FIELD_LABELS, type VaultListItem } from '@zumibot/shared/vault'
import { api } from '../api'
import { errorMessage } from '../errors'
import {
  askLabelError,
  canMake,
  createSaveQueue,
  editText,
  grabNameError,
  makeWorkflowDraft,
  pickerOptions,
  recentRecordings,
  recentStepCount,
  recordingChip,
  removeStep,
  renameGrab,
  reviewOf,
  setAsk,
  setItem,
  vaultBlocker,
  VAULT_LOCKED,
  type RecentRecording,
  type ReviewStep
} from '../state/browserRecording'
import { keyProblem } from '../state/vaultSettings'
import { useBrowser } from '../useAgentBrowser'
import { useDismiss } from '../useDismiss'
import { useFitInViewport } from '../useFitInViewport'
import { ConfirmDialog } from './ConfirmDialog'

const RECORD_TIP = 'Records what you do here. Start signed out if this will run on another server.'
const ENDED: Record<string, string> = {
  control: 'Recording ended: control of the browser was lost.',
  restart: 'Recording ended: the browser restarted.',
  full: 'Recording ended: it reached the limit of 200 steps.',
  lost: 'Recording ended: the connection to the browser was lost. What was recorded is kept: open it from Recent.'
}

/** Record, the red chip and Grab, in the panel's control row. */
export function RecordControls() {
  const browser = useBrowser()
  const [error, setError] = useState('')
  const recording = browser?.recording
  useEffect(() => {
    if (!recording?.on) setError('')
  }, [recording?.on])
  if (!browser || !recording) return null
  const status = browser.state.status
  const ready = status?.state === 'ready' && !!status.activeTabId
  const busy = browser.state.controlPending || recording.pending
  return (
    <>
      <button
        type="button"
        className={`btn small browser-record${recording.on ? ' on' : ''}`}
        data-testid="browser-record"
        aria-pressed={recording.on}
        data-tip={RECORD_TIP}
        disabled={!ready || busy || (!recording.on && status?.control === 'other')}
        onClick={() => void browser.record(!recording.on)}
      >
        {recording.on ? 'Stop' : 'Record'}
      </button>
      {!recording.on && !recording.pending && <RecentRecordings />}
      {recording.on && (
        <>
          <span className="browser-record-chip" data-testid="browser-record-chip" role="status">
            {recordingChip(recording.steps.length)}
          </span>
          <button
            type="button"
            className="btn small"
            data-testid="browser-grab"
            aria-pressed={recording.grab}
            data-tip="Click this, then click the text you want to hand to the next workflow step."
            onClick={() => {
              setError('')
              browser.grab(!recording.grab).catch((e) => setError(errorMessage(e)))
            }}
          >
            {recording.grab ? 'Click the text…' : 'Grab text'}
          </button>
          {error && (
            <span className="browser-rec-error" role="alert">
              {error}
            </span>
          )}
        </>
      )}
    </>
  )
}

/**
 * Recent recordings: this agent's stored ones, to reopen a review that never came (a dropped connection, a closed panel) or that
 * was closed. The list carries steps, which hold vault item ids only, never a value.
 */
function RecentRecordings() {
  const browser = useBrowser()
  const agent = browser?.state.target?.agent ?? ''
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const [rows, setRows] = useState<RecentRecording[] | null>(null)
  const [error, setError] = useState('')
  const menuRef = useRef<HTMLDivElement>(null)
  const seq = useRef(0)
  const closeMenu = useCallback(() => setMenu(null), [])
  useDismiss(menu !== null, closeMenu, menuRef)
  useFitInViewport(menuRef, menu ? rows : null)
  const open = menu !== null
  const load = useCallback(async () => {
    const n = ++seq.current
    try {
      const list = await api.recordings.list()
      if (n === seq.current) {
        setRows(recentRecordings(list, agent, Date.now()))
        setError('')
      }
    } catch (e) {
      if (n === seq.current) setError(`Could not list recordings: ${errorMessage(e)}`)
    }
  }, [agent])
  // Read only while the menu is open, and again on every change (a recording kept after a drop, a Discard elsewhere).
  useEffect(() => {
    if (!open) return
    setRows(null)
    setError('')
    void load()
    return api.recordings.onChanged(() => void load())
  }, [open, load])
  if (!browser || agent === '') return null
  const reopen = async (id: string): Promise<void> => {
    setMenu(null)
    setError('')
    try {
      const r = await api.recordings.get(id)
      if (!r) setError('That recording is gone.')
      else browser.openReview(r.id, r.steps)
    } catch (e) {
      setError(`Could not open the recording: ${errorMessage(e)}`)
    }
  }
  const current = browser.recording.review?.id ?? null
  return (
    <>
      <button
        type="button"
        className="btn small"
        data-testid="browser-recent"
        aria-haspopup="menu"
        aria-expanded={open}
        data-tip="Recent recordings: open one to review it again."
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          setMenu(open ? null : { x: r.left, y: r.bottom + 4 })
        }}
      >
        Recent
      </button>
      {error && !open && (
        <span className="browser-rec-error" role="alert">
          {error}
        </span>
      )}
      {menu && (
        <div
          ref={menuRef}
          className="menu browser-recent-menu"
          role="menu"
          aria-label="Recent recordings"
          data-testid="browser-recent-menu"
          style={{ left: menu.x, top: menu.y }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="menu-label">Recent recordings</div>
          {error ? (
            <p className="browser-rec-error browser-recent-note" role="alert">
              {error}
            </p>
          ) : rows === null ? (
            <p className="browser-recent-note">Loading…</p>
          ) : rows.length === 0 ? (
            <p className="browser-recent-note">No recordings for this agent yet.</p>
          ) : (
            rows.map((r, i) => (
              <button
                key={r.id}
                type="button"
                role="menuitem"
                autoFocus={i === 0}
                aria-current={r.id === current ? 'true' : undefined}
                data-testid="browser-recent-item"
                onClick={() => void reopen(r.id)}
              >
                <span className="browser-recent-title">{r.title}</span>
                <span className="browser-recent-meta">
                  {r.when} · {recentStepCount(r.steps)}
                </span>
              </button>
            ))
          )}
        </div>
      )}
    </>
  )
}

// The vault's own list never holds a secret. null items means unknown (loading, locked, unreadable), with `problem` saying why
// once it is known, so the review never reads "unknown" as "no items".
export function useVaultItems(enabled: boolean): { items: VaultListItem[] | null; problem: string | null } {
  const [read, setRead] = useState<{ items: VaultListItem[] | null; problem: string | null }>({ items: null, problem: null })
  const seq = useRef(0)
  const load = useCallback(async () => {
    const n = ++seq.current
    let next: { items: VaultListItem[] | null; problem: string | null }
    try {
      next = keyProblem(await api.vault.status())
        ? { items: null, problem: VAULT_LOCKED }
        : { items: await api.vault.list(), problem: null }
    } catch (e) {
      next = { items: null, problem: `Could not read the vault: ${errorMessage(e)}` }
    }
    if (n === seq.current) setRead(next)
  }, [])
  useEffect(() => {
    if (!enabled) return
    void load()
    return api.vault.onChanged(() => void load())
  }, [enabled, load])
  return read
}

// True once `on` has held for `ms`: a note about an ending that the server's `saved` would answer in a moment stays quiet.
function useHeld(on: boolean, ms: number): boolean {
  const [held, setHeld] = useState(false)
  useEffect(() => {
    if (!on) {
      setHeld(false)
      return
    }
    const t = setTimeout(() => setHeld(true), ms)
    return () => clearTimeout(t)
  }, [on, ms])
  return on && held
}

type Draft = { title: string; steps: BrowserAction[] }

/** The live list while recording, then the review of the stored recording: edits, Discard and Make workflow step. */
export function RecordingSheet() {
  const browser = useBrowser()
  const makeWorkflow = browser?.makeWorkflow ?? null
  // Record again: the same button replaces the steps of one workflow step, in the editor's draft, and needs no Zumi Bot.
  const replacing = browser?.replace ?? null
  const recording = browser?.recording
  const review = recording?.review ?? null
  const showing = !!recording && (recording.on || review !== null || recording.ended !== null)
  const { items, problem: vaultProblem } = useVaultItems(showing)
  const [title, setTitle] = useState('')
  const [titleReady, setTitleReady] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [confirmingReplace, setConfirmingReplace] = useState(false)
  const [busy, setBusy] = useState(false)
  const titleRef = useRef('')
  const reviewId = review?.id ?? null
  const queue = useMemo(
    () =>
      reviewId === null
        ? null
        : createSaveQueue<Draft>(
            async (d) => {
              await api.recordings.save(reviewId, d.title, d.steps)
              setSaveError('')
            },
            (e) => setSaveError(`Could not save your changes: ${errorMessage(e)}`)
          ),
    [reviewId]
  )
  // The stored title: the review's steps come in the message, the title only from the store.
  useEffect(() => {
    setTitleReady(false)
    setSaveError('')
    setConfirming(false)
    setConfirmingReplace(false)
    if (reviewId === null) return
    let live = true
    api.recordings
      .get(reviewId)
      .then((r) => {
        if (!live) return
        titleRef.current = r?.title ?? ''
        setTitle(r?.title ?? '')
        setTitleReady(r !== null)
      })
      .catch((e) => live && setSaveError(`Could not open the recording: ${errorMessage(e)}`))
    return () => {
      live = false
    }
  }, [reviewId])
  // Before the early return: hooks keep their order. An empty draft (or only the page it started on) is not stored, so no review
  // follows; a stopped one with steps and still no review after a moment means the store write failed.
  const endedSteps = recording?.steps ?? []
  const nothingKept = recording?.ended === 'stopped' && endedSteps.every((x) => x.op === 'open') && endedSteps.length <= 1
  const unsaved = useHeld(!!recording && !recording.on && !review && recording.ended === 'stopped' && !nothingKept, 1500)
  if (!browser || !recording || !showing) return null

  const agent = browser.state.target?.agent ?? ''
  const live = recording.on
  const steps = live || !review ? recording.steps : review.steps

  const change = (next: BrowserAction[]): void => {
    if (next === steps || !review) return
    browser.editReview(next)
    queue?.push({ title: titleRef.current, steps: next })
  }
  const commitTitle = (): void => {
    const next = title.trim()
    if (!review) return
    if (next === '') {
      setTitle(titleRef.current)
      return
    }
    if (next === titleRef.current) return
    titleRef.current = next
    setTitle(next)
    queue?.push({ title: next, steps: review.steps })
  }
  const rows = reviewOf(steps, items)
  const first = rows.find((r) => r.blocker)
  // Without a readable vault nothing says whether a mapped item still exists, so Make waits and says why.
  const waitVault = vaultBlocker(steps, items, vaultProblem)
  const makeable = !live && !!review && titleReady && canMake(steps, items) && waitVault === null && !busy
  const canAct = replacing !== null || makeWorkflow !== null
  const makeTip = !canAct ? 'Open this in the main window to make a workflow.' : (first?.blocker ?? waitVault ?? undefined)
  const discard = async (): Promise<void> => {
    if (!review) return
    setBusy(true)
    try {
      await queue?.flush()
      await api.recordings.remove(review.id)
      browser.closeReview()
    } catch (e) {
      setSaveError(`Could not discard: ${errorMessage(e)}`)
    } finally {
      setBusy(false)
    }
  }
  // Confirmed: the steps go into the editor's draft step (an unsaved change there) and the review closes.
  const replaceSteps = async (): Promise<void> => {
    if (!review || !replacing) return
    setBusy(true)
    try {
      await queue?.flush()
      if (!canMake(review.steps, items)) return
      if (browser.applyReplace(review.steps)) browser.closeReview()
      else setSaveError('That step is no longer in the workflow editor, so there is nothing to replace.')
    } finally {
      setBusy(false)
    }
  }
  const make = async (): Promise<void> => {
    if (!review || !makeWorkflow) return
    setBusy(true)
    try {
      // The workflow is built from what is stored, so the edits reach the disk first.
      await queue?.flush()
      if (!canMake(review.steps, items)) return
      // The review closes only once navigation goes through: the dirty-editor guard may still say no.
      makeWorkflow(makeWorkflowDraft(titleRef.current, review.id), browser.closeReview)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="browser-rec" data-testid="browser-rec" aria-label={live ? 'Recording' : 'Recorded steps'}>
      <header className="browser-rec-head">
        {review && !live ? (
          <input
            className="browser-rec-title"
            aria-label="Recording title"
            value={title}
            maxLength={120}
            disabled={!titleReady}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          />
        ) : (
          <strong>{live ? 'Recording' : 'Recorded steps'}</strong>
        )}
        {!live && !review && (
          <button type="button" className="btn small" onClick={browser.closeReview}>
            Close
          </button>
        )}
      </header>
      {!live && !review && recording.ended && (ENDED[recording.ended] || nothingKept || unsaved) && (
        <p className="browser-rec-note">
          {ENDED[recording.ended] ??
            (nothingKept ? 'Nothing was kept: no actions were recorded.' : 'This recording was not kept: saving it failed.')}
        </p>
      )}
      {!live && review && replacing && (
        <p className="browser-rec-note" data-testid="browser-rec-replacing">
          These steps will replace the steps of the workflow step you opened Record again from.
        </p>
      )}
      {!live && review && waitVault && (
        <p className="browser-rec-error" role="alert">
          {waitVault === 'Reading the vault…' ? waitVault : `${waitVault}. Vault items can't be checked, so Make workflow step waits.`}
        </p>
      )}
      {rows.length === 0 ? (
        <p className="browser-rec-empty">{live ? 'Do the task in the page above. Each step shows up here.' : 'No steps.'}</p>
      ) : (
        <ol className="browser-rec-steps" data-testid="browser-rec-steps" aria-label="Recorded steps">
          {rows.map((row, i) => (
            <li key={i} className="browser-rec-step" data-blocked={row.blocker ? '' : undefined}>
              <span className="browser-rec-num">{i + 1}</span>
              <div className="browser-rec-body">
                <span className="browser-rec-text">{row.text}</span>
                {!live && review && (
                  <StepEdits index={i} row={row} steps={steps} items={items} problem={vaultProblem} agent={agent} change={change} />
                )}
                {row.blocker && <span className="browser-rec-blocker">{row.blocker}</span>}
              </div>
              {!live && review && (
                <button type="button" className="icon-btn" aria-label={`Remove step ${i + 1}`} onClick={() => change(removeStep(steps, i))}>
                  ✕
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
      {saveError && (
        <p className="browser-rec-error" role="alert">
          {saveError}
        </p>
      )}
      {!live && review && (
        <footer className="browser-rec-actions">
          <button
            type="button"
            className="btn small danger-outline"
            data-testid="browser-rec-discard"
            disabled={busy}
            onClick={() => setConfirming(true)}
          >
            Discard
          </button>
          <button
            type="button"
            className="btn small primary"
            data-testid="browser-rec-make"
            disabled={!makeable || !canAct}
            data-tip={makeTip}
            onClick={() => (replacing ? setConfirmingReplace(true) : void make())}
          >
            {replacing ? 'Replace steps' : 'Make workflow step'}
          </button>
        </footer>
      )}
      {confirmingReplace && (
        <ConfirmDialog
          title="Replace steps"
          message={`Replace the steps of the workflow step with these ${steps.length}? The change stays unsaved in the editor until you save the workflow, and Undo brings the old steps back.`}
          buttons={[
            { label: 'Replace steps', value: 'replace' },
            { label: 'Keep old steps', value: 'keep' }
          ]}
          initialFocus="keep"
          onResolve={(v) => {
            setConfirmingReplace(false)
            if (v === 'replace') void replaceSteps()
          }}
        />
      )}
      {confirming && (
        <ConfirmDialog
          title="Discard recording"
          message="This deletes the recording and its steps. This cannot be undone."
          buttons={[
            { label: 'Discard', value: 'discard', danger: true },
            { label: 'Keep', value: 'keep' }
          ]}
          initialFocus="keep"
          onResolve={(v) => {
            setConfirming(false)
            if (v === 'discard') void discard()
          }}
        />
      )}
    </section>
  )
}

/** The per-step edits of the review: literal text, ask each run, the vault item of a fill, a grab's name. */
function StepEdits(p: {
  index: number
  row: ReviewStep
  steps: BrowserAction[]
  items: VaultListItem[] | null
  problem: string | null
  agent: string
  change: (steps: BrowserAction[]) => void
}) {
  const { index, row, steps, change } = p
  const a = row.action
  const n = index + 1
  if (a.op === 'type' || a.op === 'open') {
    return (
      <span className="browser-rec-edits">
        {a.op === 'type' && (
          <input
            className="browser-rec-input"
            aria-label={`Text for step ${n}`}
            value={a.text}
            onChange={(e) => change(editText(steps, index, e.target.value))}
          />
        )}
        <label className="browser-rec-ask">
          <input
            type="checkbox"
            aria-label={`Ask each run for step ${n}`}
            checked={a.ask !== undefined}
            onChange={(e) => change(setAsk(steps, index, e.target.checked ? '' : null))}
          />
          Ask each run
        </label>
        {a.ask !== undefined && (
          <CommitInput
            label={`Label for step ${n}`}
            value={a.ask}
            error={(text) => askLabelError(steps, index, text)}
            onCommit={(text) => change(setAsk(steps, index, text))}
          />
        )}
      </span>
    )
  }
  if (a.op === 'fill') {
    // An unknown list offers nothing to pick from, and a mapped item stays shown as it is.
    if (p.items === null)
      return (
        <span className="browser-rec-edits">
          <select className="browser-rec-input" aria-label={`Vault item for step ${n} (${FILL_FIELD_LABELS[a.field]})`} disabled value="">
            <option value="">{p.problem ?? 'Reading the vault…'}</option>
          </select>
        </span>
      )
    const options = pickerOptions(a.field as VaultFillField, a.item, p.items, p.agent)
    return (
      <span className="browser-rec-edits">
        <select
          className="browser-rec-input"
          aria-label={`Vault item for step ${n} (${FILL_FIELD_LABELS[a.field]})`}
          value={a.item !== null && options.some((o) => o.id === a.item) ? a.item : ''}
          onChange={(e) => change(setItem(steps, index, e.target.value))}
        >
          <option value="">Pick a vault item</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.stale ? `${o.label} (not granted to this agent)` : o.label}
            </option>
          ))}
        </select>
      </span>
    )
  }
  if (a.op === 'grab') {
    return (
      <span className="browser-rec-edits">
        <CommitInput
          label={`Name for grab step ${n}`}
          value={a.name}
          error={(text) => grabNameError(steps, index, text)}
          onCommit={(text) => change(renameGrab(steps, index, text))}
        />
      </span>
    )
  }
  return null
}

// A name typed freely and kept when it is valid; a half-typed one never reaches the recording.
export function CommitInput(p: { label: string; value: string; error(text: string): string | null; onCommit(text: string): void }) {
  const [text, setText] = useState(p.value)
  useEffect(() => setText(p.value), [p.value])
  // A blank ask label means "the default", which the model picks, so it is never an error.
  const problem = text === p.value ? null : p.error(text)
  const commit = (): void => {
    if (text === p.value) return
    if (problem) setText(p.value)
    else p.onCommit(text)
  }
  return (
    <span className="browser-rec-commit">
      <input
        className="browser-rec-input"
        aria-label={p.label}
        value={text}
        aria-invalid={problem ? true : undefined}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
      {problem && <span className="browser-rec-blocker">{problem}</span>}
    </span>
  )
}
