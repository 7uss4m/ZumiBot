import { useCallback, useEffect, useRef, useState } from 'react'
import type { PickCard } from '@zumibot/shared/picks'
import type { ChatMeta } from '@zumibot/shared/types'
import { api } from './api'
import { errorMessage } from './errors'

export interface PickCardsState {
  cards: PickCard[]
  error: string | null
  reload: () => void
}

/**
 * The Changes panel's UI changes: read when it opens, on `picks:changed` for this chat, and when the chat stops running
 * (as `useGitChanges` does). The last answer stays shown while a new one loads, and a failed read keeps it.
 */
export function usePickCards(chat: ChatMeta): PickCardsState {
  const [cards, setCards] = useState<PickCard[]>([])
  const [error, setError] = useState<string | null>(null)
  const seq = useRef(0)
  const chatId = chat.id

  const load = useCallback((): void => {
    const mine = ++seq.current // an older answer must not overwrite a newer one
    api.picks.list(chatId).then(
      (list) => {
        if (mine !== seq.current) return
        setCards(list)
        setError(null)
      },
      (e: unknown) => {
        if (mine === seq.current) setError(errorMessage(e))
      }
    )
  }, [chatId])

  useEffect(() => {
    load()
    const off = api.picks.onChanged((e) => {
      if (e.chatId === chatId) load()
    })
    return () => {
      off()
      seq.current++ // the panel is gone or on another chat: its answer is not wanted
    }
  }, [chatId, load])

  // A turn that just ended may have sent the pick's message or finished its after-shot.
  const wasRunning = useRef(chat.inFlight)
  useEffect(() => {
    if (wasRunning.current && !chat.inFlight) load()
    wasRunning.current = chat.inFlight
  }, [chat.inFlight, load])

  return { cards, error, reload: load }
}
