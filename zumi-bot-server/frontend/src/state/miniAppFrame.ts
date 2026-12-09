import type { MiniAppFormat } from '@zumibot/shared/miniApps'
import type { compileMiniAppJsx, loadReactRuntime } from '../net/miniAppRuntime'
import { MINIAPP_CHANNEL } from './miniAppSandbox'

export interface MiniAppCompileState {
  key: string
  compiled: string
  runtime: string
  error: string | null
}

export interface MiniAppThemeSnapshot {
  dark: boolean
  tokens: Record<string, string>
}

export interface MiniAppInitEvent {
  source: unknown
  data: unknown
  ports?: readonly MessagePort[]
}

/**
 * Manages the active `MessagePort` handshake (`zumi:init`), nonce verification, live theme pushes,
 * and teardown for a sandboxed `<MiniAppFrame>` iframe.
 */
export function createMiniAppPortSession(deps: {
  probeTheme: () => MiniAppThemeSnapshot
  onMessage: (boundNonce: string, data: unknown) => void
}) {
  let port: MessagePort | null = null
  let portNonce: string | null = null

  const close = (): void => {
    if (port) {
      port.onmessage = null
      port.close()
      port = null
    }
    portNonce = null
  }

  const pushTheme = (nonce: string): void => {
    if (!port || !nonce || portNonce !== nonce) return
    const { dark, tokens } = deps.probeTheme()
    port.postMessage({ channel: MINIAPP_CHANNEL, nonce, type: 'zumi:theme', dark, tokens })
  }

  return {
    handleInit(event: MiniAppInitEvent, expectedWindow: unknown, expectedNonce: string): void {
      if (!expectedWindow || event.source !== expectedWindow || !expectedNonce) return
      const data = event.data
      if (!data || typeof data !== 'object' || Array.isArray(data)) return
      const msg = data as Record<string, unknown>
      if (msg.channel !== MINIAPP_CHANNEL || msg.nonce !== expectedNonce || msg.type !== 'zumi:init') return
      if (port && portNonce === expectedNonce) return
      const nextPort = event.ports?.[0]
      if (!nextPort) return

      close()
      port = nextPort
      portNonce = expectedNonce
      nextPort.onmessage = (portEvent) => deps.onMessage(expectedNonce, portEvent.data)
      if (typeof nextPort.start === 'function') nextPort.start()
      pushTheme(expectedNonce)
    },

    post(nonce: string, msg: unknown): void {
      if (!port || !nonce || portNonce !== nonce) return
      port.postMessage(msg)
    },

    pushTheme,
    close
  }
}

/**
 * The frame page (`MINIAPP_FRAME_PATH`) says `zumi:frame-ready` once loaded; the answer is the widget document it writes in.
 * Only our own iframe's window gets it.
 */
export function frameLoadMessage(
  event: { source: unknown; data: unknown },
  expectedWindow: unknown,
  html: string | null
): { channel: string; type: 'zumi:load'; html: string } | null {
  if (!expectedWindow || event.source !== expectedWindow || html === null) return null
  const d = event.data
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null
  const msg = d as Record<string, unknown>
  if (msg.channel !== MINIAPP_CHANNEL || msg.type !== 'zumi:frame-ready') return null
  return { channel: MINIAPP_CHANNEL, type: 'zumi:load', html }
}

/** Compiles JSX/TSX source and loads the offline React runtime, returning a normalized state object. */
export async function compileMiniAppSource(
  format: Exclude<MiniAppFormat, 'html'>,
  code: string,
  key: string,
  deps: { compileJsx: typeof compileMiniAppJsx; loadRuntime: typeof loadReactRuntime }
): Promise<MiniAppCompileState> {
  try {
    const [compiledRes, runtime] = await Promise.all([deps.compileJsx(code, format), deps.loadRuntime()])
    if (!compiledRes.ok) {
      return { key, compiled: '', runtime: '', error: compiledRes.error }
    }
    return { key, compiled: compiledRes.compiled, runtime, error: null }
  } catch (err: unknown) {
    return { key, compiled: '', runtime: '', error: err instanceof Error ? err.message : String(err) }
  }
}
