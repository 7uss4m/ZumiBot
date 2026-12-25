import { useCallback, useEffect, useRef, useState } from 'react'
import { PICKS_PER_MESSAGE_MAX } from '@zumibot/shared/picks'
import { onShell, panelPage, tellShell } from './net/panel'
import { TOO_MANY_PICKS, localPick, type LocalPick } from './state/draftPicks'
import { draftPick } from './state/webPick'

export interface PanelShell {
  picking: boolean
  note: string | null
  clearNote(): void
  /** Picked with no chat open: they go into the next one opened. */
  waiting: LocalPick[]
  drop(id: string): void
  pick(): void
  cancel(): void
}

/** What the extension around the side panel's page says, and the elements it hands over. Nothing here leaves the browser. */
export function usePanelShell(chatId: string | null, onPicked: (chatId: string, pick: LocalPick) => void): PanelShell {
  const [picking, setPicking] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [waiting, setWaiting] = useState<LocalPick[]>([])
  const picked = useRef(onPicked)
  picked.current = onPicked

  useEffect(() => {
    if (!panelPage) return
    const off = onShell((m) => {
      if (m.type === 'picking') {
        setPicking(m.on)
        if (m.on) setNote(null)
      } else if (m.type === 'note') setNote(m.text)
      else if (m.type === 'picked') {
        const d = draftPick(m.pick)
        if (d) setWaiting((all) => [...all, localPick(d)])
      }
    })
    tellShell({ type: 'ready' })
    return off
  }, [])

  useEffect(() => {
    if (waiting.length === 0) return
    if (chatId !== null) {
      for (const p of waiting) picked.current(chatId, p)
      setWaiting([])
    } else if (waiting.length > PICKS_PER_MESSAGE_MAX) {
      setWaiting(waiting.slice(0, PICKS_PER_MESSAGE_MAX))
      setNote(TOO_MANY_PICKS)
    }
  }, [chatId, waiting])

  // Esc in the panel too: the page has the key only while it has the focus.
  useEffect(() => {
    if (!picking) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') tellShell({ type: 'cancel' })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [picking])

  return {
    picking,
    note,
    clearNote: () => setNote(null),
    waiting,
    drop: useCallback((id: string) => setWaiting((all) => all.filter((p) => p.id !== id)), []),
    pick: useCallback(() => tellShell({ type: 'pick' }), []),
    cancel: useCallback(() => tellShell({ type: 'cancel' }), [])
  }
}
