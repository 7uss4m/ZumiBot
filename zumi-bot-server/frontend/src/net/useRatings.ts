import { useCallback, useEffect, useState } from 'react'
import type { ChatRating, Rating } from '@zumibot/shared/ratings'
import { api } from '../api'
import { withRating } from '../state/ratings'

const DEBOUNCE_MS = 300

/**
 * Reply ratings for the currently open chats: fetched on connect and whenever the tracked chat list changes, and
 * reloaded per chat (debounced) after `ratings:changed`. A failed fetch keeps the last list.
 */
export function useRatings(
  connected: boolean,
  chatIds: readonly (string | null | undefined)[]
): {
  byChat: Readonly<Record<string, readonly ChatRating[]>>
  rate(chatId: string, itemId: string, rating: Rating | null, note: string | null): Promise<void>
} {
  const [byChat, setByChat] = useState<Record<string, readonly ChatRating[]>>({})
  const key = [...new Set(chatIds.filter((id): id is string => Boolean(id)))].sort().join('\n')

  useEffect(() => {
    if (!connected || key === '') return
    const ids = key.split('\n')
    const tracked = new Set(ids)
    let live = true
    const seqs = new Map<string, number>()
    const timers = new Map<string, ReturnType<typeof setTimeout>>()

    const load = (chatId: string): void => {
      const mine = (seqs.get(chatId) ?? 0) + 1
      seqs.set(chatId, mine)
      api.ratings.list(chatId).then(
        (list) => {
          if (live && seqs.get(chatId) === mine) {
            setByChat((prev) => ({ ...prev, [chatId]: list }))
          }
        },
        () => {
          /* keep what is shown */
        }
      )
    }

    for (const id of ids) load(id)
    const off = api.ratings.onChanged((chatId) => {
      if (!tracked.has(chatId)) return
      const existing = timers.get(chatId)
      if (existing) clearTimeout(existing)
      timers.set(
        chatId,
        setTimeout(() => {
          timers.delete(chatId)
          load(chatId)
        }, DEBOUNCE_MS)
      )
    })

    return () => {
      live = false
      for (const t of timers.values()) clearTimeout(t)
      off()
    }
  }, [connected, key])

  const rate = useCallback(async (chatId: string, itemId: string, rating: Rating | null, note: string | null): Promise<void> => {
    const result = await api.ratings.set(chatId, itemId, rating, note)
    setByChat((prev) => ({ ...prev, [chatId]: withRating(prev[chatId] ?? [], itemId, result) }))
  }, [])

  return { byChat, rate }
}
