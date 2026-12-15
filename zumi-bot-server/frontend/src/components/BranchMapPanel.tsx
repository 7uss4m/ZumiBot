import { useEffect, useMemo, useState } from 'react'
import type { BranchNode, BranchTree, ChatMeta } from '@zumibot/shared/types'
import { api } from '../api'
import { branchCount, branchRows, nodeTag, toggleCompare } from '../state/branchMap'
import { BranchCompareDialog } from './BranchCompareDialog'
import { SideBackButton } from './SidePanelMenu'

interface Props {
  chat: ChatMeta
  /** Changes when the chat's items or the chat list change, so the map reads again. */
  refreshKey: string
  connected: boolean
  /** Opens the node's chat and shows its versions; rejects with the reason (a running reply refuses a switch). */
  onJump: (node: BranchNode) => Promise<void>
  onBack: () => void
  onClose: () => void
}

type Load = { state: 'loading' } | { state: 'failed' } | { state: 'ok'; tree: BranchTree }

const when = (ms: number): string => new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

/** The chat family's forks and message versions as a small tree: click to go there, tick two to compare. */
export function BranchMapPanel({ chat, refreshKey, connected, onJump, onBack, onClose }: Props) {
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  const [retry, setRetry] = useState(0)
  const [picked, setPicked] = useState<string[]>([])
  const [comparing, setComparing] = useState<[BranchNode, BranchNode] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!connected) return
    let stop = false
    api.chats.branchTree(chat.id).then(
      (tree) => {
        if (stop) return
        setLoad({ state: 'ok', tree })
        // A pick whose branch is gone (a deleted fork) drops out.
        setPicked((p) => p.filter((k) => tree.nodes.some((n) => n.key === k)))
      },
      () => {
        if (!stop) setLoad((prev) => (prev.state === 'ok' ? prev : { state: 'failed' }))
      }
    )
    return () => {
      stop = true
    }
  }, [chat.id, refreshKey, retry, connected])

  const rows = useMemo(() => (load.state === 'ok' ? branchRows(load.tree) : []), [load])
  const count = load.state === 'ok' ? branchCount(load.tree) : 0

  const jump = (n: BranchNode): void => {
    if (busy) return
    setBusy(n.key)
    setError(null)
    onJump(n).then(
      () => {
        setBusy(null)
        setRetry((r) => r + 1)
      },
      (e: unknown) => {
        setBusy(null)
        setError(e instanceof Error ? e.message : 'Could not show that branch.')
      }
    )
  }

  const compare = (): void => {
    if (load.state !== 'ok' || picked.length !== 2) return
    const [a, b] = picked.map((k) => load.tree.nodes.find((n) => n.key === k))
    if (a && b) setComparing([a, b])
  }

  return (
    <aside className="files-panel side-panel branch-panel" data-testid="branch-panel" aria-label="Branches">
      <header className="files-head">
        <span className="side-head-title">
          <SideBackButton onBack={onBack} />
          <span className="files-title">Branches</span>
        </span>
        <button type="button" className="icon-btn" data-testid="branch-close" aria-label="Close branches" onClick={onClose}>
          ✕
        </button>
      </header>
      <div className="side-list branch-list">
        {load.state === 'loading' && <div className="file-note">Loading…</div>}
        {load.state === 'failed' && (
          <div className="file-note" role="alert">
            Couldn't load this chat's branches.{' '}
            <button type="button" className="btn small" data-testid="branch-retry" onClick={() => setRetry((n) => n + 1)}>
              Retry
            </button>
          </div>
        )}
        {load.state === 'ok' && (
          <>
            <div className="branch-bar">
              <span className="branch-note" data-testid="branch-count">
                {count <= 1 ? 'No branches yet. Edit, Resend or Fork a message to make one.' : `${count} branches`}
              </span>
              {count > 1 && (
                <button
                  type="button"
                  className="btn small"
                  data-testid="branch-compare"
                  disabled={picked.length !== 2}
                  data-tip={picked.length === 2 ? 'Compare the two ticked branches' : 'Tick two branches to compare them'}
                  onClick={compare}
                >
                  Compare{picked.length > 0 ? ` (${picked.length}/2)` : ''}
                </button>
              )}
            </div>
            {error !== null && (
              <div className="file-note branch-error" role="alert" data-testid="branch-error">
                {error}
              </div>
            )}
            <ul className="branch-tree" role="tree" aria-label="Branches of this chat">
              {rows.map((r) => {
                const n = r.node
                const isPicked = picked.includes(n.key)
                // This chat's own node: already open, and showing its versions is what its version rows are for.
                const here = r.focus || (n.kind === 'chat' && n.chatId === chat.id)
                return (
                  <li
                    key={n.key}
                    role="treeitem"
                    aria-level={r.depth + 1}
                    aria-current={r.focus ? 'location' : undefined}
                    className={`branch-row${r.onPath ? ' on-path' : ''}${r.focus ? ' focus' : ''}`}
                    data-testid="branch-row"
                    data-key={n.key}
                  >
                    {r.rails.map((on, i) => (
                      <span key={i} className={`branch-rail${on ? ' on' : ''}`} aria-hidden="true" />
                    ))}
                    {r.depth > 0 && <span className={`branch-elbow${r.last ? ' last' : ''}`} aria-hidden="true" />}
                    <span className={`branch-dot ${n.kind}`} aria-hidden="true" />
                    <button
                      type="button"
                      className="branch-go"
                      data-testid="branch-go"
                      disabled={busy !== null || here}
                      data-tip={here ? 'You are here' : `${n.kind === 'chat' ? 'Open this chat' : 'Show this version'} · ${when(n.at)}`}
                      onClick={() => jump(n)}
                    >
                      <span className={`branch-tag ${n.kind}`}>{nodeTag(n)}</span>
                      <span className="branch-label" dir="auto">
                        {n.label}
                      </span>
                      {n.archived && <span className="branch-chip">Archived</span>}
                      {r.focus && <span className="branch-chip here">Here</span>}
                      {busy === n.key && <span className="branch-chip">…</span>}
                    </button>
                    {count > 1 && (
                      <input
                        type="checkbox"
                        className="branch-pick"
                        data-testid="branch-pick"
                        aria-label={`Compare ${nodeTag(n)} ${n.label}`}
                        checked={isPicked}
                        onChange={() => setPicked((p) => toggleCompare(p, n.key))}
                      />
                    )}
                  </li>
                )
              })}
            </ul>
          </>
        )}
      </div>
      {comparing && <BranchCompareDialog left={comparing[0]} right={comparing[1]} onClose={() => setComparing(null)} />}
    </aside>
  )
}
