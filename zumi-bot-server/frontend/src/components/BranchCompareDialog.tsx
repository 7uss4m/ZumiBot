import { useEffect, useRef, useState } from 'react'
import { displayName } from '@zumibot/shared/frontmatter'
import type { BranchNode, ChatItem } from '@zumibot/shared/types'
import { withoutBoard } from '@zumibot/shared/whiteboard'
import { api } from '../api'
import { compareBranches, nodeTag, type CompareRow } from '../state/branchMap'

interface Props {
  left: BranchNode
  right: BranchNode
  onClose: () => void
}

type Load = { state: 'loading' } | { state: 'failed' } | { state: 'ok'; a: ChatItem[]; b: ChatItem[] }

function Side({ node, rows }: { node: BranchNode; rows: CompareRow[] }) {
  return (
    <section className="branch-col" aria-label={`${nodeTag(node)} ${node.label}`} data-testid="branch-col">
      <h3 className="branch-col-head" dir="auto">
        <span className={`branch-tag ${node.kind}`}>{nodeTag(node)}</span>
        <span className="branch-label">{node.label}</span>
      </h3>
      {rows.length === 0 && <p className="file-note">Nothing after the split.</p>}
      {rows.map((it) => (
        <div key={it.id} className={`branch-msg ${it.type}`}>
          <div className="branch-msg-who">{it.type === 'user' ? 'You' : it.agent ? displayName(it.agent) : 'Agent'}</div>
          <div className="branch-msg-text" dir="auto">
            {(it.type === 'user' ? withoutBoard(it.text) : it.text) || '(no text)'}
          </div>
        </div>
      ))}
    </section>
  )
}

/** Two branches side by side: what they share from the start folded into one line, then each one's messages. */
export function BranchCompareDialog({ left, right, onClose }: Props) {
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  const dialog = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose

  useEffect(() => {
    let stop = false
    Promise.all([api.chats.branchItems(left.chatId, left.path), api.chats.branchItems(right.chatId, right.path)]).then(
      ([a, b]) => !stop && setLoad({ state: 'ok', a, b }),
      () => !stop && setLoad({ state: 'failed' })
    )
    return () => {
      stop = true
    }
  }, [left, right])

  // Capture, so Esc closes the dialog and not the side panel under it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing) return
      e.preventDefault()
      e.stopPropagation()
      close.current()
    }
    window.addEventListener('keydown', onKey, true)
    dialog.current?.focus()
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const cmp = load.state === 'ok' ? compareBranches(load.a, load.b) : null

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialog}
        tabIndex={-1}
        className="modal branch-compare"
        role="dialog"
        aria-modal="true"
        aria-labelledby="branch-compare-title"
        data-testid="branch-compare-dialog"
      >
        <header className="branch-compare-head">
          <h2 id="branch-compare-title" className="modal-title">
            Compare branches
          </h2>
          <button type="button" className="icon-btn" aria-label="Close compare" data-testid="branch-compare-close" onClick={onClose}>
            ✕
          </button>
        </header>
        {load.state === 'loading' && <p className="file-note">Loading…</p>}
        {load.state === 'failed' && (
          <p className="file-note" role="alert">
            Couldn't load these branches. One may have been deleted or changed.
          </p>
        )}
        {cmp && (
          <>
            <p className="branch-shared" data-testid="branch-shared">
              {cmp.shared === 0
                ? 'These branches share no messages.'
                : `Both start with the same ${cmp.shared} message${cmp.shared === 1 ? '' : 's'}, then split.`}
            </p>
            <div className="branch-cols">
              <Side node={left} rows={cmp.left} />
              <Side node={right} rows={cmp.right} />
            </div>
          </>
        )}
      </div>
    </div>
  )
}
