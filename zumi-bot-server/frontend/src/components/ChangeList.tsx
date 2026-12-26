import { useState, type ReactElement } from 'react'
import { canDiscard, discardAsk, type ChangeGroup, type ChangeRow } from '../state/commitBox'
import { splitPath } from '../state/filesPanel'
import { KIND, pathLine } from '../state/gitChanges'
import { draftCount } from '../state/reviewDraft'
import { ConfirmDialog } from './ConfirmDialog'
import { OpenInEditor } from './OpenInEditor'

/** "+12 −3" in green and red; nothing for a file with no counts (binary, or an untracked file not read). */
export function Counts({ added, removed }: { added: number | null; removed: number | null }) {
  if (added === null && removed === null) return null
  return (
    <span className="change-lines" data-testid="change-lines">
      {added !== null && added > 0 && <span className="change-add">+{added}</span>}
      {removed !== null && removed > 0 && <span className="change-del">−{removed}</span>}
    </span>
  )
}

const GLYPHS = {
  stage: 'M8 3v10M3 8h10',
  unstage: 'M3 8h10',
  discard: 'M3 6.5h6.5a3.5 3.5 0 0 1 0 7H6M3 6.5l3-3M3 6.5l3 3'
}

function Action({ act, label, disabled, onClick }: { act: keyof typeof GLYPHS; label: string; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className="change-action"
      data-testid={`change-${act}`}
      aria-label={label}
      data-tip={label}
      disabled={disabled}
      onClick={onClick}
    >
      <svg
        className="glyph"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d={GLYPHS[act]} />
      </svg>
    </button>
  )
}

export interface ChangeActs {
  /** null: the whole group, files past the list's cap included. */
  stage: (paths: string[] | null) => void
  unstage: (paths: string[] | null) => void
  discard: (paths: string[]) => void
}

const pathsOf = (rows: readonly ChangeRow[]): string[] => rows.map((r) => r.file.path)

/** The changed files. With `groups` they sit under Merge, Staged and Changes with their actions; else `rows` is a plain list. */
export function ChangeList({
  groups,
  rows,
  shown,
  top,
  comments,
  acting,
  acts,
  onPick
}: {
  groups: readonly ChangeGroup[] | null
  rows: readonly ChangeRow[]
  shown: string | null
  top: string
  /** Review comments waiting on a file. */
  comments: (path: string) => number
  acting: boolean
  acts: ChangeActs
  onPick: (row: ChangeRow) => void
}) {
  const [discarding, setDiscarding] = useState<ChangeRow[] | null>(null)
  // Staging a conflicted file tells git it is resolved, markers and all.
  const [resolving, setResolving] = useState<ChangeRow | null>(null)

  const actions = (r: ChangeRow): ReactElement | null => {
    const { path } = r.file
    if (groups === null) return null
    if (r.area === 'index') return <Action act="unstage" label="Unstage changes" disabled={acting} onClick={() => acts.unstage([path])} />
    return (
      <>
        {canDiscard(r) && (
          <Action
            act="discard"
            label={r.kind === 'untracked' ? 'Delete file' : 'Discard changes'}
            disabled={acting}
            onClick={() => setDiscarding([r])}
          />
        )}
        <Action
          act="stage"
          label={r.area === null ? 'Stage as resolved' : 'Stage changes'}
          disabled={acting}
          onClick={() => (r.area === null ? setResolving(r) : acts.stage([path]))}
        />
      </>
    )
  }
  const row = (r: ChangeRow): ReactElement => {
    const { file } = r
    const { name, dir } = splitPath(file.path)
    const kind = KIND[r.kind]
    const mine = comments(file.path)
    return (
      <div key={r.key} className="change-row-wrap">
        <button
          type="button"
          className={r.key === shown ? 'file-row on' : 'file-row'}
          data-testid="change-row"
          data-path={file.path}
          data-kind={r.kind}
          data-area={r.area ?? undefined}
          data-tip={`${kind.label}: ${pathLine(file)}`}
          onClick={() => onPick(r)}
        >
          <span className="change-kind" data-kind={r.kind} aria-label={kind.label}>
            {kind.letter}
          </span>
          <span className={r.kind === 'deleted' ? 'file-name change-gone' : 'file-name'}>{name}</span>
          {dir !== '' && <span className="file-dir">{dir}</span>}
          {mine > 0 && (
            <span className="review-dot" data-testid="review-dot" data-tip={draftCount(mine)}>
              {mine}
            </span>
          )}
          <Counts added={r.added} removed={r.removed} />
        </button>
        <span className="change-row-actions">
          {r.kind !== 'deleted' && <OpenInEditor path={file.path} cwd={top} className="change-action" />}
          {actions(r)}
        </span>
      </div>
    )
  }
  const ask = discarding && discardAsk(discarding)
  return (
    <>
      {groups === null
        ? rows.map(row)
        : groups.map((g) => {
            const able = g.rows.filter(canDiscard)
            return (
              <section key={g.id} className="change-group" data-testid={`change-group-${g.id}`} aria-label={g.label}>
                <div className="change-group-head">
                  <span className="change-group-label">{g.label}</span>
                  <span className="change-group-actions">
                    {g.id === 'index' && (
                      <Action act="unstage" label="Unstage all changes" disabled={acting} onClick={() => acts.unstage(null)} />
                    )}
                    {g.id === 'work' && (
                      <>
                        {able.length > 0 && (
                          <Action act="discard" label="Discard all changes" disabled={acting} onClick={() => setDiscarding(able)} />
                        )}
                        <Action act="stage" label="Stage all changes" disabled={acting} onClick={() => acts.stage(null)} />
                      </>
                    )}
                  </span>
                  <span className="change-group-count" data-testid="change-group-count">
                    {g.rows.length}
                  </span>
                </div>
                {g.rows.map(row)}
              </section>
            )
          })}
      {discarding && ask && (
        <ConfirmDialog
          title={ask.title}
          message={ask.message}
          buttons={[
            { label: 'Cancel', value: 'cancel' },
            { label: ask.confirm, value: 'discard', danger: true }
          ]}
          onResolve={(v) => {
            setDiscarding(null)
            if (v === 'discard') acts.discard(pathsOf(discarding))
          }}
        />
      )}
      {resolving && (
        <ConfirmDialog
          title={`Stage ${splitPath(resolving.file.path).name} as resolved?`}
          message="Git then takes this file as merged. Check that no conflict markers are left in it."
          buttons={[
            { label: 'Cancel', value: 'cancel' },
            { label: 'Stage', value: 'stage' }
          ]}
          onResolve={(v) => {
            setResolving(null)
            if (v === 'stage') acts.stage([resolving.file.path])
          }}
        />
      )}
    </>
  )
}
