import { useEffect, useMemo, useState } from 'react'
import { mediaPaths, type MediaFile } from '@zumibot/shared/media'
import { api } from './api'

// One lookup per message: a long chat re-renders often and scrolls items in and out. A miss is not kept, so a reply that
// named the file before it was written finds it the next time the message mounts.
const found = new Map<string, MediaFile[]>()
const pending = new Map<string, Promise<MediaFile[]>>()

function resolve(chatId: string, paths: string[]): Promise<MediaFile[]> {
  const key = `${chatId}\n${paths.join('\n')}`
  const have = found.get(key)
  if (have) return Promise.resolve(have)
  let p = pending.get(key)
  if (!p) {
    p = api.media
      .resolve(chatId, paths)
      .then((files) => {
        if (files.length > 0) found.set(key, files)
        return files
      })
      .finally(() => pending.delete(key))
    pending.set(key, p)
  }
  return p
}

/** The videos and audio a reply names that exist in the chat's folder; empty while looking and when there are none. */
export function useMediaFiles(chatId: string | null, text: string): MediaFile[] {
  const paths = useMemo(() => mediaPaths(text), [text])
  const key = paths.join('\n')
  const [files, setFiles] = useState<MediaFile[]>(() => (chatId ? (found.get(`${chatId}\n${key}`) ?? []) : []))
  useEffect(() => {
    if (!chatId || paths.length === 0) {
      setFiles([])
      return
    }
    let live = true
    resolve(chatId, paths).then(
      (f) => live && setFiles(f),
      () => live && setFiles([]) // offline or an old server: no cards, the text still names the file
    )
    return () => {
      live = false
    }
    // paths is derived from key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId, key])
  return files
}
