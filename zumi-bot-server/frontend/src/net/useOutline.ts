import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { outlineRows, type OutlineRow } from '@zumibot/shared/outline'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import { api } from '../api'
import { createOutlineStore, joinRows, listReplaced, prefixStale, type OutlineState } from '../state/outline'

export const outlineStore = createOutlineStore({ fetch: (chatId, query) => api.chats.outline(chatId, query) })

export function useOutlineState<T>(pick: (s: OutlineState) => T): T {
  return useSyncExternalStore(outlineStore.subscribe, () => pick(outlineStore.getState()))
}

export interface Outline {
  /** Every row of the chat; null while they load. */
  rows: OutlineRow[] | null
  /** The rows the filter leaves; null while the server looks. */
  shown: OutlineRow[] | null
  items: readonly ChatItem[]
  start: number
  /** For MessageList; a new one per chat, so its list reports at once. */
  onReading: (itemId: string | null) => void
}

const NO_ITEMS: readonly ChatItem[] = []

/**
 * The outline of the chat whose side panel shows it (`chat` null: nobody looks, and nothing is asked or computed). The
 * reading place is left out, so the app does not redraw as the chat scrolls: the panel reads it from the store.
 */
export function useOutline(
  chat: ChatMeta | null,
  items: readonly ChatItem[] | undefined,
  start: number | null,
  connected: boolean
): Outline {
  const chatId = chat?.id ?? null
  const server = useOutlineState((s) => (s.chatId === chatId ? s.rows : null))
  const hits = useOutlineState((s) => (s.chatId === chatId ? s.hits : null))
  const query = useOutlineState((s) => (s.chatId === chatId ? s.query : ''))
  const held = chat !== null && items !== undefined && start !== null ? items : null
  const from = start ?? 0

  const loaded = useMemo(
    () => (chat && held ? outlineRows(held, chat, { start: from }) : []),
    [held, from, chat?.agentName, chat?.workflow, chat?.workflowTest]
  )
  const loadedHits = useMemo(
    () => (chat && held && query !== '' ? outlineRows(held, chat, { start: from, query }) : loaded),
    [loaded, query]
  )
  const rows = useMemo(() => (held ? joinRows(server, loaded, from) : null), [held, server, loaded, from])
  const shown = useMemo(
    () => (query === '' ? rows : held ? joinRows(hits, loadedHits, from) : null),
    [rows, query, held, hits, loadedHits, from]
  )

  useEffect(() => outlineStore.open(chatId), [chatId])
  // Back online: anything may have changed meanwhile. The first load is open()'s.
  const wasConnected = useRef(connected)
  useEffect(() => {
    if (connected && !wasConnected.current) void outlineStore.reload()
    wasConnected.current = connected
  }, [connected])
  const stale = held !== null && prefixStale(server, loaded, from)
  useEffect(() => {
    if (stale) void outlineStore.reload()
  }, [stale, loaded[0]?.id])
  const first = useRef<{ chatId: string | null; id: string | undefined }>({ chatId: null, id: undefined })
  useEffect(() => {
    if (held === null) return
    if (first.current.chatId === chatId && listReplaced(first.current.id, held)) void outlineStore.reload()
    first.current = { chatId, id: held[0]?.id }
  }, [chatId, held])

  const onReading = useCallback((itemId: string | null) => chatId !== null && outlineStore.setReading(chatId, itemId), [chatId])
  return { rows, shown, items: held ?? NO_ITEMS, start: from, onReading }
}
