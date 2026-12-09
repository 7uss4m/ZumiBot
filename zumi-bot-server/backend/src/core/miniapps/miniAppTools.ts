import {
  MINIAPP_CODE_MAX,
  MINIAPP_CREATE_TOOL,
  MINIAPP_REFRESH_HOW_MAX,
  MINIAPP_REFRESH_OPTIONS,
  MINIAPP_SERVER,
  MINIAPP_SET_DATA_TOOL,
  MINIAPP_SET_REFRESH_TOOL,
  MINIAPP_TITLE_MAX,
  MINIAPP_UPDATE_TOOL,
  type MiniAppFormat,
  type MiniAppRefreshEvery
} from '@zumibot/shared/miniApps'

export type MiniAppCall =
  | { op: 'miniapps_list' }
  | { op: 'miniapps_get'; id: string }
  | { op: 'miniapps_set_data'; id: string; json: unknown }
  | { op: 'miniapps_update'; id: string; code: string; title?: string }
  | { op: 'miniapps_create'; title: string; format: MiniAppFormat; code: string; data?: unknown }
  | { op: 'miniapps_set_refresh'; id: string; every: MiniAppRefreshEvery | null; how?: string }

export { MINIAPP_SERVER }

export const MINIAPP_READONLY_REFUSAL = 'Mini-app writes are not available in read-only mode'

/**
 * The CLI asks before every write: `miniapps_create` (auto-allowed by ZumiBot outside Plan mode), `miniapps_set_data`
 * (auto-allowed only for the creator chat's agent), `miniapps_update` and `miniapps_set_refresh` (always a card, never remembered).
 */
export const MINIAPP_ASK_SETTINGS: string = JSON.stringify({
  permissions: { ask: [MINIAPP_CREATE_TOOL, MINIAPP_SET_DATA_TOOL, MINIAPP_UPDATE_TOOL, MINIAPP_SET_REFRESH_TOOL] }
})

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/
const idSchema = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,128}$', description: 'Pinned Mini-App id from miniapps_list.' }
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object' as const,
  properties,
  required,
  additionalProperties: false
})

export const miniAppTools = [
  {
    name: 'miniapps_list',
    description: 'List pinned Mini-Apps with id, title, format, source chat, updatedAt, and data feed updatedAt.',
    inputSchema: obj({})
  },
  {
    name: 'miniapps_get',
    description: 'Read a pinned Mini-App title, format, source code, and current data feed (never user saved state).',
    inputSchema: obj({ id: idSchema }, ['id'])
  },
  {
    name: 'miniapps_create',
    description:
      'Create and pin a Mini-App owned by this chat and agent, optionally with its first data feed; returns its id. ' +
      'Use this (not a ```miniapp block) for anything with live data: the app reads the feed with window.zumi.data, and you ' +
      'can push new data with miniapps_set_data without asking.',
    inputSchema: obj(
      {
        title: { type: 'string', maxLength: MINIAPP_TITLE_MAX, description: 'Title shown in Apps.' },
        format: { type: 'string', enum: ['html', 'jsx', 'tsx'], description: 'html, or jsx/tsx default-exporting a React component.' },
        code: { type: 'string', maxLength: MINIAPP_CODE_MAX, description: 'Full HTML, JSX, or TSX source.' },
        data: { description: 'Optional first data feed (any JSON, up to 512 KiB), the same as a miniapps_set_data payload.' }
      },
      ['title', 'format', 'code']
    )
  },
  {
    name: 'miniapps_set_data',
    description: 'Write (or pass null to clear) the JSON data feed of a pinned Mini-App. Pushed live to open views via window.zumi.data.',
    inputSchema: obj(
      {
        id: idSchema,
        json: { description: 'Any JSON-serializable data payload (up to 512 KiB), or null to clear the data feed.' }
      },
      ['id', 'json']
    )
  },
  {
    name: 'miniapps_update',
    description:
      'Replace the code (and optionally title) of a pinned Mini-App. Always asks user approval and resets granted app permissions.',
    inputSchema: obj(
      {
        id: idSchema,
        code: { type: 'string', maxLength: MINIAPP_CODE_MAX, description: 'Full replacement HTML, JSX, or TSX source code.' },
        title: { type: 'string', maxLength: MINIAPP_TITLE_MAX, description: 'Optional updated title.' }
      },
      ['id', 'code']
    )
  },
  {
    name: 'miniapps_set_refresh',
    description:
      'Turn on (or off, with every null) the automatic refresh of a pinned Mini-App this chat made, and save how to refresh it. ' +
      'Each run gets `how` as its instructions, so make it exact: the commands to run and that the result goes to miniapps_set_data. ' +
      'Always asks user approval.',
    inputSchema: obj(
      {
        id: idSchema,
        every: { type: ['string', 'null'], enum: [...MINIAPP_REFRESH_OPTIONS, null], description: 'How often, or null to stop.' },
        how: {
          type: 'string',
          maxLength: MINIAPP_REFRESH_HOW_MAX,
          description: 'What a refresh run does, e.g. "Run python3 -I /path/build_feed.py REL-376 and push its JSON output."'
        }
      },
      ['id', 'every']
    )
  }
]

/** Every call but list and get writes something: refused in read-only runs. */
export const isMiniAppWrite = (call: MiniAppCall): boolean => call.op !== 'miniapps_list' && call.op !== 'miniapps_get'

/** Read-only subset exposed to engines without forced MCP client approval (e.g. Codex). */
export const miniAppReadTools = miniAppTools.filter((t) => t.name === 'miniapps_list' || t.name === 'miniapps_get')

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function exact(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).every((k) => keys.includes(k))
}

const bad = (what: string) => new Error(`Invalid mini-app call: ${what}`)

function parseId(v: unknown): string {
  if (typeof v !== 'string' || !SAFE_ID.test(v)) throw bad('id must be a valid mini-app id')
  return v
}

/** Validates one MCP tool call strictly; rejects unknown keys or out-of-range fields. */
export function parseMiniAppCall(name: string, args: unknown): MiniAppCall {
  if (!record(args)) throw bad('arguments must be an object')
  switch (name) {
    case 'miniapps_list':
      if (!exact(args, [])) throw bad('miniapps_list takes no arguments')
      return { op: 'miniapps_list' }
    case 'miniapps_get':
      if (!exact(args, ['id'])) throw bad('miniapps_get takes id')
      return { op: 'miniapps_get', id: parseId(args.id) }
    case 'miniapps_set_data':
      if (!exact(args, ['id', 'json']) || !Object.prototype.hasOwnProperty.call(args, 'json') || args.json === undefined) {
        throw bad('miniapps_set_data takes id and json')
      }
      return { op: 'miniapps_set_data', id: parseId(args.id), json: args.json }
    case 'miniapps_update': {
      if (!exact(args, ['id', 'code', 'title']) || typeof args.code !== 'string') {
        throw bad('miniapps_update takes id, code, and optional title')
      }
      if (Buffer.byteLength(args.code, 'utf8') > MINIAPP_CODE_MAX) {
        throw bad(`code exceeds ${MINIAPP_CODE_MAX} bytes`)
      }
      const call: MiniAppCall = { op: 'miniapps_update', id: parseId(args.id), code: args.code }
      if (args.title !== undefined) {
        if (typeof args.title !== 'string' || !args.title.trim() || args.title.length > MINIAPP_TITLE_MAX) {
          throw bad(`title must be 1 to ${MINIAPP_TITLE_MAX} characters`)
        }
        call.title = args.title
      }
      return call
    }
    case 'miniapps_create': {
      if (!exact(args, ['title', 'format', 'code', 'data'])) throw bad('miniapps_create takes title, format, code, and optional data')
      if (typeof args.title !== 'string' || !args.title.trim() || args.title.length > MINIAPP_TITLE_MAX) {
        throw bad(`title must be 1 to ${MINIAPP_TITLE_MAX} characters`)
      }
      if (args.format !== 'html' && args.format !== 'jsx' && args.format !== 'tsx') throw bad('format must be html, jsx, or tsx')
      if (typeof args.code !== 'string' || !args.code.trim()) throw bad('code is required')
      if (Buffer.byteLength(args.code, 'utf8') > MINIAPP_CODE_MAX) throw bad(`code exceeds ${MINIAPP_CODE_MAX} bytes`)
      const call: MiniAppCall = { op: 'miniapps_create', title: args.title, format: args.format, code: args.code }
      if (args.data !== undefined && args.data !== null) call.data = args.data
      return call
    }
    case 'miniapps_set_refresh': {
      if (!exact(args, ['id', 'every', 'how'])) throw bad('miniapps_set_refresh takes id, every, and optional how')
      const every = args.every
      if (every !== null && !(MINIAPP_REFRESH_OPTIONS as readonly unknown[]).includes(every)) {
        throw bad(`every must be one of ${MINIAPP_REFRESH_OPTIONS.join(', ')}, or null`)
      }
      const call: MiniAppCall = { op: 'miniapps_set_refresh', id: parseId(args.id), every: every as MiniAppRefreshEvery | null }
      if (args.how !== undefined) {
        if (typeof args.how !== 'string' || args.how.length > MINIAPP_REFRESH_HOW_MAX) {
          throw bad(`how must be at most ${MINIAPP_REFRESH_HOW_MAX} characters`)
        }
        call.how = args.how
      }
      return call
    }
    default:
      throw bad('unknown tool')
  }
}

/** Validates a wire call sent over the line IPC. */
export function parseMiniAppWire(call: unknown): MiniAppCall {
  if (!record(call) || typeof call.op !== 'string') throw bad('missing op')
  const { op, ...args } = call
  return parseMiniAppCall(op, args)
}
