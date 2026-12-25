import { contextBridge, ipcRenderer } from 'electron'
import {
  safeOpenPath,
  type DesktopBridge,
  type DesktopNotificationTarget,
  type ScreenPickerBridge,
  type ScreenPickerSource
} from '@zumibot/shared/desktop'
import type { DesktopUpdateStatus } from '@zumibot/shared/desktopUpdate'
import {
  cleanAgentList,
  ISLAND_PATH,
  parseIslandOpenTarget,
  parseIslandWakeEvent,
  type IslandBridge,
  type IslandLayout,
  type IslandOpenTarget,
  type IslandSettings
} from '@zumibot/shared/island'
import {
  parseFleetOpenTarget,
  type FleetAnswerResult,
  type FleetBridge,
  type FleetOpenTarget,
  type FleetWaiting,
  type Json
} from '@zumibot/shared/fleet'
import { popoutChatFrom, type PopoutBridge } from '@zumibot/shared/popout'
import type { ServerMode, ThemePref } from '@zumibot/shared/types'
import type { RailIcon } from '../main/railState'

// Passed by the main process (webPreferences.additionalArguments). Empty for the picker and error pages.
const arg = (name: string): string => {
  const p = `--zumibot-${name}=`
  return process.argv.find((a) => a.startsWith(p))?.slice(p.length) ?? ''
}
const origin = arg('origin')

if (location.protocol === 'file:' && arg('sync-page') === '1') {
  contextBridge.exposeInMainWorld('zumibotSync', {
    status: () => ipcRenderer.invoke('sync:status'),
    start: (o?: { chats?: boolean }) => ipcRenderer.invoke('sync:start', { chats: o?.chats === true }),
    configure: () => ipcRenderer.invoke('sync:configure'),
    help: () => ipcRenderer.invoke('sync:help')
  })
} else if (location.protocol === 'file:' && arg('rail') === '1') {
  // The rail page: the server list's icons in, a click out. No server calls, never zumibotDesktop.
  contextBridge.exposeInMainWorld('zumibotRail', {
    onIcons: (cb: (icons: RailIcon[]) => void): (() => void) => {
      const on = (_e: unknown, raw: unknown): void => {
        if (Array.isArray(raw)) cb(structuredClone(raw) as RailIcon[])
      }
      ipcRenderer.on('rail:icons', on)
      return () => void ipcRenderer.removeListener('rail:icons', on)
    },
    ready: (): void => ipcRenderer.send('rail:ready'),
    select: (id: string): void => ipcRenderer.send('rail:select', String(id)),
    openManager: (): void => ipcRenderer.send('rail:manager')
  })
} else if (location.protocol === 'file:' && arg('wake-page') === '1') {
  // The hidden wake page: a MessagePort cannot cross contextBridge, so it is handed on as a window message instead.
  ipcRenderer.on('wake:port', (e) => window.postMessage('wake-port', '*', [...e.ports]))
  contextBridge.exposeInMainWorld('zumibotWake', {
    status: (s: unknown): void => {
      if (s === 'ok' || s === 'denied' || s === 'lost' || s === 'failed') ipcRenderer.send('wake:status', s)
    }
  })
} else if (location.protocol === 'file:') {
  // The shell's own pages: a minimal bridge, never zumibotDesktop. The screen picker's two calls ride along: only the
  // picker window's handler answers them, so on any other page they get nothing.
  type Result = Promise<{ ok: boolean; error?: string }>
  const screenPicker: ScreenPickerBridge = {
    screenSources: () => ipcRenderer.invoke('pages:screenSources') as Promise<ScreenPickerSource[]>,
    screenPick: (id) => ipcRenderer.invoke('pages:screenPick', id === null ? null : String(id)) as Promise<void>
  }
  contextBridge.exposeInMainWorld('zumibotPages', {
    servers: (): Promise<{
      servers: { id: string; label: string; origin: string; kind: string; home: boolean }[]
      selected: string | null
    }> => ipcRenderer.invoke('pages:servers'),
    addServer: (choice: unknown): Result => ipcRenderer.invoke('pages:add', choice),
    removeServer: (id: string): Result => ipcRenderer.invoke('pages:remove', String(id)),
    renameServer: (id: string, label: string): Result => ipcRenderer.invoke('pages:rename', String(id), String(label)),
    moveServer: (id: string, to: number): Result => ipcRenderer.invoke('pages:move', String(id), to),
    closeManager: (): void => ipcRenderer.send('pages:closeManager'),
    localKind: (): Promise<'native' | 'wsl' | null> => ipcRenderer.invoke('pages:localKind'),
    getError: (): Promise<{
      kind: string
      title: string
      message: string
      detail: string
      port: number | null
      retryAt: number | null
      address: string | null
    } | null> => ipcRenderer.invoke('pages:getError'),
    setUrl: (url: string): Result => ipcRenderer.invoke('pages:setUrl', String(url)),
    setPort: (port: number): Result => ipcRenderer.invoke('pages:setPort', Number(port)),
    forceRestart: (): Result => ipcRenderer.invoke('pages:forceRestart'),
    help: (topic: string): void => ipcRenderer.send('pages:help', String(topic)), // a guide page; main maps the topic to a fixed URL
    retry: (): void => ipcRenderer.send('pages:retry'),
    switchServer: (): void => ipcRenderer.send('pages:switch'), // opens the server manager
    ...screenPicker
  })
} else if (arg('island') === '1') {
  // The island window gets its own bridge on its own page only, never zumibotDesktop (a login redirect gets nothing).
  if (origin !== '' && location.origin === origin && location.pathname === ISLAND_PATH) {
    const subscribe = <T>(channel: string, pick: (raw: unknown) => T | null, cb: (v: T) => void): (() => void) => {
      const on = (_e: unknown, raw: unknown): void => {
        const v = pick(raw)
        if (v !== null) cb(v)
      }
      ipcRenderer.on(channel, on)
      return () => void ipcRenderer.removeListener(channel, on)
    }
    const rect = (v: unknown): boolean => {
      const r = v as Record<string, unknown> | null
      return !!r && ['x', 'y', 'width', 'height'].every((k) => typeof r[k] === 'number' && Number.isFinite(r[k]))
    }
    const island: IslandBridge = {
      ready: () => ipcRenderer.send('island:ready'),
      agents: () => ipcRenderer.invoke('island:agents') as Promise<string[]>,
      onAgents: (cb) => subscribe('island:agents', cleanAgentList, cb),
      setShape: (icons, open, bar) =>
        ipcRenderer.send(
          'island:shape',
          icons,
          open === true,
          bar === 'bar' || bar === 'peek'
            ? bar
            : bar && typeof bar === 'object'
              ? { width: Number(bar.width), height: Number(bar.height) }
              : null
        ),
      onLayout: (cb) =>
        subscribe<IslandLayout>(
          'island:layout',
          (raw) => {
            const l = raw as { strip?: unknown; popup?: unknown; track?: unknown } | null
            return l && rect(l.strip) && (l.popup === null || rect(l.popup)) && (l.track === undefined || rect(l.track))
              ? (raw as IslandLayout)
              : null
          },
          cb
        ),
      drag: (phase, screenY, top) => ipcRenderer.send('island:drag', phase, screenY, typeof top === 'number' ? top : undefined),
      openMain: (t) => ipcRenderer.send('island:openMain', t),
      openAttachment: (url, name) => ipcRenderer.invoke('island:openAttachment', String(url), String(name)) as Promise<boolean>,
      onVoice: (cb) => subscribe<boolean>('island:voice', (raw) => (typeof raw === 'boolean' ? raw : null), cb),
      voiceEnded: () => ipcRenderer.send('island:voiceEnded'),
      onWake: (cb) => {
        const off = subscribe('island:wake', parseIslandWakeEvent, cb)
        ipcRenderer.send('island:wakeListen') // after the listener exists, so the shell's first event is not lost
        return off
      },
      screenSourceKind: () => ipcRenderer.invoke('island:screenSourceKind') as Promise<'window' | 'monitor' | 'unknown'>
    }
    contextBridge.exposeInMainWorld('zumibotIsland', island)
  }
} else if (arg('popout') === '1') {
  // A chat's popout window gets its own small bridge on its own page only, never zumibotDesktop: it is no notification
  // device, no save-before-close target and no quit flow (a login redirect gets nothing).
  const chatId = origin !== '' && location.origin === origin ? popoutChatFrom(location.pathname, location.search) : null
  if (chatId !== null) {
    const popout: PopoutBridge = {
      chatId,
      pin: (on) => ipcRenderer.invoke('popout:pin', on === true) as Promise<boolean>,
      openMain: (path) => ipcRenderer.send('popout:openMain', typeof path === 'string' ? path : null),
      openAttachment: (url, name) => ipcRenderer.invoke('popout:openAttachment', String(url), String(name)) as Promise<boolean>,
      setTitleBarColors: (background, symbols) => ipcRenderer.send('popout:titleBar', String(background), String(symbols)),
      screenSourceKind: () => ipcRenderer.invoke('popout:screenSourceKind') as Promise<'window' | 'monitor' | 'unknown'>
    }
    contextBridge.exposeInMainWorld('zumibotPopout', popout)
  }
} else if (origin !== '' && location.origin === origin) {
  // A remote page runs here: only the connected server's own origin gets the desktop bridge.
  const saveCallbacks = new Set<() => Promise<boolean>>()
  ipcRenderer.on('desktop:saveBeforeClose', () => {
    void (async () => {
      let ok = saveCallbacks.size > 0
      for (const cb of [...saveCallbacks]) ok = (await cb().catch(() => false)) && ok
      ipcRenderer.send('desktop:saveBeforeCloseResult', ok)
    })()
  })
  const clickCallbacks = new Set<(chatId: string | null) => void>()
  const openCallbacks = new Set<(t: DesktopNotificationTarget) => void>()
  ipcRenderer.on('desktop:notificationClick', (_e, raw: unknown) => {
    // The main process sends {chatId, open}; the path is checked again here, so the page only ever gets a safe one.
    const t = typeof raw === 'object' && raw !== null ? (raw as { chatId?: unknown; open?: unknown }) : {}
    const target: DesktopNotificationTarget = { chatId: typeof t.chatId === 'string' ? t.chatId : null, open: safeOpenPath(t.open) }
    for (const cb of [...clickCallbacks]) cb(target.chatId)
    for (const cb of [...openCallbacks]) cb({ ...target })
  })
  const islandOpenCallbacks = new Set<(t: IslandOpenTarget) => void>()
  const cursorStopCallbacks = new Set<(chatId: string) => void>()
  ipcRenderer.on('desktop:agentCursorStop', (_e, chatId: unknown) => {
    if (typeof chatId === 'string' && chatId.length <= 128) for (const cb of [...cursorStopCallbacks]) cb(chatId)
  })
  const updateCallbacks = new Set<(s: DesktopUpdateStatus) => void>()
  ipcRenderer.on('desktop:update:changed', (_e, s: DesktopUpdateStatus) => {
    for (const cb of [...updateCallbacks]) cb(structuredClone(s))
  })
  ipcRenderer.on('desktop:islandOpen', (_e, raw: unknown) => {
    const t = parseIslandOpenTarget(raw) // checked again here, so the page only ever gets a well-formed target
    if (t) for (const cb of [...islandOpenCallbacks]) cb(structuredClone(t))
  })
  // A page payload reaches the shell's validator only after a JSON round trip, so a shared reference or an undefined
  // field (which the validator refuses) is flattened here. Throws on a cycle or a non-JSON root.
  const plain = (x: unknown): unknown => JSON.parse(JSON.stringify(x))
  const BAD_ANSWER = 'This answer does not fit its card'
  const waitingCallbacks = new Set<(others: FleetWaiting[]) => void>()
  ipcRenderer.on('fleet:waiting', (_e, raw: unknown) => {
    if (!Array.isArray(raw)) return
    for (const cb of [...waitingCallbacks]) cb(structuredClone(raw) as FleetWaiting[])
  })
  const fleetOpenCallbacks = new Set<(t: FleetOpenTarget) => void>()
  ipcRenderer.on('fleet:openTarget', (_e, raw: unknown) => {
    const t = parseFleetOpenTarget(raw) // checked again here, so the page only ever gets a well-formed target
    if (t) for (const cb of [...fleetOpenCallbacks]) cb(structuredClone(t))
  })
  const countCallbacks = new Set<(n: number) => void>()
  ipcRenderer.on('fleet:serverCount', (_e, raw: unknown) => {
    if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0) for (const cb of [...countCallbacks]) cb(raw)
  })
  // One request must be answered once, so only the latest registered handler answers (an older one is a stale mount).
  const answerHandlers: ((key: string, answer: unknown) => Promise<FleetAnswerResult>)[] = []
  ipcRenderer.on('fleet:answerAsk', (_e, reqId: unknown, key: unknown, answer: unknown) => {
    void (async () => {
      let result: FleetAnswerResult = { ok: false, error: BAD_ANSWER }
      const handler = answerHandlers[answerHandlers.length - 1]
      if (handler && typeof key === 'string') {
        try {
          const r = (await handler(key, structuredClone(answer))) as unknown
          const ok = r as { ok?: unknown; error?: unknown } | null
          if (ok && typeof ok === 'object' && (ok.ok === true || (ok.ok === false && typeof ok.error === 'string'))) {
            result = r as FleetAnswerResult
          }
        } catch {
          // keeps the generic failure
        }
      }
      let out: unknown
      try {
        out = plain(result)
      } catch {
        out = { ok: false, error: BAD_ANSWER }
      }
      ipcRenderer.send('fleet:answerResult', reqId, out)
    })()
  })
  const fleet: FleetBridge = {
    report(r) {
      let copy: unknown
      try {
        copy = plain(r)
      } catch {
        return // not JSON: dropped, the shell keeps the last good report
      }
      ipcRenderer.send('fleet:report', copy)
    },
    onWaiting(cb) {
      waitingCallbacks.add(cb)
      ipcRenderer.send('fleet:ready') // the shell resends home's list and the server count
      return () => void waitingCallbacks.delete(cb)
    },
    answer(serverId, key, answer) {
      let copy: Json
      try {
        copy = plain(answer) as Json
      } catch {
        return Promise.resolve({ ok: false, error: 'Invalid answer.' })
      }
      return ipcRenderer.invoke('fleet:answer', String(serverId), String(key), copy) as Promise<FleetAnswerResult>
    },
    onAnswer(cb) {
      answerHandlers.push(cb)
      return () => {
        const i = answerHandlers.lastIndexOf(cb)
        if (i >= 0) answerHandlers.splice(i, 1)
      }
    },
    open: (serverId, t) => ipcRenderer.send('fleet:open', String(serverId), t),
    onOpen(cb) {
      fleetOpenCallbacks.add(cb)
      return () => void fleetOpenCallbacks.delete(cb)
    },
    onServerCount(cb) {
      countCallbacks.add(cb)
      return () => void countCallbacks.delete(cb)
    }
  }
  const openPathCallbacks = new Set<(path: string) => void>()
  ipcRenderer.on('desktop:openPath', (_e, raw: unknown) => {
    const path = safeOpenPath(raw) // checked again here, so the page only ever gets a safe app path
    if (path !== null) for (const cb of [...openPathCallbacks]) cb(path)
  })
  const bridge: DesktopBridge = {
    mode: (arg('mode') === 'local' ? 'local' : 'vps') as ServerMode,
    switchServer: () => ipcRenderer.send('desktop:switchServer'),
    sync: () => ipcRenderer.send('desktop:sync'),
    setEditorDirty: (dirty: boolean) => ipcRenderer.send('desktop:setEditorDirty', dirty === true),
    onSaveBeforeClose(cb) {
      saveCallbacks.add(cb)
      return () => void saveCallbacks.delete(cb)
    },
    setTheme: (t: ThemePref) => ipcRenderer.send('desktop:setTheme', t),
    openAttachment: (url: string, name: string) => ipcRenderer.invoke('desktop:openAttachment', String(url), String(name)),
    notify: (n) => ipcRenderer.send('desktop:notify', n),
    closeNotifications: (chatId, waitingOnly) => ipcRenderer.send('desktop:closeNotifications', String(chatId), waitingOnly === true),
    closeNotificationTag: (tag) => ipcRenderer.send('desktop:closeNotificationTag', String(tag)),
    onNotificationClick(cb) {
      clickCallbacks.add(cb)
      ipcRenderer.send('desktop:notificationClickReady') // the main process holds a click until someone listens
      return () => void clickCallbacks.delete(cb)
    },
    onNotificationOpen(cb) {
      openCallbacks.add(cb)
      ipcRenderer.send('desktop:notificationClickReady')
      return () => void openCallbacks.delete(cb)
    },
    island: {
      get: () => ipcRenderer.invoke('desktop:islandGet') as Promise<IslandSettings>,
      set: (patch) => {
        const send: Partial<IslandSettings> = {}
        if (patch?.agents !== undefined) send.agents = patch.agents
        if (patch?.startAtLogin !== undefined) send.startAtLogin = patch.startAtLogin
        if (patch?.voiceHotkey !== undefined) send.voiceHotkey = patch.voiceHotkey
        if (patch?.micMuteHotkey !== undefined) send.micMuteHotkey = patch.micMuteHotkey
        if (patch?.voiceMuteHotkey !== undefined) send.voiceMuteHotkey = patch.voiceMuteHotkey
        if (patch?.liveListening !== undefined) send.liveListening = patch.liveListening
        if (patch?.wakePhrase !== undefined) send.wakePhrase = patch.wakePhrase
        if (patch?.wakeThreshold !== undefined) send.wakeThreshold = patch.wakeThreshold
        if (patch?.dock !== undefined) send.dock = patch.dock
        return ipcRenderer.invoke('desktop:islandSet', send) as Promise<IslandSettings>
      },
      renameAgent: (from, to) => ipcRenderer.send('desktop:islandRename', String(from), String(to)),
      reportWake: (usable) => ipcRenderer.send('desktop:wakeUsable', usable === true),
      onMuteHotkey: (cb) => {
        const on = (_e: unknown, kind: unknown): void => {
          if (kind === 'mic' || kind === 'voice') cb(kind)
        }
        ipcRenderer.on('desktop:muteHotkey', on)
        return () => void ipcRenderer.removeListener('desktop:muteHotkey', on)
      }
    },
    onIslandOpen(cb) {
      islandOpenCallbacks.add(cb)
      return () => void islandOpenCallbacks.delete(cb)
    },
    fleet,
    openChatWindow: (chatId) => ipcRenderer.send('desktop:openChatWindow', String(chatId)),
    onOpenPath(cb) {
      openPathCallbacks.add(cb)
      return () => void openPathCallbacks.delete(cb)
    },
    openMission: () => ipcRenderer.send('mission:open'),
    missionOpenChat: (chatId: string) => ipcRenderer.send('mission:openChat', String(chatId)),
    screenSourceKind: () => ipcRenderer.invoke('desktop:screenSourceKind') as Promise<'window' | 'monitor' | 'unknown'>,
    agentCursor: (c) => ipcRenderer.send('desktop:agentCursor', c),
    agentApproval: (chatId: string) => ipcRenderer.send('desktop:agentApproval', String(chatId)),
    onAgentCursorStop(cb) {
      cursorStopCallbacks.add(cb)
      return () => void cursorStopCallbacks.delete(cb)
    },
    desktopUpdate: {
      status: () => ipcRenderer.invoke('desktop:update:status') as Promise<DesktopUpdateStatus>,
      check: () => ipcRenderer.invoke('desktop:update:check') as Promise<DesktopUpdateStatus>,
      install: () => ipcRenderer.invoke('desktop:update:install') as Promise<void>,
      onChanged(cb) {
        updateCallbacks.add(cb)
        return () => void updateCallbacks.delete(cb)
      }
    }
  }
  contextBridge.exposeInMainWorld('zumibotDesktop', bridge)
}
