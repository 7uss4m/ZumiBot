import { useContext, useEffect, useMemo, useState } from 'react'
import { checkLabel } from '@zumibot/shared/chatCheck'
import type { ProofManifest } from '@zumibot/shared/proof'
import { statusOf, type TodoItem } from '@zumibot/shared/todos'
import type { ChatMeta } from '@zumibot/shared/types'
import { api } from '../api'
import { proofUrls, proofView } from '../state/proof'
import { CardSection } from './CardSection'
import { ProofPanel } from './ProofPanel'
import { TodoCardEnvContext } from './TodoCard'

/** The card's "Record proof" switch, and the clip its agent filmed (docs/architecture/proof-reel.md). */
export function CardProof({
  item,
  host,
  chat,
  waiting,
  busy,
  run
}: {
  item: TodoItem
  host: string | undefined
  chat: ChatMeta | undefined
  waiting: boolean
  busy: boolean
  run: (what: () => Promise<unknown>) => Promise<boolean>
}) {
  const edits = useContext(TodoCardEnvContext)?.edits
  const { proof } = item
  const status = statusOf(item)
  const finished = item.task !== undefined && (status === 'review' || status === 'done')
  const [canRecord, setCanRecord] = useState(false)
  const [loaded, setLoaded] = useState<{ id: string; manifest: ProofManifest } | null>(null)
  // Asked again when the card or its chat changes: a removed worktree or a move to another server takes the button away.
  const chatKey = `${chat?.cwd ?? ''} ${chat?.archivedAt ?? ''} ${chat?.teleport?.state ?? ''}`
  useEffect(() => {
    setCanRecord(false)
    if (!finished) return
    let live = true
    api.proof.canRecord(item.id).then(
      (yes) => live && setCanRecord(yes),
      () => {}
    )
    return () => {
      live = false
    }
  }, [item.id, finished, proof?.state, chatKey])
  const here = host !== undefined && proof?.host === host && proof.kind !== null
  const urls = useMemo(() => (here && proof ? proofUrls(item.id, proof) : null), [here, item.id, proof?.id, proof?.kind])
  useEffect(() => {
    if (!urls || !proof) return
    let live = true
    const { id } = proof
    fetch(urls.manifest)
      .then((r) => (r.ok ? (r.json() as Promise<ProofManifest>) : Promise.reject(new Error('missing'))))
      .then(
        (manifest) => live && setLoaded({ id, manifest }),
        // Without its sidecar the clip still plays; only the pointer and the skip marks are lost.
        () => live && setLoaded({ id, manifest: { v: 1, width: 16, height: 10, durationMs: proof.durationMs, pointer: [], skips: [] } })
      )
    return () => {
      live = false
    }
  }, [urls])
  if (host === undefined || item.removed !== null) return null
  const view = proofView(item, { host, canRecord })
  if (view.kind === 'off' && item.done !== null) return null
  const check = chat?.check ? checkLabel(chat.check, chat.checkState) : null
  return (
    <CardSection
      title="Proof"
      className="todo-card-proof"
      actions={
        <>
          {check && proof && (
            <span className="proof-check" data-tone={check.tone} data-testid="proof-check">
              {check.text}
            </span>
          )}
          <label className="proof-switch">
            <span>Record proof</span>
            <input
              type="checkbox"
              role="switch"
              className="switch"
              data-testid="proof-switch"
              checked={item.recordProof === true}
              onChange={(e) => {
                const on = e.target.checked
                edits?.setRecordProof(item, on)
              }}
            />
          </label>
        </>
      }
    >
      {view.kind === 'off' && <p className="todo-card-hint">When it is on, the agent films its finished change in its own browser.</p>}
      <ProofPanel
        view={view}
        proof={proof ?? null}
        urls={urls && loaded?.id === proof?.id && loaded ? { ...urls, manifest: loaded.manifest } : null}
        waiting={waiting}
        busy={busy}
        canApprove={status === 'review'}
        canSendBack={chat !== undefined && finished}
        canRecord={canRecord}
        onApprove={() => edits?.move(item, 'done')}
        onSendBack={(atMs, text) => run(() => api.proof.sendBack(item.id, proof!.id, Math.round(atMs), text))}
        onRecord={() => void run(() => api.proof.record(item.id))}
      />
    </CardSection>
  )
}
