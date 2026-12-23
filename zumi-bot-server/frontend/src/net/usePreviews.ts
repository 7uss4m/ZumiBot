import { useEffect, useState } from 'react'
import type { PreviewList } from '@zumibot/shared/preview'
import { api } from '../api'

export function usePreviews(chatId: string, connected: boolean) {
  const [got, setGot] = useState<{ chatId: string; list: PreviewList } | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!connected) return
    let live = true
    let seq = 0
    const load = () => {
      const mine = ++seq
      api.previews.list({ chatId }).then(
        (list) => {
          if (live && mine === seq) {
            setGot({ chatId, list })
            setFailed(false)
          }
        },
        () => {
          if (live && mine === seq) setFailed(true)
        }
      )
    }
    const off = api.previews.onChanged((e) => {
      if (e.chatId === chatId) load()
    })
    load()
    return () => {
      live = false
      off()
    }
  }, [chatId, connected])
  const data = got?.chatId === chatId ? got.list : null
  return {
    list: data?.previews ?? [],
    mode: data?.mode ?? 'off',
    slotsInUse: data?.slotsInUse ?? 0,
    slotsFree: data?.slotsFree ?? true,
    publicVia: data?.publicVia ?? null,
    tunnelAvailable: data?.tunnelAvailable ?? false,
    failed
  }
}

export async function openPreview(id: string): Promise<void> {
  const popup = window.open('about:blank', '_blank')
  if (!popup) throw new Error('Allow popups to open the preview.')
  popup.opener = null
  try {
    const { url } = await api.previews.enter({ id })
    popup.location.href = url
  } catch {
    popup.close()
    throw new Error('Could not open preview.')
  }
}
