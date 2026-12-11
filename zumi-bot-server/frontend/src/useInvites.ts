import { useSyncExternalStore } from 'react'
import type { InviteView } from '@zumibot/shared/invite'
import { api } from './api'

// One watcher per page, shared by every chat header and Settings: the live invites as the server last said, [] until it has.
const NONE: readonly InviteView[] = []
let list: readonly InviteView[] = NONE
let watching = false
const watchers = new Set<() => void>()
const quiet = (): void => {}

const changed = (): void => {
  for (const cb of [...watchers]) cb()
}

function watch(): void {
  if (watching) return
  watching = true
  // An answer older than a newer request is dropped.
  let asked = 0
  const load = (): void => {
    const mine = ++asked
    api.invites.list().then((l) => {
      if (mine !== asked) return
      list = l
      changed()
    }, quiet) // a convenience for the chip: a failed read leaves the last list
  }
  api.invites.onChanged(load)
  // Asked on every connect: a call while the socket is down fails, and a change broadcast while it was down is missed.
  api.connection.onStatus((c) => {
    if (c === 'connected') load()
  })
}

const subscribe = (cb: () => void): (() => void) => {
  watch()
  watchers.add(cb)
  return () => void watchers.delete(cb)
}

/** Every live invite on the server, newest first; empty until it is read (and on a server that cannot make invites). */
export function useInvites(): readonly InviteView[] {
  return useSyncExternalStore(subscribe, () => list)
}
