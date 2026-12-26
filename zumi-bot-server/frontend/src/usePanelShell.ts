import { useCallback, useEffect, useRef, useState } from 'react'
import { displayName } from '@zumibot/shared/agentName'
import { PICKS_PER_MESSAGE_MAX } from '@zumibot/shared/picks'
import type { TabOffer } from '@zumibot/shared/webTab'
import { api } from './api'
import { onShell, panelPage, tellShell } from './net/panel'
import { TOO_MANY_PICKS, localPick, type LocalPick } from './state/draftPicks'
import { draftPick } from './state/webPick'
import { noPanelTab, tabOffered, tabSent, tabToSend, type PanelTab } from './state/webTab'

export interface PanelShell {
  picking: boolean
  note: string | null
  clearNote(): void
  /** Picked with no chat open: they go into the next one opened. */
  waiting: LocalPick[]
  drop(id: string): void
  pick(): void
  cancel(): void
  tab: PanelTab
  setTabOff(off: boolean): void
  /** The tab that goes with the message being sent now, or null. ✕ held for that message only. */
  takeTab(): TabOffer | null
}

/**
 * What the extension around the side panel's page says, and the elements it hands over, which stay in the browser until sent.
 * An agent's commands for the tab, and their results, pass through here unread.
 */
export function usePanelShell(chatId: string | null, onPicked: (chatId: string, pick: LocalPick) => void): PanelShell {
  const [picking, setPicking] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [waiting, setWaiting] = useState<LocalPick[]>([])
  const [tab, setTab] = useState<PanelTab>(noPanelTab)
  // A send may come from an older render: it reads the tab as it is now.
  const tabNow = useRef(tab)
  const changeTab = useCallback((next: PanelTab): void => {
    tabNow.current = next
    setTab(next)
  }, [])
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
      } else if (m.type === 'tab') changeTab(tabOffered(tabNow.current, m.offer))
      // A socket that dropped has ended the use on the server already, so an answer that fails is no news.
      else if (m.type === 'tab-result') api.webTab.result(m.id, m.result).catch(() => undefined)
      else if (m.type === 'tab-ended') {
        using.delete(m.key)
        api.webTab.ended(m.key, m.code).catch(() => undefined)
      }
    })
    // Two chats may use one tab: the extension lets go of it after the last.
    const using = new Map<string, number>()
    const offs = [
      off,
      api.webTab.onBegin(({ key, agent }) => {
        using.set(key, (using.get(key) ?? 0) + 1)
        tellShell({ type: 'tab-begin', key, agent: displayName(agent) })
      }),
      api.webTab.onCommand(({ key, id, command }) => tellShell({ type: 'tab-run', key, id, command })),
      api.webTab.onEnd(({ key }) => {
        const left = (using.get(key) ?? 0) - 1
        if (left > 0) return void using.set(key, left)
        using.delete(key)
        tellShell({ type: 'tab-end', key })
      }),
      // The server binds a use to this socket, so it is over when the socket is.
      api.connection.onStatus((s) => {
        if (s === 'connected') return
        for (const key of using.keys()) tellShell({ type: 'tab-end', key })
        using.clear()
      })
    ]
    tellShell({ type: 'ready' })
    return () => offs.forEach((f) => f())
  }, [changeTab])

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
    cancel: useCallback(() => tellShell({ type: 'cancel' }), []),
    tab,
    setTabOff: useCallback((off: boolean) => changeTab({ ...tabNow.current, off }), [changeTab]),
    takeTab: useCallback(() => {
      const offer = tabToSend(tabNow.current)
      changeTab(tabSent(tabNow.current))
      return offer
    }, [changeTab])
  }
}
