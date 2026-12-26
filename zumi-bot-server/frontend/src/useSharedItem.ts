import { useEffect, useRef } from 'react'
import { SHARE_CACHE, fileKey, isSharedMeta, metaKey, sharedIdFrom, withoutShared } from './state/shareTarget'

interface SharedPayload {
  text: string
  files: File[]
}

// Captured at module load before App's address effect rewrites the URL and drops ?shared=<id>.
let pendingId: string | null = sharedIdFrom(location.search)
// Shared across React StrictMode's dev double-mount so the stash is read and delivered once.
let pendingRead: Promise<SharedPayload | null> | null = null

async function readAndClearStash(id: string): Promise<SharedPayload | null> {
  if (typeof caches === 'undefined') return null
  try {
    const cache = await caches.open(SHARE_CACHE)
    const mKey = metaKey(id)
    const metaRes = await cache.match(mKey)
    if (!metaRes) return null
    const raw: unknown = await metaRes.json()
    await cache.delete(mKey)
    if (!isSharedMeta(raw)) return null

    const files: File[] = []
    for (let i = 0; i < raw.files.length; i++) {
      const fMeta = raw.files[i]!
      const fKey = fileKey(id, i)
      const fRes = await cache.match(fKey)
      await cache.delete(fKey)
      if (!fRes) continue
      const blob = await fRes.blob()
      files.push(new File([blob], fMeta.name || 'shared-file', { type: fMeta.type || blob.type }))
    }
    if (raw.text === '' && files.length === 0) return null
    return { text: raw.text, files }
  } catch {
    return null
  }
}

/**
 * Consumes a Web Share Target payload stashed by the service worker for `?shared=<id>`,
 * strips the query parameter immediately, and delivers `(text, files)` once.
 */
export function useSharedItem(enabled: boolean, onShared: (text: string, files: File[]) => void): void {
  const onSharedRef = useRef(onShared)
  onSharedRef.current = onShared

  useEffect(() => {
    if (!enabled || pendingId === null) return
    if (pendingRead === null) {
      if (sharedIdFrom(location.search) !== null) {
        history.replaceState(history.state, '', location.pathname + withoutShared(location.search) + location.hash)
      }
      pendingRead = readAndClearStash(pendingId)
    }
    let cancelled = false
    pendingRead
      .then((item) => {
        if (cancelled) return
        pendingId = null
        pendingRead = null
        if (item) onSharedRef.current(item.text, item.files)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [enabled])
}
