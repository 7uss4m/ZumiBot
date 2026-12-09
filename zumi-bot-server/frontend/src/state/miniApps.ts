import type { Element } from 'hast'
import {
  extractHtmlTitle,
  hasTrustedAskChat,
  hasTrustedChat,
  hasTrustedWorkflow,
  MINIAPP_ASK_PROMPT_MAX,
  MINIAPP_CODE_MAX,
  parseMiniAppInfo,
  type MiniAppFormat,
  type MiniAppTrust,
  type PinnedMiniApp
} from '@zumibot/shared/miniApps'
import { MINIAPP_CHANNEL } from './miniAppSandbox'
import { folderName } from './sidebarTree'

export type BridgeMethod = 'state.get' | 'state.set' | 'data.get' | 'readFile' | 'sendPrompt' | 'runWorkflow' | 'ask'

export type BridgeDecision = 'execute' | 'confirm' | 'reject'

export interface BridgeRequest {
  channel?: unknown
  nonce: unknown
  method: unknown
  params?: unknown
  gesture?: unknown
}

export interface BridgeContext {
  nonce: string
  pinned: boolean
  activated?: boolean
  chatId?: string | null
  trust?: MiniAppTrust
  workflows?: readonly { id: string; name: string }[]
}

function asPlainObject(v: unknown): Record<string, unknown> | null {
  if (v === undefined) return {}
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
  return v as Record<string, unknown>
}

/** Resolves a workflow ID or unique case-insensitive workflow name against known workflows. */
export function resolveWorkflowTarget<T extends { id: string; name: string }>(query: string, workflows: readonly T[]): T | null {
  const trimmed = query.trim()
  if (!trimmed) return null
  const byId = workflows.find((w) => w.id === trimmed)
  if (byId) return byId
  const lower = trimmed.toLowerCase()
  const matches = workflows.filter((w) => w.name.trim().toLowerCase() === lower)
  return matches.length === 1 ? matches[0]! : null
}

/** Extracts a valid `sendPrompt` target chat ID and non-empty prompt from bridge parameters. */
export function resolveSendPromptTarget(
  params: Record<string, unknown>,
  fallbackChatId?: string | null
): { chatId: string; prompt: string } | null {
  const prompt = typeof params.prompt === 'string' ? params.prompt : ''
  if (!prompt.trim()) return null
  const explicit = typeof params.chatId === 'string' ? params.chatId.trim() : ''
  const chatId = explicit || fallbackChatId?.trim() || ''
  if (!chatId) return null
  return { chatId, prompt }
}

/** Extracts a valid `runWorkflow` query, resolved workflow ID (if known), and optional string input. */
export function resolveRunWorkflowTarget(
  params: Record<string, unknown>,
  workflows?: readonly { id: string; name: string }[]
): { workflow: string; workflowId: string | null; input?: string } | null {
  const workflow = typeof params.workflow === 'string' ? params.workflow.trim() : ''
  if (!workflow) return null
  const input = typeof params.input === 'string' ? params.input : undefined
  const workflowId = workflows ? (resolveWorkflowTarget(workflow, workflows)?.id ?? null) : workflow
  return { workflow, workflowId, ...(input !== undefined ? { input } : {}) }
}

/** Extracts a valid `ask` target source chat ID and bounded non-empty prompt from bridge parameters. */
export function resolveAskTarget(
  params: Record<string, unknown>,
  fallbackChatId?: string | null
): { chatId: string; prompt: string } | null {
  const prompt = typeof params.prompt === 'string' ? params.prompt : ''
  if (!prompt.trim() || prompt.length > MINIAPP_ASK_PROMPT_MAX) return null
  const chatId = fallbackChatId?.trim() || ''
  if (!chatId) return null
  return { chatId, prompt }
}

/** Evaluates a `window.zumi` bridge message against nonce, gesture, activation, and scoped pin trust rules. */
export function evaluateBridgeCall(req: BridgeRequest, ctx: BridgeContext): BridgeDecision {
  if (!ctx.nonce || req.nonce !== ctx.nonce) return 'reject'
  if (req.channel !== undefined && req.channel !== MINIAPP_CHANNEL) return 'reject'

  const params = asPlainObject(req.params)
  if (!params) return 'reject'

  switch (req.method) {
    case 'state.get':
    case 'data.get':
      return 'execute'

    case 'state.set': {
      const hasKey = typeof params.key === 'string'
      const hasStateObj = typeof params.state === 'object' && params.state !== null && !Array.isArray(params.state)
      return hasKey || hasStateObj ? 'execute' : 'reject'
    }

    case 'readFile': {
      if (typeof params.path !== 'string' || !params.path.trim()) return 'reject'
      return ctx.pinned || ctx.activated ? 'execute' : 'reject'
    }

    case 'sendPrompt': {
      if (req.gesture !== true) return 'reject'
      const target = resolveSendPromptTarget(params, ctx.chatId)
      if (!target) return 'reject'
      if (!ctx.pinned) return 'confirm'
      return hasTrustedChat(ctx.trust ?? {}, target.chatId) ? 'execute' : 'confirm'
    }

    case 'runWorkflow': {
      if (req.gesture !== true) return 'reject'
      const target = resolveRunWorkflowTarget(params, ctx.workflows)
      if (!target) return 'reject'
      if (!ctx.pinned) return 'confirm'
      return target.workflowId !== null && hasTrustedWorkflow(ctx.trust ?? {}, target.workflowId) ? 'execute' : 'confirm'
    }

    case 'ask': {
      if (req.gesture !== true) return 'reject'
      const target = resolveAskTarget(params, ctx.chatId)
      if (!target) return 'reject'
      if (!ctx.pinned) return 'confirm'
      return hasTrustedAskChat(ctx.trust ?? {}, target.chatId) ? 'execute' : 'confirm'
    }

    default:
      return 'reject'
  }
}

/** Sorts pinned Mini-Apps by most recently opened or updated, breaking ties alphabetically by title. */
export function sortMiniApps(apps: readonly PinnedMiniApp[]): PinnedMiniApp[] {
  return [...apps].sort((a, b) => {
    const recencyDiff = Math.max(b.lastOpenedAt ?? 0, b.updatedAt) - Math.max(a.lastOpenedAt ?? 0, a.updatedAt)
    return recencyDiff !== 0 ? recencyDiff : a.title.localeCompare(b.title)
  })
}

/** Filters pinned Mini-Apps by title, format, or scoped folder name/path. */
export function filterMiniApps(apps: readonly PinnedMiniApp[], query: string): PinnedMiniApp[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...apps]
  return apps.filter((app) => {
    if (app.title.toLowerCase().includes(q)) return true
    if (app.format.toLowerCase().includes(q)) return true
    if (app.cwd) {
      if (app.cwd.toLowerCase().includes(q)) return true
      if (folderName(app.cwd).toLowerCase().includes(q)) return true
    }
    return false
  })
}

/** Finds pinned Mini-Apps linked to `chatId` (newest first) so Pin can offer "Update existing". */
export function existingAppsForChat(apps: readonly PinnedMiniApp[], chatId: string | null | undefined): PinnedMiniApp[] {
  if (!chatId) return []
  return sortMiniApps(apps.filter((app) => app.chatId === chatId))
}

export interface MiniAppScopeValue {
  chatId: string
  messageId: string
  cwd: string | null
  streaming: boolean
  readOnly: boolean
}

export interface MiniAppBlockSource {
  format: MiniAppFormat
  title: string
  code: string
}

/**
 * Returns true when a fenced `miniapp` block should render as an interactive `<MiniAppCard>`
 * rather than falling back to a plain `<CodeBlock>`.
 */
export function shouldRenderMiniApp(scope: MiniAppScopeValue | null | undefined, foreign: boolean): boolean {
  if (!scope || foreign) return false
  if (scope.streaming || scope.readOnly) return false
  return true
}

/** Resolves the display title for an inline Mini-App from fence metadata, HTML `<title>`, or default fallback. */
export function resolveMiniAppTitle(parsedTitle: string | null, format: MiniAppFormat, code: string): string {
  if (parsedTitle) return parsedTitle
  if (format === 'html') {
    const htmlTitle = extractHtmlTitle(code)
    if (htmlTitle) return htmlTitle
  }
  return 'Mini-App'
}

/** Extracts Mini-App format, title, and source from a hast `<pre>` node, or null for non-miniapp blocks. */
export function miniAppSourceFromNode(pre: Element | undefined): MiniAppBlockSource | null {
  const codeEl = pre?.children[0]
  if (codeEl?.type !== 'element' || codeEl.tagName !== 'code') return null
  const classes = codeEl.properties?.className
  if (!Array.isArray(classes)) return null
  const langClass = classes.map(String).find((c) => c.startsWith('language-'))
  if (langClass === undefined) return null
  const lang = langClass.slice('language-'.length)
  const dataMeta = (codeEl.data as { meta?: unknown } | undefined)?.meta
  const propMeta = codeEl.properties?.metastring
  const meta = typeof dataMeta === 'string' ? dataMeta : typeof propMeta === 'string' ? propMeta : ''
  const info = meta ? `${lang} ${meta}` : lang
  const parsed = parseMiniAppInfo(info)
  if (!parsed) return null
  const rawCode = codeEl.children.map((c) => (c.type === 'text' ? c.value : '')).join('')
  const code = rawCode.replace(/\n$/, '')
  return {
    format: parsed.format,
    title: resolveMiniAppTitle(parsed.title, parsed.format, code),
    code
  }
}

/** Returns a short badge label (`HTML` or `React`) for a Mini-App format. */
export function miniAppFormatLabel(format: MiniAppFormat): 'HTML' | 'React' {
  return format === 'html' ? 'HTML' : 'React'
}

/** Returns true when UTF-8 encoded Mini-App source exceeds `MINIAPP_CODE_MAX` (200 KiB). */
export function isMiniAppCodeOversized(code: string): boolean {
  return new TextEncoder().encode(code).length > MINIAPP_CODE_MAX
}

/** Builds a prefilled source-chat prompt referencing a pinned Mini-App for "Ask agent to update". */
export function miniAppUpdateDraft(app: Pick<PinnedMiniApp, 'title'>): string {
  return `Update the "${app.title}" Mini-App: `
}
