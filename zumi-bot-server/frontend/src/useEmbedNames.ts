import { useEffect, useState } from 'react'
import { api } from './api'

/**
 * The names of the embeds the given ids stand for (the sidebar's Website rows show them under the visitor), read again when
 * a new embed id shows up or the socket comes back. An embed that is gone has no name here.
 */
export function useEmbedNames(embedIds: readonly string[], connected: boolean): Record<string, string> {
  const key = [...new Set(embedIds)].sort().join('\n')
  const [names, setNames] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!connected || key === '') return
    let live = true
    api.embeds.list().then(
      (list) => {
        if (live) setNames(Object.fromEntries(list.map((e) => [e.id, e.name])))
      },
      () => {} // the rows then show the visitor alone
    )
    return () => {
      live = false
    }
  }, [key, connected])
  return names
}
