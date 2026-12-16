import { useEffect, useState } from 'react'
import { api } from '../api'

/** Tracks the open chat's whiteboard shape count for SidePanelMenu; reloads on `whiteboard:changed`. */
export function useWhiteboardCount(chatId: string | null, connected: boolean): number {
  const [got, setGot] = useState<{ chatId: string; count: number } | null>(null)

  useEffect(() => {
    if (chatId === null || !connected) return
    let live = true
    let seq = 0
    const load = (): void => {
      const mine = ++seq
      api.whiteboard.get(chatId).then(
        (b) => {
          if (live && mine === seq) setGot({ chatId, count: b.shapes.length })
        },
        () => {
          /* ignore: panel shows its own load error if opened */
        }
      )
    }
    load()
    const off = api.whiteboard.onChanged((id) => {
      if (id === chatId) load()
    })
    return () => {
      live = false
      off()
    }
  }, [chatId, connected])

  return got !== null && got.chatId === chatId ? got.count : 0
}
