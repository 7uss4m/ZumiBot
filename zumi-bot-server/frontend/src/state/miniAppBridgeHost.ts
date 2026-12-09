import {
  grantTrustedAskChat,
  grantTrustedChat,
  grantTrustedWorkflow,
  type MiniAppAskResult,
  type MiniAppDataFeed,
  type MiniAppReadFileResult,
  type MiniAppRunWorkflowResult,
  type MiniAppSendPromptResult,
  type MiniAppTrust,
  type PinnedMiniApp
} from '@zumibot/shared/miniApps'
import type { ChatMeta } from '@zumibot/shared/types'
import type { Workflow } from '@zumibot/shared/workflows'
import type { MiniAppConfirmRequest, MiniAppConfirmResolution } from '../components/MiniAppConfirmDialog'
import { MINIAPP_CHANNEL } from './miniAppSandbox'
import { evaluateBridgeCall, resolveAskTarget, resolveRunWorkflowTarget, resolveSendPromptTarget, resolveWorkflowTarget } from './miniApps'

export interface MiniAppBridgeSnapshot {
  app: PinnedMiniApp | null
  isPinned: boolean
  effectiveTitle: string
  effectiveChatId: string | null
  chatLabel?: string | null
  chats?: readonly Pick<ChatMeta, 'id' | 'title' | 'agentName'>[]
  workflows?: readonly Pick<Workflow, 'id' | 'name'>[]
  effectiveTrust: MiniAppTrust
  activated: boolean
  nonce: string
  minHeight: number
  maxHeight: number
}

export interface MiniAppBridgeHostApi {
  getState(id: string): Promise<Record<string, unknown>>
  setState(id: string, state: Record<string, unknown>): Promise<void>
  getData(id: string): Promise<MiniAppDataFeed | null>
  readFile(o: { appId?: string; chatId?: string; path: string }): Promise<MiniAppReadFileResult>
  sendPrompt(o: { appId?: string; chatId: string; prompt: string; trusted: boolean }): Promise<MiniAppSendPromptResult>
  runWorkflow(o: { appId?: string; workflow: string; input?: string; trusted: boolean }): Promise<MiniAppRunWorkflowResult>
  ask(o: { appId?: string; chatId?: string; prompt: string; trusted: boolean; confirmToken?: string }): Promise<MiniAppAskResult>
  confirmAsk(o: { appId?: string; chatId?: string; prompt: string }): Promise<{ token: string }>
  updateTrust(id: string, trust: MiniAppTrust): Promise<PinnedMiniApp>
  reportError?(id: string, message: string | null): Promise<boolean>
}

export interface MiniAppBridgeHostDeps {
  api: MiniAppBridgeHostApi
  getSnapshot(): MiniAppBridgeSnapshot
  postToPort(msg: unknown): void
  askConfirm(request: MiniAppConfirmRequest): Promise<MiniAppConfirmResolution>
  onActivated(): void
  onNeedsActivation(): void
  onResize(height: number): void
  onTrustUpdated(appId: string, trust: MiniAppTrust): void
  onAppUpdated?(app: PinnedMiniApp): void
}

function asObject(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

function resolveChatLabel(cur: MiniAppBridgeSnapshot, chatId: string): string {
  if (chatId === cur.effectiveChatId && cur.chatLabel) return cur.chatLabel
  const matched = cur.chats?.find((c) => c.id === chatId)
  return matched ? matched.title || matched.agentName || chatId : chatId
}

/**
 * Pure host controller for sandboxed `window.zumi` MessagePort traffic: handles resize, state queue,
 * live `data.get` / `zumi:data` pushes, `readFile`, `sendPrompt`, `runWorkflow`, and `ask`.
 */
export function createMiniAppBridgeHost(d: MiniAppBridgeHostDeps) {
  let inlineState: Record<string, unknown> = {}
  let pinnedState: Record<string, unknown> | null = null
  let stateQueue: Promise<unknown> = Promise.resolve()

  const postReply = (reqNonce: string, id: unknown, ok: boolean, payload: { result?: unknown; error?: string }): void => {
    const cur = d.getSnapshot()
    if (!reqNonce || cur.nonce !== reqNonce) return
    d.postToPort(
      ok
        ? { channel: MINIAPP_CHANNEL, nonce: reqNonce, id, ok: true, result: payload.result }
        : { channel: MINIAPP_CHANNEL, nonce: reqNonce, id, ok: false, error: payload.error ?? 'Bridge error' }
    )
  }

  const enqueueState = <T>(fn: () => Promise<T>): Promise<T> => {
    const queued = stateQueue.then(fn, fn)
    stateQueue = queued.catch(() => undefined)
    return queued
  }

  return {
    resetPinnedState(): void {
      pinnedState = null
    },

    async pushDataForChange(changedAppId: string): Promise<void> {
      const cur = d.getSnapshot()
      if (!cur.app || cur.app.id !== changedAppId || !cur.nonce) return
      const reqNonce = cur.nonce
      try {
        const feed = await d.api.getData(cur.app.id)
        const latest = d.getSnapshot()
        if (!latest.app || latest.app.id !== changedAppId || latest.nonce !== reqNonce) return
        d.postToPort({ channel: MINIAPP_CHANNEL, nonce: reqNonce, type: 'zumi:data', data: feed })
      } catch {
        /* ignore transient fetch failures; next change or get() retries */
      }
    },

    handleMessage(boundNonce: string, data: unknown): void {
      const cur = d.getSnapshot()
      if (!cur.nonce || cur.nonce !== boundNonce) return
      if (!data || typeof data !== 'object' || Array.isArray(data)) return
      const msg = data as Record<string, unknown>
      if (msg.channel !== MINIAPP_CHANNEL || msg.nonce !== cur.nonce) return

      // Saved for a pinned app only, so its agent can read it; an inline widget's error stays on screen.
      if (msg.type === 'error') {
        if (cur.app && typeof msg.message === 'string' && msg.message.trim() && d.api.reportError) {
          void d.api.reportError(cur.app.id, msg.message.slice(0, 2000)).catch(() => false)
        }
        return
      }

      if (msg.type === 'resize') {
        if (typeof msg.height === 'number' && Number.isFinite(msg.height)) {
          const clamped = Math.min(cur.maxHeight, Math.max(cur.minHeight, Math.ceil(msg.height)))
          d.onResize(clamped)
        }
        return
      }

      if (msg.id === undefined || msg.id === null) return
      const reqNonce = cur.nonce
      const reqId = msg.id
      const method = msg.method
      const params = asObject(msg.params)
      const hasGesture = msg.gesture === true
      const activatedNow = cur.activated || hasGesture
      if (hasGesture && !cur.activated) d.onActivated()

      const decision = evaluateBridgeCall(
        { channel: msg.channel, nonce: msg.nonce, method, params: msg.params, gesture: msg.gesture },
        {
          nonce: reqNonce,
          pinned: cur.isPinned,
          activated: activatedNow,
          chatId: cur.effectiveChatId,
          trust: cur.effectiveTrust,
          workflows: cur.workflows
        }
      )

      if (decision === 'reject') {
        if (method === 'readFile' && !cur.isPinned && !activatedNow) {
          d.onNeedsActivation()
          postReply(reqNonce, reqId, false, { error: 'Activate this widget to allow scoped file reading' })
          return
        }
        if ((method === 'sendPrompt' || method === 'runWorkflow' || method === 'ask') && !hasGesture) {
          postReply(reqNonce, reqId, false, {
            error: 'This action requires a direct user click or key press inside the Mini-App'
          })
          return
        }
        postReply(reqNonce, reqId, false, { error: 'Bridge request rejected' })
        return
      }

      if (method === 'data.get') {
        if (!cur.app) {
          postReply(reqNonce, reqId, true, { result: null })
          return
        }
        void d.api.getData(cur.app.id).then(
          (feed) => postReply(reqNonce, reqId, true, { result: feed }),
          (err: unknown) => postReply(reqNonce, reqId, false, { error: err instanceof Error ? err.message : String(err) })
        )
        return
      }

      if (method === 'state.get') {
        const key = typeof params.key === 'string' ? params.key : undefined
        const run = async () => {
          let state: Record<string, unknown>
          if (cur.app) {
            const appId = cur.app.id
            let cached = pinnedState
            if (!cached) {
              const fetched = await d.api.getState(appId)
              const latest = d.getSnapshot()
              if (latest.app?.id === appId && latest.nonce === reqNonce) pinnedState = fetched
              cached = fetched
            }
            state = cached
          } else {
            state = inlineState
          }
          return key !== undefined ? (Object.prototype.hasOwnProperty.call(state, key) ? state[key] : undefined) : { ...state }
        }
        void enqueueState(run).then(
          (result) => postReply(reqNonce, reqId, true, { result }),
          (err: unknown) => postReply(reqNonce, reqId, false, { error: err instanceof Error ? err.message : String(err) })
        )
        return
      }

      if (method === 'state.set') {
        const run = async () => {
          if (cur.app) {
            const appId = cur.app.id
            if (typeof params.key === 'string') {
              if (!pinnedState) {
                const fetched = await d.api.getState(appId)
                const latest = d.getSnapshot()
                if (latest.app?.id !== appId || latest.nonce !== reqNonce) return false
                pinnedState = fetched
              }
              const next = { ...pinnedState }
              if (params.value === undefined) delete next[params.key]
              else next[params.key] = params.value
              await d.api.setState(appId, next)
              const latest = d.getSnapshot()
              if (latest.app?.id === appId && latest.nonce === reqNonce) pinnedState = next
            } else {
              const next = { ...asObject(params.state) }
              await d.api.setState(appId, next)
              const latest = d.getSnapshot()
              if (latest.app?.id === appId && latest.nonce === reqNonce) pinnedState = next
            }
          } else if (typeof params.key === 'string') {
            if (params.value === undefined) delete inlineState[params.key]
            else inlineState[params.key] = params.value
          } else {
            inlineState = { ...asObject(params.state) }
          }
          return true
        }
        void enqueueState(run).then(
          (result) => postReply(reqNonce, reqId, true, { result }),
          (err: unknown) => postReply(reqNonce, reqId, false, { error: err instanceof Error ? err.message : String(err) })
        )
        return
      }

      if (method === 'readFile') {
        const path = typeof params.path === 'string' ? params.path : ''
        void d.api
          .readFile({
            ...(cur.app ? { appId: cur.app.id } : {}),
            ...(cur.effectiveChatId ? { chatId: cur.effectiveChatId } : {}),
            path
          })
          .then(
            (res) => {
              if (res.ok) postReply(reqNonce, reqId, true, { result: res })
              else postReply(reqNonce, reqId, false, { error: res.error })
            },
            (err: unknown) => postReply(reqNonce, reqId, false, { error: err instanceof Error ? err.message : String(err) })
          )
        return
      }

      if (method === 'sendPrompt') {
        const target = resolveSendPromptTarget(params, cur.effectiveChatId)
        if (!target) {
          postReply(reqNonce, reqId, false, { error: 'Target chat and non-empty prompt are required' })
          return
        }
        const runSend = (trusted: boolean) =>
          d.api.sendPrompt({
            ...(cur.app ? { appId: cur.app.id } : {}),
            chatId: target.chatId,
            prompt: target.prompt,
            trusted
          })
        if (decision === 'execute') {
          void runSend(true).then(
            (result) => postReply(reqNonce, reqId, true, { result }),
            (err: unknown) => postReply(reqNonce, reqId, false, { error: err instanceof Error ? err.message : String(err) })
          )
          return
        }
        void (async () => {
          const res = await d.askConfirm({
            kind: 'sendPrompt',
            appTitle: cur.effectiveTitle,
            pinned: cur.isPinned,
            chatId: target.chatId,
            targetLabel: resolveChatLabel(cur, target.chatId),
            prompt: target.prompt
          })
          if (!res.confirmed) {
            postReply(reqNonce, reqId, false, { error: 'Cancelled by user' })
            return
          }
          if (res.trust && cur.app) {
            const updated = await d.api.updateTrust(cur.app.id, grantTrustedChat(cur.effectiveTrust, target.chatId))
            if (d.getSnapshot().app?.id === cur.app.id) d.onTrustUpdated(cur.app.id, updated.trust)
            d.onAppUpdated?.(updated)
          }
          postReply(reqNonce, reqId, true, { result: await runSend(false) })
        })().catch((err: unknown) => {
          postReply(reqNonce, reqId, false, { error: err instanceof Error ? err.message : String(err) })
        })
        return
      }

      if (method === 'ask') {
        const target = resolveAskTarget(params, cur.effectiveChatId)
        if (!target) {
          postReply(reqNonce, reqId, false, { error: 'Source chat and bounded non-empty prompt are required' })
          return
        }
        const runAsk = async (trusted: boolean, confirmToken?: string): Promise<string> => {
          const res = await d.api.ask({
            ...(cur.app ? { appId: cur.app.id } : {}),
            chatId: target.chatId,
            prompt: target.prompt,
            trusted,
            ...(confirmToken !== undefined ? { confirmToken } : {})
          })
          return res.answer
        }
        if (decision === 'execute') {
          void runAsk(true).then(
            (result) => postReply(reqNonce, reqId, true, { result }),
            (err: unknown) => postReply(reqNonce, reqId, false, { error: err instanceof Error ? err.message : String(err) })
          )
          return
        }
        void (async () => {
          const res = await d.askConfirm({
            kind: 'ask',
            appTitle: cur.effectiveTitle,
            pinned: cur.isPinned,
            chatId: target.chatId,
            targetLabel: resolveChatLabel(cur, target.chatId),
            prompt: target.prompt
          })
          if (!res.confirmed) {
            postReply(reqNonce, reqId, false, { error: 'Cancelled by user' })
            return
          }
          if (res.trust && cur.app) {
            const updated = await d.api.updateTrust(cur.app.id, grantTrustedAskChat(cur.effectiveTrust, target.chatId))
            if (d.getSnapshot().app?.id === cur.app.id) d.onTrustUpdated(cur.app.id, updated.trust)
            d.onAppUpdated?.(updated)
            postReply(reqNonce, reqId, true, { result: await runAsk(true) })
            return
          }
          const { token } = await d.api.confirmAsk({
            ...(cur.app ? { appId: cur.app.id } : {}),
            chatId: target.chatId,
            prompt: target.prompt
          })
          postReply(reqNonce, reqId, true, { result: await runAsk(false, token) })
        })().catch((err: unknown) => {
          postReply(reqNonce, reqId, false, { error: err instanceof Error ? err.message : String(err) })
        })
        return
      }

      if (method === 'runWorkflow') {
        const target = resolveRunWorkflowTarget(params, cur.workflows)
        if (!target) {
          postReply(reqNonce, reqId, false, { error: 'Workflow name or id is required' })
          return
        }
        const runWf = (trusted: boolean) =>
          d.api.runWorkflow({
            ...(cur.app ? { appId: cur.app.id } : {}),
            workflow: target.workflow,
            ...(target.input !== undefined ? { input: target.input } : {}),
            trusted
          })
        if (decision === 'execute') {
          void runWf(true).then(
            (result) => postReply(reqNonce, reqId, true, { result }),
            (err: unknown) => postReply(reqNonce, reqId, false, { error: err instanceof Error ? err.message : String(err) })
          )
          return
        }
        const matchedWf = cur.workflows ? resolveWorkflowTarget(target.workflow, cur.workflows) : null
        const workflowLabel = matchedWf ? matchedWf.name : target.workflow
        const trustId = matchedWf?.id ?? (cur.workflows ? null : target.workflow)
        void (async () => {
          const res = await d.askConfirm({
            kind: 'runWorkflow',
            appTitle: cur.effectiveTitle,
            pinned: cur.isPinned,
            workflowLabel,
            canTrust: cur.isPinned && trustId !== null,
            input: target.input
          })
          if (!res.confirmed) {
            postReply(reqNonce, reqId, false, { error: 'Cancelled by user' })
            return
          }
          if (res.trust && cur.app && trustId) {
            const updated = await d.api.updateTrust(cur.app.id, grantTrustedWorkflow(cur.effectiveTrust, trustId))
            if (d.getSnapshot().app?.id === cur.app.id) d.onTrustUpdated(cur.app.id, updated.trust)
            d.onAppUpdated?.(updated)
          }
          postReply(reqNonce, reqId, true, { result: await runWf(false) })
        })().catch((err: unknown) => {
          postReply(reqNonce, reqId, false, { error: err instanceof Error ? err.message : String(err) })
        })
      }
    }
  }
}
