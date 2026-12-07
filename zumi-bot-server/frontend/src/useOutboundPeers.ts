import { useEffect, useState } from 'react'
import type { PeerOutboundView } from '@zumibot/shared/peers'
import { api } from './api'
import { useConnected } from './useConnected'

const none: PeerOutboundView[] = []

/**
 * The servers this one may ask (their agents fill the `@` menu, their `mine` flag decides the card's link), kept current by
 * `peers:changed`. Asked again after each reconnect, since a change pushed while the socket was down is missed; a failed
 * read leaves the last list, as nothing here is worth an error.
 */
export function useOutboundPeers(): readonly PeerOutboundView[] {
  const connected = useConnected()
  const [peers, setPeers] = useState<readonly PeerOutboundView[]>(none)
  useEffect(() => {
    if (!connected) return
    let live = true
    api.peers
      .list()
      .then((v) => live && setPeers(v.outbound))
      .catch(() => undefined)
    const off = api.peers.onChanged((v) => {
      live = false
      setPeers(v.outbound)
    })
    return () => {
      live = false
      off()
    }
  }, [connected])
  return peers
}
