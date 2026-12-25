// Undo send: a composer message waits UNDO_SEND_MS before it goes, so a typo or the wrong chat can be taken back.
// One held send per chat; a second Send there sends the first at once, so order never changes.

import type { CommandPick } from '@zumibot/shared/commands'
import type { PickChip } from '@zumibot/shared/picks'
import type { DraftFiles } from './draftFiles'
import type { SendHow } from './sendKeys'

/** What a composer Send took from the box, kept to send later or to put back. */
export interface HeldMessage {
  text: string
  files: DraftFiles
  replyTo?: string
  pick?: CommandPick
  messageId?: string
  how?: SendHow
  picks: PickChip[]
}

export const UNDO_SEND_MS = 5000

const KEY = 'zumibot.undoSend'

/** On unless this device turned it off: it is a feel of typing here, so it lives in localStorage, not on the server. */
export function loadUndoSend(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off'
  } catch {
    return true
  }
}

export function saveUndoSend(on: boolean): void {
  try {
    if (on) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, 'off')
  } catch {
    // storage unavailable: the choice just isn't remembered
  }
}

type Timer = ReturnType<typeof setTimeout>

export interface UndoSendClock {
  now: () => number
  set: (fn: () => void, ms: number) => Timer
  clear: (t: Timer) => void
}

const realClock: UndoSendClock = { now: () => Date.now(), set: (fn, ms) => setTimeout(fn, ms), clear: (t) => clearTimeout(t) }

/** When each chat's held send goes (ms since epoch); a new object on every change, for useSyncExternalStore. */
export type HeldSends = Readonly<Record<string, number>>

export interface UndoSends<T> {
  /** Holds the payload; one already held for the chat goes now, first. */
  hold: (chatId: string, payload: T) => void
  /** Takes the held payload back unsent (Undo, or the chat was deleted); null when nothing is held (it went already). */
  undo: (chatId: string) => T | null
  /** Sends the chat's held payload now, if any. */
  flush: (chatId: string) => void
  /** Sends every held payload now: the page is going away. */
  flushAll: () => void
  getSnapshot: () => HeldSends
  subscribe: (listener: () => void) => () => void
}

export function createUndoSends<T>(fire: (chatId: string, payload: T) => void, clock: UndoSendClock = realClock): UndoSends<T> {
  const held = new Map<string, { payload: T; timer: Timer; until: number }>()
  const listeners = new Set<() => void>()
  let snapshot: HeldSends = {}
  const changed = (): void => {
    snapshot = Object.fromEntries([...held].map(([id, h]) => [id, h.until]))
    for (const l of listeners) l()
  }
  const take = (chatId: string): T | null => {
    const h = held.get(chatId)
    if (!h) return null
    clock.clear(h.timer)
    held.delete(chatId)
    return h.payload
  }
  // Taken out before it fires: a send that holds again from inside `fire` must not see itself still held.
  const send = (chatId: string): boolean => {
    const h = held.get(chatId)
    if (!h) return false
    take(chatId)
    fire(chatId, h.payload)
    return true
  }
  return {
    hold: (chatId, payload) => {
      send(chatId)
      const until = clock.now() + UNDO_SEND_MS
      const timer = clock.set(() => {
        if (send(chatId)) changed()
      }, UNDO_SEND_MS)
      held.set(chatId, { payload, timer, until })
      changed()
    },
    undo: (chatId) => {
      const p = take(chatId)
      if (p !== null) changed()
      return p
    },
    flush: (chatId) => {
      if (send(chatId)) changed()
    },
    flushAll: () => {
      if (held.size === 0) return
      for (const id of [...held.keys()]) send(id)
      changed()
    },
    getSnapshot: () => snapshot,
    subscribe: (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    }
  }
}

/** The box after Undo: the held text back in front, with anything typed since kept after it. */
export function undoneText(held: string, current: string): string {
  if (current.trim() === '') return held
  if (held.trim() === '') return current
  return `${held}\n\n${current}`
}

/** Whole seconds left on the pill's countdown, never below zero. */
export function secondsLeft(until: number, now: number): number {
  return Math.max(0, Math.ceil((until - now) / 1000))
}
