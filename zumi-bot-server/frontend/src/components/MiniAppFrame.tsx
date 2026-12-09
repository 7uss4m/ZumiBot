import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { MINIAPP_FRAME_PATH, type MiniAppFormat, type MiniAppTrust, type PinnedMiniApp } from '@zumibot/shared/miniApps'
import type { ChatMeta } from '@zumibot/shared/types'
import type { Workflow } from '@zumibot/shared/workflows'
import { api } from '../api'
import { compileMiniAppJsx, loadReactRuntime } from '../net/miniAppRuntime'
import { createMiniAppBridgeHost, type MiniAppBridgeSnapshot } from '../state/miniAppBridgeHost'
import { compileMiniAppSource, createMiniAppPortSession, frameLoadMessage, type MiniAppCompileState } from '../state/miniAppFrame'
import { buildMiniAppSrcDoc } from '../state/miniAppSandbox'
import { makeMiniAppNonce, miniAppLookNow, probeMiniAppTheme, subscribeMiniAppTheme } from '../state/miniAppTheme'
import { MiniAppConfirmDialog, type MiniAppConfirmRequest, type MiniAppConfirmResolution } from './MiniAppConfirmDialog'

export interface MiniAppFrameProps {
  /** Pinned Mini-App record when rendered as a pinned app; omit/null for inline unpinned widgets. */
  app?: PinnedMiniApp | null
  /** Source format (`'html' | 'jsx' | 'tsx'`); defaults to `app.format`. */
  format?: MiniAppFormat
  /** Source code; defaults to `app.code`. */
  code?: string
  /** Display title used for `aria-label` and confirmation dialogs; defaults to `app.title`. */
  title?: string
  /** Originating/scoped chat ID (for `readFile` fallback, `ask`, and default `sendPrompt` target). */
  chatId?: string | null
  /** Optional display label for `chatId` in confirmation dialogs. */
  chatLabel?: string | null
  /** Optional known chats used to resolve target labels when `params.chatId` differs from `chatId`. */
  chats?: readonly Pick<ChatMeta, 'id' | 'title' | 'agentName'>[]
  /** Optional known workflows used to resolve workflow names/IDs and trust matching. */
  workflows?: readonly Pick<Workflow, 'id' | 'name'>[]
  /** Incrementing token to force a clean remount of the sandboxed iframe. */
  reloadToken?: number
  /** True for full-pane layout (`MiniAppView`), false/omitted for auto-sizing inline cards. */
  fullHeight?: boolean
  /** Inline height bounds in pixels (default 160..640, initial 360). */
  minHeight?: number
  maxHeight?: number
  initialHeight?: number
  /** Called when the sandbox reports a clamped resize height. */
  onResize?: (height: number) => void
  /** Called after a pinned app's trust grant is persisted via `api.miniapps.update`. */
  onAppUpdated?: (app: PinnedMiniApp) => void
  className?: string
}

interface PendingConfirmation {
  request: MiniAppConfirmRequest
  resolve: (res: MiniAppConfirmResolution) => void
}

/**
 * Sandboxed `<iframe sandbox="allow-scripts">` host for Live Mini-Apps: compiles JSX/TSX lazily,
 * syncs theme tokens and data feeds live without remounting, and delegates bridge traffic to `createMiniAppBridgeHost`.
 */
export function MiniAppFrame({
  app = null,
  format,
  code,
  title,
  chatId,
  chatLabel,
  chats,
  workflows,
  reloadToken = 0,
  fullHeight = false,
  minHeight = 160,
  maxHeight = 640,
  initialHeight = 360,
  onResize,
  onAppUpdated,
  className
}: MiniAppFrameProps) {
  const effectiveFormat: MiniAppFormat = format ?? app?.format ?? 'html'
  const effectiveCode = code ?? app?.code ?? ''
  const effectiveTitle = title ?? app?.title ?? 'Mini-App'
  const effectiveChatId = chatId ?? app?.chatId ?? null
  const isPinned = app !== null

  const look = useSyncExternalStore(subscribeMiniAppTheme, miniAppLookNow)
  const iframeRef = useRef<HTMLIFrameElement>(null)

  const [activated, setActivated] = useState(isPinned)
  const [needsActivation, setNeedsActivation] = useState(false)
  const [activationReload, setActivationReload] = useState(0)
  const [frameHeight, setFrameHeight] = useState(() => Math.min(maxHeight, Math.max(minHeight, initialHeight)))
  const [compileState, setCompileState] = useState<MiniAppCompileState | null>(null)
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmation | null>(null)
  const [trustOverride, setTrustOverride] = useState<{ appId: string; trust: MiniAppTrust } | null>(null)

  const pendingConfirmRef = useRef<PendingConfirmation | null>(null)
  const hostRef = useRef<ReturnType<typeof createMiniAppBridgeHost> | null>(null)
  const onResizeRef = useRef(onResize)
  const onAppUpdatedRef = useRef(onAppUpdated)
  onResizeRef.current = onResize
  onAppUpdatedRef.current = onAppUpdated

  useEffect(() => {
    setActivated(isPinned)
    setNeedsActivation(false)
    hostRef.current?.resetPinnedState()
  }, [isPinned, app?.id, reloadToken])

  useEffect(() => {
    if (!app) {
      setTrustOverride(null)
      return
    }
    setTrustOverride((prev) => (prev && prev.appId === app.id ? { appId: app.id, trust: app.trust } : null))
  }, [app?.id, app?.trust])

  const effectiveTrust: MiniAppTrust = app && trustOverride && trustOverride.appId === app.id ? trustOverride.trust : (app?.trust ?? {})
  const sourceKey = `${app?.id ?? 'inline'}:${effectiveFormat}:${effectiveCode}:${reloadToken}:${activationReload}`

  useEffect(() => {
    if (effectiveFormat === 'html') return
    let live = true
    void compileMiniAppSource(effectiveFormat, effectiveCode, sourceKey, {
      compileJsx: compileMiniAppJsx,
      loadRuntime: loadReactRuntime
    }).then((next) => {
      if (live) setCompileState(next)
    })
    return () => {
      live = false
    }
  }, [effectiveFormat, effectiveCode, sourceKey])

  const compiledReady = effectiveFormat === 'html' || (compileState !== null && compileState.key === sourceKey)
  const compileError = effectiveFormat !== 'html' && compiledReady && compileState ? compileState.error : null
  // A compile error never reaches the frame: report it here so the agent sees it as it sees runtime errors.
  const pinnedId = app?.id ?? null
  useEffect(() => {
    if (pinnedId && compileError) void api.miniapps.reportError(pinnedId, compileError).catch(() => false)
  }, [pinnedId, compileError])

  const { nonce, srcDoc } = useMemo(() => {
    if (effectiveFormat !== 'html' && (!compiledReady || compileError !== null || !compileState)) {
      return { nonce: '', srcDoc: null as string | null }
    }
    const nextNonce = makeMiniAppNonce()
    const { dark, tokens } = probeMiniAppTheme()
    const doc = buildMiniAppSrcDoc({
      format: effectiveFormat,
      code: effectiveFormat === 'html' ? effectiveCode : compileState!.compiled,
      nonce: nextNonce,
      reactRuntimeSource: effectiveFormat === 'html' ? undefined : compileState!.runtime,
      tokens,
      dark
    })
    return { nonce: nextNonce, srcDoc: doc }
  }, [effectiveFormat, effectiveCode, compiledReady, compileError, compileState, sourceKey])

  // Read by the window listener (registered once) when the frame page asks for its document.
  const srcDocRef = useRef<string | null>(srcDoc)
  srcDocRef.current = srcDoc

  const snapshotRef = useRef<MiniAppBridgeSnapshot>({
    app,
    isPinned,
    effectiveTitle,
    effectiveChatId,
    chatLabel,
    chats,
    workflows,
    effectiveTrust,
    activated,
    nonce,
    minHeight,
    maxHeight
  })
  snapshotRef.current = {
    app,
    isPinned,
    effectiveTitle,
    effectiveChatId,
    chatLabel,
    chats,
    workflows,
    effectiveTrust,
    activated,
    nonce,
    minHeight,
    maxHeight
  }

  const portSessionRef = useRef<ReturnType<typeof createMiniAppPortSession> | null>(null)
  if (portSessionRef.current === null) {
    portSessionRef.current = createMiniAppPortSession({
      probeTheme: probeMiniAppTheme,
      onMessage: (boundNonce, data) => hostRef.current?.handleMessage(boundNonce, data)
    })
  }

  if (hostRef.current === null) {
    hostRef.current = createMiniAppBridgeHost({
      api: {
        getState: (id) => api.miniapps.getState(id),
        setState: (id, state) => api.miniapps.setState(id, state),
        getData: (id) => api.miniapps.getData(id),
        readFile: (o) => api.miniapps.readFile(o),
        sendPrompt: (o) => api.miniapps.sendPrompt(o),
        runWorkflow: (o) => api.miniapps.runWorkflow(o),
        ask: (o) => api.miniapps.ask(o),
        confirmAsk: (o) => api.miniapps.confirmAsk(o),
        updateTrust: (id, trust) => api.miniapps.update(id, { trust }),
        reportError: (id, message) => api.miniapps.reportError(id, message)
      },
      getSnapshot: () => snapshotRef.current,
      postToPort: (msg) => portSessionRef.current?.post(snapshotRef.current.nonce, msg),
      askConfirm: (request) => {
        if (pendingConfirmRef.current) return Promise.resolve({ confirmed: false, trust: false })
        return new Promise((resolve) => {
          const entry: PendingConfirmation = {
            request,
            resolve: (res) => {
              pendingConfirmRef.current = null
              setPendingConfirm(null)
              resolve(res)
            }
          }
          pendingConfirmRef.current = entry
          setPendingConfirm(entry)
        })
      },
      onActivated: () => {
        setActivated(true)
        setNeedsActivation(false)
      },
      onNeedsActivation: () => setNeedsActivation(true),
      onResize: (h) => {
        setFrameHeight(h)
        onResizeRef.current?.(h)
      },
      onTrustUpdated: (appId, trust) => setTrustOverride({ appId, trust }),
      onAppUpdated: (updated) => onAppUpdatedRef.current?.(updated)
    })
  }

  // Push live theme updates into the running iframe without reloading srcDoc.
  useEffect(() => {
    portSessionRef.current?.pushTheme(nonce)
  }, [look, nonce])

  // Push live data feed updates into the running iframe when `miniapps:dataChanged` arrives for this pinned app.
  useEffect(() => {
    if (!app?.id) return
    return api.miniapps.onDataChanged((e) => {
      void hostRef.current?.pushDataForChange(e.id)
    })
  }, [app?.id])

  useEffect(() => {
    if (pendingConfirmRef.current) {
      pendingConfirmRef.current.resolve({ confirmed: false, trust: false })
    }
    return () => portSessionRef.current?.close()
  }, [nonce, app?.id])

  useEffect(() => {
    const onWindowMessage = (event: MessageEvent): void => {
      const frame = iframeRef.current?.contentWindow
      const load = frameLoadMessage(event, frame, srcDocRef.current)
      // '*': the sandboxed frame has an opaque origin. The document is the widget's own code, nothing private.
      if (load) return frame!.postMessage(load, '*')
      portSessionRef.current?.handleInit(event, frame, snapshotRef.current.nonce)
    }
    window.addEventListener('message', onWindowMessage)
    return () => {
      window.removeEventListener('message', onWindowMessage)
      portSessionRef.current?.close()
      if (pendingConfirmRef.current) {
        pendingConfirmRef.current.resolve({ confirmed: false, trust: false })
      }
    }
  }, [])

  if (compileError !== null) {
    return (
      <pre className="zumi-miniapp-error" data-testid="miniapp-compile-error" role="alert">
        {compileError}
      </pre>
    )
  }

  if (srcDoc === null) {
    return (
      <div className={className ? `miniapp-loading ${className}` : 'miniapp-loading'} data-testid="miniapp-loading">
        Loading Mini-App…
      </div>
    )
  }

  return (
    <div
      className={className ? `miniapp-frame-wrap ${className}` : 'miniapp-frame-wrap'}
      style={fullHeight ? { height: '100%', width: '100%', position: 'relative' } : { position: 'relative', width: '100%' }}
    >
      <iframe
        ref={iframeRef}
        className="miniapp-iframe"
        data-testid="miniapp-iframe"
        key={nonce}
        // Popups only so a link opens in a tab (the browser asks a click for each); the widget itself stays sandboxed.
        sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
        src={MINIAPP_FRAME_PATH}
        aria-label={effectiveTitle}
        style={{
          width: '100%',
          height: fullHeight ? '100%' : `${frameHeight}px`,
          border: 'none',
          display: 'block',
          background: 'transparent'
        }}
      />
      {needsActivation && !isPinned && !activated && (
        <div className="miniapp-activate-overlay" data-testid="miniapp-activate">
          <p className="miniapp-activate-text">This inline widget requested read-only access to files in this chat folder.</p>
          <button
            type="button"
            className="btn small primary"
            data-testid="miniapp-activate-btn"
            onClick={() => {
              setActivated(true)
              setNeedsActivation(false)
              setActivationReload((n) => n + 1)
            }}
          >
            Click to activate
          </button>
        </div>
      )}
      {pendingConfirm &&
        typeof document !== 'undefined' &&
        createPortal(<MiniAppConfirmDialog request={pendingConfirm.request} onResolve={pendingConfirm.resolve} />, document.body)}
    </div>
  )
}
