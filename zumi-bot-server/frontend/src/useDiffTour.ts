import { useCallback, useEffect, useRef, useState } from 'react'
import type { TourView } from '@zumibot/shared/diffTour'
import type { GitDiffScope } from '@zumibot/shared/types'
import { api } from './api'
import { errorMessage } from './errors'
import { useOnReconnect } from './useConnected'

export interface DiffTourState {
  /** null until the server has answered for this chat and scope. */
  view: TourView | null
  /** A call that failed before a run could start or end (offline, the agent is working). */
  error: string | null
  start: () => void
  cancel: () => void
}

/**
 * One chat's tour of one scope. Read when the panel opens, on `chats:tour`, after a reconnect and with every answer of the
 * changes list (`version`), which is when the code may have moved on. Reading costs nothing: only `start` makes a tour.
 */
export function useDiffTour(chatId: string, scope: GitDiffScope, version: number): DiffTourState {
  const [got, setGot] = useState<{ chatId: string; view: TourView } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const seq = useRef(0)

  const load = useCallback((): void => {
    const mine = ++seq.current // an older answer must not overwrite a newer one
    api.chats.tour(chatId, scope).then(
      (view) => {
        if (mine === seq.current) setGot({ chatId, view })
      },
      () => {} // the last view stays; the list above says when the server can't be reached
    )
  }, [chatId, scope])

  useEffect(() => {
    load()
    return () => {
      seq.current++
    }
  }, [load, version])
  useEffect(() => setError(null), [chatId, scope])
  useEffect(() => api.chats.onTour((e) => e.chatId === chatId && load()), [chatId, load])
  useOnReconnect(load)

  const call = (run: Promise<void>): void => {
    setError(null)
    run.then(load, (e: unknown) => setError(errorMessage(e)))
  }
  return {
    // An answer for another chat or scope is never shown, not even for the moment before the next one lands.
    view: got !== null && got.chatId === chatId && got.view.scope === scope ? got.view : null,
    error,
    start: () => call(api.chats.tourStart(chatId, scope)),
    cancel: () => call(api.chats.tourCancel(chatId))
  }
}
