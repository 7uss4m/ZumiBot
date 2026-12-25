import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import type { GuestMe } from '@zumibot/shared/invite'
import type { ConnectionStatus } from '@zumibot/shared/types'
import { ConnectionBar } from '../components/ConnectionBar'
import type { GuestApi } from '../net/guestApi'
import type { ApprovalReply } from '../state/approvals'
import { createGate, isNotConnected } from '../state/resync'
import { emptyGuest, expiresLabel, guestReducer } from '../state/guest'
import { SnowLayer } from '../components/SnowLayer'
import { GuestComposer } from './GuestComposer'
import { GuestMessages } from './GuestMessages'

const ENDED_TEXT = 'This invite has ended'
const CLOCK_MS = 30_000

function useNow(): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), CLOCK_MS)
    return () => clearInterval(t)
  }, [])
  return now
}

export function GuestApp({ api }: { api: GuestApi }) {
  const [state, dispatch] = useReducer(guestReducer, emptyGuest)
  const [me, setMe] = useState<GuestMe | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  const [status, setStatus] = useState<ConnectionStatus>(api.status())
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const gate = useRef(createGate())
  const now = useNow()

  // A refused call says why the guest cannot go on; the invite ending says it for the whole page.
  const fail = useCallback(
    (e: unknown): void => {
      if (isNotConnected(e)) return
      const text = e instanceof Error ? e.message : String(e)
      if (text === ENDED_TEXT) dispatch({ kind: 'ended' })
      else setError(text)
    },
    [dispatch]
  )

  const loadChats = useCallback((): void => {
    api.chats().then((chats) => dispatch({ kind: 'chats', chats }), fail)
  }, [api, fail])

  useEffect(() => {
    let wasUp = false
    let haveMe = false
    const loadMe = (): void => {
      api.me().then((m) => {
        haveMe = true
        setMe(m)
      }, fail)
    }
    const offs = [
      api.onPush((push) => dispatch({ kind: 'push', push })),
      api.onEnded(() => dispatch({ kind: 'ended' })),
      api.onStatus((s) => {
        setStatus(s)
        if (s !== 'connected') return
        // Back after a drop: what was missed is read again.
        if (wasUp) {
          loadChats()
          if (!haveMe) loadMe()
          dispatch({ kind: 'resync' })
        }
        wasUp = true
      })
    ]
    // The socket may have opened before this effect ran (a fast link): that open is not heard, so the status is read now.
    if (api.status() === 'connected') {
      wasUp = true
      setStatus('connected')
    }
    loadMe()
    loadChats()
    return () => offs.forEach((off) => off())
  }, [api, fail, loadChats])

  // A chat scope has the one chat; an agent scope shows the one picked, else the newest.
  const active = picked !== null && state.chats.some((c) => c.id === picked) ? picked : (state.chats[0]?.id ?? null)
  const chat = state.chats.find((c) => c.id === active) ?? null
  const slot = active !== null ? state.views[active] : undefined

  // The open chat's items load once, and again when a push did not fit or the socket came back.
  useEffect(() => {
    if (active === null) return
    if (slot !== undefined && (slot.sync.loading || !(slot.reload || (!slot.loaded && !slot.error)))) return
    const request = gate.current.next(active)
    dispatch({ kind: 'loadStart', chatId: active })
    api.items(active).then(
      (page) => {
        if (gate.current.isCurrent(request, active)) dispatch({ kind: 'loaded', chatId: active, page })
      },
      (e: unknown) => {
        if (gate.current.isCurrent(request, active)) dispatch({ kind: 'loadFailed', chatId: active })
        fail(e)
      }
    )
  }, [api, active, slot, fail])

  const loadOlder = useCallback((): void => {
    if (active === null || loadingOlder) return
    const first = slot?.view.items[0]
    if (!first || !slot.view.start) return
    setLoadingOlder(true)
    api
      .items(active, first.id)
      .then((page) => dispatch({ kind: 'older', chatId: active, page, before: first.id }), fail)
      .finally(() => setLoadingOlder(false))
  }, [api, active, slot, loadingOlder, fail])

  const send = (text: string): void => {
    if (active === null) return
    setError(null)
    // Settles when the turn ends, like the owner's send: a failure that comes at once is shown, the reply arrives as a push.
    api.send(active, text).catch(fail)
  }

  const answer = (requestId: string, reply: ApprovalReply): void => {
    if (active === null) return
    setError(null)
    // A guest's cards are the question and the plan; a plain allow/deny string never comes from them.
    if (typeof reply === 'string') return
    if ('answers' in reply) api.answerQuestions(active, requestId, reply.answers).catch(fail)
    else if ('plan' in reply) api.answerPlan(active, requestId, reply.plan.approve, reply.plan.feedback).catch(fail)
  }

  const newChat = (): void => {
    if (creating) return
    setCreating(true)
    setError(null)
    api
      .newChat()
      .then((c) => {
        dispatch({ kind: 'push', push: { chatId: c.id, kind: 'chat', chat: c } })
        setPicked(c.id)
      }, fail)
      .finally(() => setCreating(false))
  }

  if (state.ended) {
    return (
      <div className="guest-ended" data-testid="guest-ended" role="alert">
        <h1>This invite has ended.</h1>
      </div>
    )
  }

  const agentScope = me?.scope === 'agent'
  const running = chat?.running ?? false
  const view = slot?.view
  const connected = status === 'connected'

  return (
    <div className="guest-app">
      <SnowLayer />
      <header className="guest-head">
        <div className="guest-title" dir="auto">
          {me?.title ?? ''}
        </div>
        {me !== null && (
          <div className="guest-sub" data-testid="guest-sub">
            You are chatting as <strong dir="auto">{me.guestName}</strong> · {expiresLabel(me.expiresAt, now)}
          </div>
        )}
      </header>
      {!connected && <ConnectionBar />}
      {error !== null && (
        <div className="guest-error" role="alert" data-testid="guest-error">
          <span>{error}</span>
          <button type="button" className="guest-error-x" aria-label="Dismiss" onClick={() => setError(null)}>
            ×
          </button>
        </div>
      )}
      <div className="guest-body">
        {agentScope && (
          <nav className="guest-chats" aria-label="Your chats">
            <button
              type="button"
              className="btn primary guest-new"
              data-testid="guest-new-chat"
              disabled={creating || !connected}
              onClick={newChat}
            >
              New chat
            </button>
            <ul>
              {state.chats.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    className={c.id === active ? 'guest-chat-row active' : 'guest-chat-row'}
                    aria-current={c.id === active ? 'true' : undefined}
                    dir="auto"
                    onClick={() => setPicked(c.id)}
                  >
                    {c.title === '' ? 'New chat' : c.title}
                    {c.running && <span className="guest-run-dot" aria-label="Replying" />}
                  </button>
                </li>
              ))}
            </ul>
          </nav>
        )}
        <main className="guest-main">
          {active !== null && chat !== null && me !== null ? (
            <>
              <GuestMessages
                items={view?.items ?? []}
                streaming={view?.streaming ?? ''}
                running={running}
                waiting={slot?.waiting ?? false}
                loading={view === undefined || (view.start === null && !slot?.error)}
                hasOlder={(view?.start ?? 0) > 0}
                onLoadOlder={loadOlder}
                me={me.guestName}
                allowPlans={me.allowPlans}
                onAnswer={answer}
                empty={<div className="guest-empty">Say hello to start.</div>}
              />
              <GuestComposer running={running} connected={connected} onSend={send} onStop={() => void api.stop(active).catch(fail)} />
            </>
          ) : (
            <div className="guest-empty guest-blank">
              {me === null ? null : agentScope ? 'Start a chat to begin.' : 'This chat is not available.'}
            </div>
          )}
        </main>
      </div>
    </div>
  )
}
