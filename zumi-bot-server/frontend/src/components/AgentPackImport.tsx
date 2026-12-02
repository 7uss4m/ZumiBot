import { useEffect, useMemo, useRef, useState } from 'react'
import type { InstallResult } from '@zumibot/shared/agentPack'
import { displayName } from '@zumibot/shared/frontmatter'
import { installBlockers, withAgentInstall, withWorkflowInstall, type PackChoices, type PackReview } from '@zumibot/shared/agentPackReview'
import { api } from '../api'
import { nextTrapIndex } from '../net/folderPicker'
import { PackUploadError, packError, stagePack } from '../net/agentPacks'
import { IMPORT_TEXT, agentsInOrder, cascadeNote, nameRefused, setRoutine, type Toggled } from '../state/agentPackImport'
import { AgentSection } from './AgentPackImportAgent'
import { AutomationSection, Pickers, SkillSection } from './AgentPackImportItems'

interface Props {
  /** The `.zumipack` the user chose or dropped. */
  file: File
  /** The dialog was closed (Cancel, Esc, the backdrop) or failed to start: the staged pack, if any, has been dropped. */
  onClose: () => void
  /** The install succeeded: the staged pack is gone and the dialog is done. */
  onInstalled: (r: Extract<InstallResult, { ok: true }>) => void
}

// No `select`: the pickers are `SearchSelect` buttons, whose open menu is portalled out of the dialog and owns Esc and Tab while it is open.
const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), summary'
const menuOpen = (): boolean => document.querySelector('.search-select-menu') !== null

type Stage = { phase: 'staging' } | { phase: 'failed'; message: string } | { phase: 'review'; review: PackReview }

/**
 * Import agent pack: stages the file on the server, then shows everything in it that will run or apply, with a tick for each risky
 * part, before anything is written. Install stays disabled while `installBlockers` has a reason. Closing drops the staged pack.
 */
export function AgentPackImport({ file, onClose, onInstalled }: Props) {
  const [stage, setStage] = useState<Stage>({ phase: 'staging' })
  const [choices, setChoices] = useState<PackChoices | null>(null)
  const [cascade, setCascade] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dialog = useRef<HTMLDivElement>(null)
  // The staged token, kept for the unmount: a pack still staged when the dialog goes away is dropped there.
  const token = useRef<string | null>(null)
  const closed = useRef(false)
  // A folder pick or a picker's menu is open on top: it owns Esc and Tab.
  const picking = useRef(false)

  useEffect(() => {
    let live = true
    stagePack(file).then(
      (r) => {
        if (!live) {
          // Closed while uploading: nothing keeps this pack.
          api.packs.discard(r.token).catch(() => {})
          return
        }
        token.current = r.token
        setChoices(r.defaults)
        setStage({ phase: 'review', review: r })
      },
      (e: unknown) =>
        live && setStage({ phase: 'failed', message: e instanceof PackUploadError ? e.message : packError(500, null, 'upload') })
    )
    return () => {
      live = false
    }
  }, [file])

  // Dropped on the way out, whatever way that is, unless the install already used it up.
  const installed = useRef(false)
  useEffect(
    () => () => {
      if (token.current !== null && !installed.current) api.packs.discard(token.current).catch(() => {})
    },
    []
  )

  const review = stage.phase === 'review' ? stage.review : null
  const blockers = useMemo(() => (review && choices ? installBlockers(review, choices) : []), [review, choices])

  const close = (): void => {
    if (busy || closed.current) return
    closed.current = true
    onClose()
  }

  const install = (): void => {
    if (!review || !choices || busy || blockers.length > 0) return
    setBusy(true)
    setError(null)
    api.packs.install(review.token, choices).then(
      (r) => {
        if (!r.ok) {
          setBusy(false)
          setError(packError(422, r.error, 'install'))
          return
        }
        installed.current = true
        onInstalled(r)
      },
      () => {
        setBusy(false)
        setError(packError(null, null, 'install'))
      }
    )
  }

  const latest = useRef({ close, install })
  latest.current = { close, install }
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.isComposing || picking.current || menuOpen()) return
      if (e.key === 'Escape') {
        e.preventDefault()
        latest.current.close()
      } else if (e.key === 'Tab') {
        const els = Array.from(dialog.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
        const to = nextTrapIndex(els.length, els.indexOf(document.activeElement as HTMLElement), e.shiftKey)
        if (to !== null) {
          e.preventDefault()
          els[to].focus()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    dialog.current?.querySelector<HTMLElement>('[data-testid="import-cancel"]')?.focus()
  }, [])

  const update = (next: (c: PackChoices) => PackChoices): void => {
    setCascade(null)
    setChoices((c) => (c ? next(c) : c))
  }

  // Unticking one thing can untick others that need it; the box says which, so nothing changes unseen.
  const tick = (t: Toggled, on: boolean): void => {
    if (!review || !choices) return
    const next =
      t.kind === 'agent'
        ? withAgentInstall(review, choices, t.id, on)
        : t.kind === 'workflow'
          ? withWorkflowInstall(review, choices, t.id, on)
          : setRoutine(choices, t.id, on)
    setCascade(on ? null : cascadeNote(review, choices, next, t))
    setChoices(next)
  }

  const shownError = stage.phase === 'failed' ? stage.message : error

  return (
    <div className="modal-backdrop export-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        ref={dialog}
        tabIndex={-1}
        className="modal pack-export-dialog pack-import-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pack-import-title"
        aria-describedby={review ? 'pack-import-banner' : undefined}
        aria-busy={busy || stage.phase === 'staging'}
        data-testid="pack-import-dialog"
      >
        <h2 id="pack-import-title" className="modal-title">
          Import agent pack
        </h2>
        {review && (
          <div className="pack-intro" dir="auto">
            <strong className="pack-intro-name">{review.name}</strong>
            {review.description !== '' && <p className="pack-intro-desc">{review.description}</p>}
          </div>
        )}
        {review && (
          <div id="pack-import-banner" className="pack-banner" data-testid="pack-import-banner">
            <p>{IMPORT_TEXT.banner}</p>
            {review.skills.length > 0 && <p data-testid="pack-import-skills-note">{IMPORT_TEXT.skills}</p>}
          </div>
        )}

        <div className="pack-body">
          {stage.phase === 'staging' && <p className="clone-hint">Reading the pack…</p>}
          {review && choices && (
            <>
              <section className="pack-group" aria-label="Agents">
                <h3 className="pack-heading">Agents</h3>
                {agentsInOrder(review).map((a) => (
                  <AgentSection
                    key={a.packName}
                    a={a}
                    isMain={a.packName === review.main}
                    c={choices}
                    busy={busy}
                    nameBad={nameRefused(blockers, choices.agents[a.packName]?.name ?? '')}
                    onTick={(id, on) => tick({ kind: 'agent', id }, on)}
                    onChoices={update}
                  />
                ))}
              </section>
              {review.skills.length > 0 && (
                <section className="pack-group" aria-label="Skills">
                  <h3 className="pack-heading">Skills</h3>
                  {review.skills.map((s) => (
                    <SkillSection key={s.name} s={s} c={choices} busy={busy} update={update} />
                  ))}
                </section>
              )}
              {review.workflows.length > 0 && (
                <section className="pack-group" aria-label="Workflows">
                  <h3 className="pack-heading">Workflows</h3>
                  <p className="pack-sub">{IMPORT_TEXT.automations}</p>
                  {review.workflows.map((w) => (
                    <AutomationSection
                      key={w.id}
                      kind="workflow"
                      w={w}
                      review={review}
                      c={choices}
                      busy={busy}
                      update={update}
                      onTick={(id, on) => tick({ kind: 'workflow', id }, on)}
                    />
                  ))}
                </section>
              )}
              {review.routines.length > 0 && (
                <section className="pack-group" aria-label="Routines">
                  <h3 className="pack-heading">Routines</h3>
                  {review.workflows.length === 0 && <p className="pack-sub">{IMPORT_TEXT.automations}</p>}
                  {review.routines.map((r) => (
                    <AutomationSection
                      key={r.id}
                      kind="routine"
                      w={r}
                      review={review}
                      c={choices}
                      busy={busy}
                      update={update}
                      onTick={(id, on) => tick({ kind: 'routine', id }, on)}
                    />
                  ))}
                </section>
              )}
              <Pickers
                review={review}
                c={choices}
                busy={busy}
                update={update}
                onPicking={(on) => {
                  picking.current = on
                }}
              />
            </>
          )}
        </div>

        {/* These stay mounted and only their text changes, so a screen reader announces each change once instead of the whole box again. */}
        <div className="pack-alerts">
          <p className="pack-note" role="status" data-testid="import-cascade">
            {cascade}
          </p>
          <div className="pack-blockers" role="status" data-testid="import-blockers">
            {blockers.length > 0 && (
              <ul className="pack-list">
                {blockers.map((b, i) => (
                  <li key={`${i}:${b}`} className="pack-flag">
                    {b}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        <p className="clone-error pack-install-error" role="alert" data-testid="import-error">
          {shownError}
        </p>
        <div className="modal-buttons clone-buttons">
          <span className="modal-spacer" />
          <button type="button" className="btn" data-testid="import-cancel" disabled={busy} onClick={close}>
            {stage.phase === 'failed' ? 'Close' : 'Cancel'}
          </button>
          <button
            type="button"
            className="btn primary"
            data-testid="import-install"
            disabled={busy || review === null || blockers.length > 0}
            onClick={install}
          >
            {busy ? 'Installing…' : 'Install'}
          </button>
        </div>
      </div>
    </div>
  )
}
